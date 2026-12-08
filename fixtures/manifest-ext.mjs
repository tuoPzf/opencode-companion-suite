export const manifest = { id: "fixture-manifest", version: "0.2.0" };
export function activate(api) {
  api.on("onMemoryRecall", () => ["mem-a"]);
}
