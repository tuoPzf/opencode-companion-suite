/**
 * Stable contract shared by the suite and anything it loads.
 *
 * A host extension is any module that exports one of the shapes below. The
 * loader adapts foreign shapes into this contract, so an extension does not
 * have to know which harness originally defined it.
 *
 *   defineExtension({ id, version, requires, setup })
 *
 * `setup(api)` may return a cleanup function. The api is intentionally small:
 * it is the only surface an extension can touch, which keeps foreign plugins
 * from reaching into the host or OpenCode directly.
 */

export const CONTRACT_VERSION = 2;

export const HOOKS = Object.freeze([
  "onTick", // chance to veto or annotate a proactive decision
  "beforeSpeak", // transform the bubbles the model produced
  "afterSpeak", // observe what was actually sent
  "onMemoryRecall", // provide context before the judge runs
  "onMemoryStore", // observe/store after the turn
]);

export function defineExtension(definition) {
  if (!definition || typeof definition !== "object") {
    throw new TypeError("extension definition must be an object");
  }
  const { id, setup } = definition;
  if (typeof id !== "string" || !id.trim()) {
    throw new TypeError("extension needs a non-empty id");
  }
  if (typeof setup !== "function") {
    throw new TypeError(`extension ${id} needs a setup(api) function`);
  }
  const requires = Array.isArray(definition.requires) ? [...definition.requires] : [];
  return {
    id: id.trim(),
    version: typeof definition.version === "string" ? definition.version : "0.0.0",
    requires,
    description: typeof definition.description === "string" ? definition.description : "",
    setup,
    contract: definition.contract ?? CONTRACT_VERSION,
  };
}

/** Small helper for extensions that only want to react to one hook. */
export function hooksOnly(id, handlers) {
  return defineExtension({
    id,
    setup(api) {
      for (const [name, handler] of Object.entries(handlers)) {
        api.on(name, handler);
      }
    },
  });
}
