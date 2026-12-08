/**
 * Plugin loader: accepts plugins written for different harness shapes and runs
 * them inside the suite.
 *
 * Why this exists: OpenCode exposes no "load another plugin" API, and the user
 * asked for a loader whose compatibility is broad. The loader therefore adapts
 * the common shapes instead of demanding our own:
 *
 *   - native:   defineExtension() result, or { id, setup }
 *   - opencode: default export with setup(ctx) (Plugin.define output), or a
 *               module whose default is { server: { setup } }
 *   - function: default export (api) => cleanup
 *   - object:   default export { hooks: { name: fn } } or { on, emit }
 *   - manifest: { manifest: {...}, activate(api) }
 *
 * Anything unrecognised is rejected with a readable reason, never silently
 * ignored. Extensions run with a scoped api; they never receive the host's
 * promises or a raw Node process handle.
 */

import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { defineExtension } from "./contract.js";

const DEFAULT_HOOK_TIMEOUT_MS = 5000;

export class LoaderError extends Error {
  constructor(message, { extension, cause } = {}) {
    super(message);
    this.name = "LoaderError";
    this.extension = extension ?? null;
    this.cause = cause;
  }
}

function isFunction(value) {
  return typeof value === "function";
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Normalise a loaded module into the host contract, or throw with the reason. */
export function adaptExport(moduleExport, hint = {}) {
  const candidate = moduleExport?.default ?? moduleExport;

  if (isPlainObject(candidate) && isFunction(candidate.setup) && typeof candidate.id === "string") {
    return defineExtension({
      id: candidate.id,
      version: candidate.version,
      requires: candidate.requires,
      description: candidate.description,
      contract: candidate.contract,
      setup: candidate.setup,
    });
  }

  if (isPlainObject(candidate) && isFunction(candidate.setup)) {
    const id = hint.id ?? hint.packageName ?? "anonymous";
    return defineExtension({ id, setup: candidate.setup });
  }

  if (isPlainObject(candidate?.server) && isFunction(candidate.server.setup)) {
    const id = hint.id ?? hint.packageName ?? "anonymous";
    return defineExtension({ id, setup: candidate.server.setup });
  }

  if (isPlainObject(candidate?.manifest) && isFunction(candidate.activate)) {
    const { id, version, requires } = candidate.manifest;
    return defineExtension({
      id: typeof id === "string" && id ? id : hint.id ?? "anonymous",
      version,
      requires,
      setup: candidate.activate,
    });
  }

  if (isPlainObject(candidate) && isPlainObject(candidate.hooks)) {
    return defineExtension({
      id: hint.id ?? hint.packageName ?? "anonymous",
      setup(api) {
        for (const [name, handler] of Object.entries(candidate.hooks)) {
          if (isFunction(handler)) api.on(name, handler);
        }
      },
    });
  }

  if (isFunction(candidate)) {
    return defineExtension({
      id: hint.id ?? hint.packageName ?? "anonymous",
      setup: candidate,
    });
  }

  throw new LoaderError(
    "unrecognised plugin shape: expected defineExtension, {id,setup}, {setup}, {hooks}, or a setup function",
    { extension: hint.id }
  );
}

/** Resolve a specifier into an importable URL without touching the network. */
export function resolveSpecifier(specifier, baseDirectory, allowedRoot) {
  if (typeof specifier !== "string" || !specifier.trim()) {
    throw new LoaderError("plugin specifier must be a non-empty string");
  }
  const value = specifier.trim();
  if (/^(data|https?|node):/i.test(value)) {
    throw new LoaderError(`unsupported specifier scheme: ${value.split(":")[0]}`);
  }
  if (value.startsWith("file://")) {
    const absolute = fileURLToPath(value);
    if (allowedRoot) {
      const root = path.resolve(allowedRoot) + path.sep;
      if (!path.resolve(absolute).startsWith(root)) {
        throw new LoaderError(`plugin path escapes ${allowedRoot}: ${absolute}`);
      }
    }
    return value;
  }
  if (value.startsWith(".") || path.isAbsolute(value)) {
    const absolute = path.resolve(baseDirectory, value);
    if (allowedRoot) {
      const root = path.resolve(allowedRoot) + path.sep;
      if (!absolute.startsWith(root)) {
        throw new LoaderError(`plugin path escapes ${allowedRoot}: ${absolute}`);
      }
    }
    return pathToFileURL(absolute).href;
  }
  // Bare specifiers resolve from the suite's own location (node_modules), not cwd.
  return value;
}

export class PluginHost {
  #adapters;
  #loaded;
  #hooks;
  #log;

  constructor({ log = () => {}, hookTimeoutMs = DEFAULT_HOOK_TIMEOUT_MS, setupTimeoutMs = DEFAULT_HOOK_TIMEOUT_MS } = {}) {
    this.#adapters = new Map();
    this.#loaded = new Map();
    this.#hooks = new Map();
    this.#log = log;
    this.hookTimeoutMs = hookTimeoutMs;
    this.setupTimeoutMs = setupTimeoutMs;
  }

  /**
   * Register a shape adapter. This is the compatibility seam: a new harness can
   * be supported without touching the host or the extension contract.
   */
  registerAdapter(name, adapter) {
    if (typeof name !== "string" || !name.trim()) {
      throw new LoaderError("adapter needs a name");
    }
    if (!adapter || !isFunction(adapter.canHandle) || !isFunction(adapter.toExtension)) {
      throw new LoaderError(`adapter ${name} needs canHandle() and toExtension()`);
    }
    this.#adapters.set(name, adapter);
    return this;
  }

  async load(specifier, { baseDirectory = process.cwd(), options = {}, id, allowedRoot, forceAdapter } = {}) {
    if (options.enabled === false) {
      // Do not even import a disabled extension: its top-level code must not run.
      return { id: id ?? specifier, disabled: true, cleanup: () => {} };
    }
    const forced = forceAdapter ? this.#adapters.get(forceAdapter) : null;
    if (forceAdapter && !forced) {
      throw new LoaderError(`unknown adapter: ${forceAdapter}`, { extension: id ?? specifier });
    }
    if (forced?.needsModule === false) {
      const dupKey = id ?? specifier;
      if (this.#loaded.has(dupKey)) {
        throw new LoaderError(`extension already loaded: ${dupKey}`, { extension: dupKey });
      }
      const extension = forced.toExtension(undefined, {
        id: dupKey,
        options,
        baseDirectory,
      });
      if ([...this.#loaded.values()].some((record) => record.id === extension.id)) {
        throw new LoaderError(`extension id already loaded: ${extension.id}`, { extension: extension.id });
      }
      const record = { id: extension.id, version: extension.version, requires: extension.requires, cleanup: null, api: null };
      const api = this.#makeApi(extension.id, options);
      record.api = api;
      try {
        record.cleanup = await withTimeout(Promise.resolve(extension.setup(api)), this.setupTimeoutMs);
      } catch (error) {
        this.#dropHooks(extension.id);
        api.__deactivate();
        throw new LoaderError(`extension ${extension.id} failed in setup: ${error.message}`, {
          extension: extension.id,
          cause: error,
        });
      }
      this.#loaded.set(id ?? specifier, record);
      return { id: extension.id, disabled: false, cleanup: () => this.unload(id ?? specifier) };
    }
    let url = resolveSpecifier(specifier, baseDirectory, allowedRoot);
    if (url.startsWith("file://")) {
      const target = fileURLToPath(url);
      const shape = await dirShape(target).catch(() => null);
      if (shape?.kind === "python") {
        throw new LoaderError(
          `python harness plugin is not executable in-process: ${target} (write a bridge adapter)`,
          { extension: id ?? specifier }
        );
      }
      if (shape?.kind === "directory") {
        const entry = path.resolve(target, shape.entry);
        if (!entry.startsWith(path.resolve(target) + path.sep)) {
          throw new LoaderError(`plugin entry escapes its directory: ${entry}`, {
            extension: id ?? specifier,
          });
        }
        url = pathToFileURL(entry).href;
      }
    }
    const key = id ?? url;
    if (this.#loaded.has(key)) {
      throw new LoaderError(`extension already loaded: ${key}`, { extension: key });
    }

    let moduleExport;
    try {
      moduleExport = await import(url);
    } catch (error) {
      throw new LoaderError(`cannot import ${specifier}: ${error.message}`, {
        extension: key,
        cause: error,
      });
    }

    let extension = null;
    if (forceAdapter) {
      const adapter = this.#adapters.get(forceAdapter);
      if (!adapter) throw new LoaderError(`unknown adapter: ${forceAdapter}`, { extension: id ?? specifier });
      extension = adapter.toExtension(moduleExport, { id: id ?? specifier, options, baseDirectory });
    }
    for (const [name, adapter] of extension ? [] : this.#adapters) {
      try {
        if (adapter.canHandle(moduleExport)) {
          extension = adapter.toExtension(moduleExport, { id: id ?? specifier, options });
          this.#log({ level: "debug", message: `adapter ${name} accepted ${specifier}` });
          break;
        }
      } catch (error) {
        throw new LoaderError(`adapter ${name} rejected ${specifier}: ${error.message}`, {
          extension: id ?? specifier,
          cause: error,
        });
      }
    }
    if (!extension) {
      extension = adaptExport(moduleExport, { id: id ?? specifier });
    }

    if ([...this.#loaded.values()].some((record) => record.id === extension.id)) {
      throw new LoaderError(`extension id already loaded: ${extension.id}`, {
        extension: extension.id,
      });
    }

    const api = this.#makeApi(extension.id, options);
    let cleanup = null;
    try {
      const returned = await withTimeout(
        Promise.resolve(extension.setup(api)),
        this.setupTimeoutMs
      );
      if (isFunction(returned)) cleanup = returned;
    } catch (error) {
      this.#dropHooks(extension.id);
      api.__deactivate();
      throw new LoaderError(`extension ${extension.id} failed in setup: ${error.message}`, {
        extension: extension.id,
        cause: error,
      });
    }

    const record = {
      id: extension.id,
      version: extension.version,
      requires: extension.requires,
      cleanup,
      api,
    };
    this.#loaded.set(key, record);
    this.#log({ level: "info", message: `extension ${extension.id}@${extension.version} loaded` });
    return { id: extension.id, disabled: false, cleanup: () => this.unload(key) };
  }

  hasHooks(name) {
    return (this.#hooks.get(name)?.size ?? 0) > 0;
  }

  /**
   * Run one hook across every extension. Failures and timeouts are contained:
   * one broken extension must not stop the others or the suite.
   */
  async call(name, payload, { timeoutMs = this.hookTimeoutMs } = {}) {
    const handlers = [...(this.#hooks.get(name) ?? [])];
    const results = [];
    for (const { id, handler } of handlers) {
      try {
        const value = await withTimeout(Promise.resolve(handler(payload)), timeoutMs);
        results.push({ id, ok: true, value });
      } catch (error) {
        results.push({ id, ok: false, error: error.message });
        this.#log({
          level: "warn",
          message: `hook ${name} failed in ${id}: ${error.message}`,
        });
      }
    }
    return results;
  }

  async unloadAll() {
    for (const [key] of [...this.#loaded]) {
      await this.unload(key);
    }
  }

  async unload(key) {
    const record = this.#loaded.get(key);
    if (!record) return false;
    this.#loaded.delete(key);
    this.#hooks.forEach((set) => {
      for (const entry of [...set]) {
        if (entry.id === record.id) set.delete(entry);
      }
    });
    record.api.__deactivate?.();
    if (isFunction(record.cleanup)) {
      try {
        await record.cleanup();
      } catch (error) {
        this.#log({ level: "warn", message: `cleanup failed for ${record.id}: ${error.message}` });
      }
    }
    return true;
  }

  list() {
    return [...this.#loaded.values()].map(({ id, version, requires }) => ({
      id,
      version,
      requires,
    }));
  }

  #dropHooks(id) {
    this.#hooks.forEach((set) => {
      for (const entry of [...set]) {
        if (entry.id === id) set.delete(entry);
      }
    });
  }

  #makeApi(id, options) {
    const host = this;
    let alive = true;
    const guard = () => {
      if (!alive) throw new LoaderError(`extension ${id} used its api after unload`, { extension: id });
    };
    const api = {
      id,
      contract: 2,
      options,
      log(level, message) {
        if (!alive) return;
        host.#log({ level, message: `[${id}] ${message}` });
      },
      on(name, handler) {
        guard();
        if (!isFunction(handler)) {
          throw new LoaderError(`hook ${name} needs a function`, { extension: id });
        }
        let set = host.#hooks.get(name);
        if (!set) {
          set = new Set();
          host.#hooks.set(name, set);
        }
        const entry = { id, handler };
        set.add(entry);
        return () => set.delete(entry);
      },
      call(name, payload, opts) {
        guard();
        return host.call(name, payload, opts);
      },
    };
    Object.defineProperty(api, "__deactivate", {
      value: () => {
        alive = false;
      },
      enumerable: false,
    });
    return Object.freeze(api);
  }
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Shape adapters for the harnesses we know about. Each adapter is tiny on
 * purpose: adding another harness means registering one more adapter, not
 * changing the host.
 */
