export function customSetup(api) {
  api.on("onTick", () => "custom");
}
