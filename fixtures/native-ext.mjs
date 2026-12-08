import { defineExtension } from "../src/contract.js";

export default defineExtension({
  id: "fixture-native",
  version: "1.2.3",
  setup(api) {
    api.log("info", "hello");
    api.on("onTick", (payload) => ({ annotate: "native", seen: payload?.n ?? 0 }));
    return () => { globalThis.__nativeCleaned = (globalThis.__nativeCleaned ?? 0) + 1; };
  },
});