/**
 * DeepSeek Harness (dsh) plugins are Cordis modules exporting `name` and
 * `apply(ctx)`. They expect a context with services and tools; we only provide a
 * narrow facade, so a dsh plugin that needs Cordis DI or dsh tooling must be
 * wrapped by a dedicated adapter instead of being loaded as-is.
 */
export function makeDshFacade(api) {
  const disposers = [];
  const services = new Map();
  const logger = {
    debug: (msg) => api.log("debug", String(msg)),
    info: (msg) => api.log("info", String(msg)),
    warn: (msg) => api.log("warn", String(msg)),
    error: (msg) => api.log("error", String(msg)),
    success: (msg) => api.log("info", String(msg)),
  };
  const facade = {
    logger,
    on(event, handler) {
      const off = api.on(event, handler);
      disposers.push(off);
      return off;
    },
    provide(name, value) {
      services.set(name, value);
      return () => services.delete(name);
    },
    use(name) {
      return services.get(name);
    },
    effect(fn) {
      const result = fn();
      if (isFunction(result)) disposers.push(result);
      return result;
    },
    inject: [],
  };
  return { facade, disposers, services };
}

function dshCandidate(moduleExport) {
  const candidate = moduleExport?.default ?? moduleExport;
  if (!candidate || isFunction(candidate)) return null;
  if (!isFunction(candidate.apply)) return null;
  if (isFunction(candidate.setup)) return null;
  if (isPlainObject(candidate.hooks) || isPlainObject(candidate.server) || isPlainObject(candidate.manifest)) {
    return null;
  }
  if (typeof candidate.name !== "string" && !Array.isArray(candidate.inject)) return null;
  return candidate;
}

