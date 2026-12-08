/** Options for the companion suite. Fail loudly, never guess silently. */

export class OptionError extends Error {
  constructor(message) {
    super(message);
    this.name = "OptionError";
  }
}

function positiveNumber(value, name, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new OptionError(`${name} must be a positive number`);
  }
  return value;
}

function normaliseAdapterSpec(entry, index) {
  if (!entry || typeof entry !== "object") throw new OptionError(`adapters[${index}] must be an object`);
  const kind = entry.kind === "process" ? "process" : entry.kind === "module" ? "module" : null;
  if (!kind) throw new OptionError(`adapters[${index}].kind must be "module" or "process"`);
  if (typeof entry.id !== "string" || !entry.id) throw new OptionError(`adapters[${index}].id is required`);
  if (kind === "process") {
    if (typeof entry.command !== "string" || !entry.command) {
      throw new OptionError(`adapters[${index}].command is required for a process adapter`);
    }
    if (entry.timeoutMs !== undefined && (typeof entry.timeoutMs !== "number" || !Number.isFinite(entry.timeoutMs) || entry.timeoutMs <= 0)) {
      throw new OptionError(`adapters[${index}].timeoutMs must be a positive number`);
    }
    if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some((a) => typeof a !== "string" || !a))) {
      throw new OptionError(`adapters[${index}].args must be a string array`);
    }
    return { ...entry, kind };
  }
  if (entry.exports !== undefined && typeof entry.exports !== "string" && !Array.isArray(entry.exports)) {
    throw new OptionError(`adapters[${index}].exports must be a string or array`);
  }
  if (entry.hooks !== undefined && (!Array.isArray(entry.hooks) || entry.hooks.some((h) => typeof h !== "string" || !h))) {
    throw new OptionError(`adapters[${index}].hooks must be a string array`);
  }
  return { ...entry, kind };
}

export function normaliseOptions(raw) {
  if (!raw || typeof raw !== "object") {
    throw new OptionError("options must be an object");
  }
  const chatDirectory = raw.chatDirectory;
  if (typeof chatDirectory !== "string" || !chatDirectory.startsWith("/")) {
    throw new OptionError("chatDirectory must be an absolute path");
  }
  const providerID = raw.providerID;
  const modelID = raw.modelID;
  if (typeof providerID !== "string" || !providerID) {
    throw new OptionError("providerID is required");
  }
  if (typeof modelID !== "string" || !modelID) {
    throw new OptionError("modelID is required");
  }

  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    throw new OptionError("enabled must be a boolean");
  }
  if (raw.extensions !== undefined && !Array.isArray(raw.extensions)) {
    throw new OptionError("extensions must be an array");
  }
  const extensions = raw.extensions ?? [];
  const reserved = new Set(["dsh", "native", "function", "hooksObject"]);
  const adapters = (() => {
    if (raw.adapters === undefined) return [];
    if (!Array.isArray(raw.adapters)) throw new OptionError("adapters must be an array");
    const seen = new Set();
    return raw.adapters.map((entry, index) => {
      const spec = normaliseAdapterSpec(entry, index);
      if (reserved.has(spec.id)) throw new OptionError(`adapters[${index}].id ${spec.id} is reserved`);
      if (seen.has(spec.id)) throw new OptionError(`adapters[${index}].id ${spec.id} is duplicated`);
      seen.add(spec.id);
      return spec;
    });
  })();
  const parsedExtensions = extensions.map((entry, index) => {
    if (typeof entry === "string") return { specifier: entry, id: undefined, options: {} };
    if (entry && typeof entry === "object" && entry.adapter !== undefined && typeof entry.adapter !== "string") {
      throw new OptionError(`extensions[${index}].adapter must be a string`);
    }
    if (entry && typeof entry === "object" && typeof entry.specifier === "string") {
      if (entry.id !== undefined && (typeof entry.id !== "string" || !entry.id)) {
        throw new OptionError(`extensions[${index}].id must be a non-empty string`);
      }
      if (entry.options !== undefined && (typeof entry.options !== "object" || entry.options === null || Array.isArray(entry.options))) {
        throw new OptionError(`extensions[${index}].options must be an object`);
      }
      return {
        specifier: entry.specifier,
        id: entry.id,
        adapter: entry.adapter,
        options: entry.options ?? {},
      };
    }
    throw new OptionError(`extensions[${index}] must be a path or {specifier, id?, options?}`);
  });

  return {
    enabled: raw.enabled !== false,
    chatDirectory,
    providerID,
    modelID,
    variant: (() => {
      if (raw.variant === undefined) return undefined;
      if (typeof raw.variant !== "string" || !raw.variant) throw new OptionError("variant must be a non-empty string");
      return raw.variant;
    })(),
    agentID: raw.agentID === null ? null : typeof raw.agentID === "string" && raw.agentID ? raw.agentID : "companion",
    capabilityNote: raw.capabilityNote !== false,
    memoryDirectory: (() => {
      if (raw.memoryDirectory === undefined || raw.memoryDirectory === null) return null;
      if (typeof raw.memoryDirectory !== "string" || !raw.memoryDirectory.startsWith("/")) {
        throw new OptionError("memoryDirectory must be an absolute path or null");
      }
      return raw.memoryDirectory;
    })(),
    persona:
      typeof raw.persona === "string" && raw.persona.trim()
        ? raw.persona.trim()
        : "你是一个说话自然的聊天搭子：语气轻松、句子短，偶尔有点小脾气但心软。",
    tickMinutes: Math.min(Math.max(positiveNumber(raw.tickMinutes, "tickMinutes", 5), 1), 1440),
    minGapMinutes: positiveNumber(raw.minGapMinutes, "minGapMinutes", 30),
    quietMs: positiveNumber(raw.quietMs, "quietMs", 5000),
    replyTimeoutMs: positiveNumber(raw.replyTimeoutMs, "replyTimeoutMs", 120000),
    utcOffsetMinutes: (() => {
      if (raw.utcOffsetMinutes === undefined) return 480;
      if (!Number.isInteger(raw.utcOffsetMinutes) || Math.abs(raw.utcOffsetMinutes) > 14 * 60) {
        throw new OptionError("utcOffsetMinutes must be an integer within ±14h");
      }
      return raw.utcOffsetMinutes;
    })(),
    stateKey: typeof raw.stateKey === "string" && raw.stateKey ? raw.stateKey : "companion-suite/state",
    adapters,
    extensions: parsedExtensions,
  };
}
