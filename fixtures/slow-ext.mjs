export default { id: "fixture-slow", setup(api) { api.on("onTick", () => new Promise(() => {})); } };