export const dshAdapter = {
  canHandle(moduleExport) {
    return dshCandidate(moduleExport) !== null;
  },
  toExtension(moduleExport, hint) {
    const candidate = dshCandidate(moduleExport) ?? moduleExport;
    const id = typeof candidate.name === "string" && candidate.name ? candidate.name : hint.id ?? "dsh-plugin";
    return defineExtension({
      id,
      async setup(api) {
        if (Array.isArray(candidate.inject) && candidate.inject.length) {
          api.log(
            "warn",
            `dsh plugin declares inject [${candidate.inject.join(", ")}]; the facade only provides logger/on/provide/use/effect`
          );
        }
        const { facade, disposers } = makeDshFacade(api);
        const runDisposers = () => {
          for (const off of disposers.splice(0).reverse()) {
            try {
              off();
            } catch {
              /* extension cleanup must not break others */
            }
          }
        };
        let returned;
        try {
          returned = await candidate.apply(facade, hint.options ?? {});
        } catch (error) {
          runDisposers();
          throw error;
        }
        return async () => {
          try {
            if (isFunction(returned)) await returned();
          } finally {
            runDisposers();
          }
        };
      },
    });
  },
};

async function dirShape(target) {
  const { stat, readFile: read } = await import("node:fs/promises");
  let info;
  try {
    info = await stat(target);
  } catch {
    return null;
  }
  if (!info.isDirectory()) return null;
  const manifest = await read(path.join(target, "package.json"), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => null);
  if (await fileExists(path.join(target, "main.py"))) return { kind: "python" };
  if (manifest?.dsh?.bundle || manifest?.dsh?.client) {
    return { kind: "directory", entry: manifest.main ?? "index.js" };
  }
  const entry = manifest?.exports?.["."] ?? manifest?.main ?? "index.js";
  return { kind: "directory", entry: typeof entry === "string" ? entry : "index.js" };
}

async function fileExists(file) {
  try {
    const { access } = await import("node:fs/promises");
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export const adapters = {
  native: {
    canHandle(moduleExport) {
      const candidate = moduleExport?.default ?? moduleExport;
      return isPlainObject(candidate) && isFunction(candidate.setup);
    },
    toExtension(moduleExport, hint) {
      return adaptExport(moduleExport, hint);
    },
  },
  function: {
    canHandle(moduleExport) {
      const candidate = moduleExport?.default ?? moduleExport;
      return isFunction(candidate);
    },
    toExtension(moduleExport, hint) {
      return adaptExport(moduleExport, hint);
    },
  },
  hooksObject: {
    canHandle(moduleExport) {
      const candidate = moduleExport?.default ?? moduleExport;
      return isPlainObject(candidate) && isPlainObject(candidate.hooks);
    },
    toExtension(moduleExport, hint) {
      return adaptExport(moduleExport, hint);
    },
  },
};

export function createHost(options) {
  const host = new PluginHost(options);
  // Order matters: the dsh adapter must win over the generic function shape.
  host.registerAdapter("dsh", dshAdapter);
  for (const [name, adapter] of Object.entries(adapters)) {
    host.registerAdapter(name, adapter);
  }
  return host;
}
