/** Tiny durable state on top of ctx.storage. Corrupt state is rejected. */

export class StateError extends Error {
  constructor(message) {
    super(message);
    this.name = "StateError";
  }
}

const EMPTY = Object.freeze({
  lastSpoke: null,
  lastTick: null,
  unanswered: 0,
  speaks: 0,
  lastReason: "",
  lastDecision: "",
});

function finiteOrNull(value, name) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new StateError(`${name} must be a finite number or null`);
  }
  return value;
}

export function normaliseState(raw) {
  if (!raw || typeof raw !== "object") throw new StateError("state must be an object");
  const unanswered = raw.unanswered ?? 0;
  const speaks = raw.speaks ?? 0;
  for (const [name, value] of [["unanswered", unanswered], ["speaks", speaks]]) {
    if (!Number.isInteger(value) || value < 0) throw new StateError(`${name} must be a non-negative integer`);
  }
  for (const key of ["lastReason", "lastDecision"]) {
    if (raw[key] !== undefined && typeof raw[key] !== "string") throw new StateError(`${key} must be a string`);
  }
  return {
    lastSpoke: finiteOrNull(raw.lastSpoke, "lastSpoke"),
    lastTick: finiteOrNull(raw.lastTick, "lastTick"),
    unanswered,
    speaks,
    lastReason: raw.lastReason ?? "",
    lastDecision: raw.lastDecision ?? "",
  };
}

export function createState(storage, key) {
  if (!storage || typeof storage.get !== "function" || typeof storage.set !== "function") {
    throw new StateError("ctx.storage with get/set is required");
  }
  return {
    async read() {
      const raw = await storage.get(key);
      if (raw === undefined || raw === null) return { ...EMPTY };
      try {
        return normaliseState(raw);
      } catch (error) {
        throw new StateError(`stored state is invalid: ${error.message}`);
      }
    },
    async write(state) {
      const clean = normaliseState(state);
      await storage.set(key, clean);
      return clean;
    },
  };
}
