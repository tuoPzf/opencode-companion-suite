/**
 * Declarative adapters: describe a harness's plugin shape in options instead of
 * writing code, so a new harness can be supported by configuration.
 *
 * Two kinds:
 *   { kind: "module",  id, exports?: ["setup"] | "default", require?: [...], entry? }
 *   { kind: "process", id, command, args?, cwd?, timeoutMs? }
 *
 * The process kind is a JSON-lines bridge: the child receives
 *   {"type":"hook","hook":"onTick","payload":{...}}
 * and answers with one line
 *   {"ok":true,"value":...}  or  {"ok":false,"error":"..."}
 * It is meant for harnesses whose runtime is not JavaScript (AstrBot and
 * friends). The command comes from operator configuration, so it is trusted by
 * definition; it still runs with a timeout and is always terminated on unload.
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { defineExtension } from "../contract.js";

export class AdapterSpecError extends Error {
  constructor(message) {
    super(message);
    this.name = "AdapterSpecError";
  }
}

function asStringArray(value, name) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item)) {
    throw new AdapterSpecError(`${name} must be an array of non-empty strings`);
  }
  return [...value];
}

export function validateAdapterSpec(spec) {
  if (!spec || typeof spec !== "object") throw new AdapterSpecError("adapter must be an object");
  if (typeof spec.id !== "string" || !spec.id.trim()) throw new AdapterSpecError("adapter.id is required");
  if (spec.kind !== "module" && spec.kind !== "process") {
    throw new AdapterSpecError(`adapter ${spec.id}: kind must be "module" or "process"`);
  }
  if (spec.kind === "module") {
    return {
      id: spec.id,
      kind: "module",
      // Which export carries setup: "default", "setup", or a named export.
      exports: typeof spec.exports === "string" ? [spec.exports] : asStringArray(spec.exports, "exports"),
      entry: typeof spec.entry === "string" ? spec.entry : undefined,
    };
  }
  if (typeof spec.command !== "string" || !spec.command) {
    throw new AdapterSpecError(`adapter ${spec.id}: command is required`);
  }
  return {
    id: spec.id,
    kind: "process",
    command: spec.command,
    args: asStringArray(spec.args, "args"),
    timeoutMs: (() => {
      if (spec.timeoutMs === undefined) return 5000;
      if (typeof spec.timeoutMs !== "number" || !Number.isFinite(spec.timeoutMs) || spec.timeoutMs <= 0) {
        throw new AdapterSpecError(`adapter ${spec.id}: timeoutMs must be a positive number`);
      }
      return spec.timeoutMs;
    })(),
    hooks: asStringArray(spec.hooks, "hooks"),
  };
}

function findSetupCandidate(moduleExport, exportsList) {
  const names = exportsList.length ? exportsList : ["setup"];
  for (const name of names) {
    const value = name === "default" ? moduleExport.default ?? moduleExport : moduleExport?.[name];
    if (typeof value === "function") return value;
    if (value && typeof value === "object" && typeof value.setup === "function") return value.setup.bind(value);
    if (value && typeof value === "object" && typeof value.apply === "function") return value.apply.bind(value);
  }
  return null;
}

export function moduleAdapter(spec) {
  const config = validateAdapterSpec(spec);
  return {
    canHandle(moduleExport) {
      return findSetupCandidate(moduleExport, config.exports) !== null;
    },
    toExtension(moduleExport, hint) {
      const setup = findSetupCandidate(moduleExport, config.exports);
      if (!setup) throw new AdapterSpecError(`adapter ${config.id}: no usable setup export`);
      return defineExtension({
        id: hint?.id ?? config.id,
        setup,
      });
    },
  };
}

export function processAdapter(spec) {
  const config = validateAdapterSpec(spec);
  return {
    needsModule: false,
    canHandle() {
      // A process adapter is opted into explicitly; it is never auto-detected.
      return false;
    },
    toExtension(_moduleExport, hint) {
      return defineExtension({
        id: hint?.id ?? config.id,
        async setup(api) {
          const child = spawn(config.command, config.args, {
            stdio: ["pipe", "pipe", "pipe"],
            cwd: hint?.baseDirectory,
          });
          const lines = createInterface({ input: child.stdout });
          let nextId = 1;
          const pending = new Map();
          let dead = false;
          let stderr = "";
          let writeChain = Promise.resolve();

          const failAll = (error) => {
            dead = true;
            for (const [, waiter] of pending) waiter.reject(error);
            pending.clear();
          };

          child.on("error", (error) => {
            failAll(new Error(`bridge spawn error: ${error.message}`));
          });
          child.stdin.on("error", (error) => {
            failAll(new Error(`bridge stdin error: ${error.message}`));
          });
          child.stderr.on("data", (chunk) => {
            stderr = (stderr + chunk.toString()).slice(-2000);
          });
          lines.on("line", (line) => {
            let answer;
            try {
              answer = JSON.parse(line);
            } catch {
              failAll(new Error(`bridge sent invalid JSON: ${line.slice(0, 200)}`));
              return;
            }
            if (!answer || typeof answer !== "object") {
              failAll(new Error("bridge sent a non-object reply"));
              return;
            }
            const waiter = pending.get(answer.id);
            if (!waiter) {
              api.log("warn", `bridge replied with unknown id ${answer.id}`);
              return;
            }
            pending.delete(answer.id);
            clearTimeout(waiter.timer);
            waiter.resolve(answer);
          });
          child.on("close", (code) => {
            if (!dead) {
              failAll(new Error(`bridge closed (${code}); stderr=${stderr.slice(-400)}`));
            }
          });

          const request = (message) => {
            if (dead) return Promise.reject(new Error("bridge is not running"));
            const id = nextId++;
            return new Promise((resolve, reject) => {
              const fail = (error) => {
                clearTimeout(timer);
                pending.delete(id);
                reject(error);
              };
              const timer = setTimeout(() => {
                pending.delete(id);
                child.kill("SIGKILL");
                failAll(new Error(`bridge timed out after ${config.timeoutMs}ms`));
                reject(new Error(`bridge timed out after ${config.timeoutMs}ms`));
              }, config.timeoutMs);
              pending.set(id, {
                timer,
                resolve: (answer) => {
                  if (answer.ok) resolve(answer.value);
                  else reject(new Error(String(answer.error ?? "bridge hook failed")));
                },
                reject: fail,
              });
              // Serialise writes; the timeout above also covers a stalled pipe.
              writeChain = writeChain
                .then(() => {
                  if (dead) throw new Error("bridge is not running");
                  return new Promise((res, rej) => {
                    const ok = child.stdin.write(`${JSON.stringify({ ...message, id })}\n`);
                    if (ok) return res();
                    child.stdin.once("drain", res);
                    child.stdin.once("error", rej);
                  });
                })
                .catch((error) => fail(error));
            });
          };

          try {
            const init = await request({ type: "init", options: hint?.options ?? {} });
            if (init !== true) {
              throw new Error(`bridge refused init: ${JSON.stringify(init)?.slice(0, 200)}`);
            }
            const hooks = Array.isArray(config.hooks) && config.hooks.length
              ? config.hooks
              : ["onTick", "beforeSpeak", "afterSpeak", "onMemoryRecall", "onMemoryStore"];
            for (const hook of hooks) {
              api.on(hook, (payload) => request({ type: "hook", hook, payload }));
            }
          } catch (error) {
            child.kill("SIGKILL");
            throw error;
          }
          return async () => {
            try {
              await request({ type: "shutdown" });
            } catch {
              /* the child may already be gone */
            }
            dead = true;
            child.kill("SIGTERM");
            await new Promise((resolve) => {
              const timer = setTimeout(() => {
                child.kill("SIGKILL");
                resolve();
              }, 1000);
              child.once("exit", () => {
                clearTimeout(timer);
                resolve();
              });
            });
          };
        },
      });
    },
  };
}

export function adapterFromSpec(spec) {
  const config = validateAdapterSpec(spec);
  return config.kind === "process" ? processAdapter(config) : moduleAdapter(config);
}
