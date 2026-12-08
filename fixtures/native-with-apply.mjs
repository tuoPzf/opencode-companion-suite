export default { id: "native-with-apply", setup(api) { api.on("onTick", () => "native"); } };
export function apply() { throw new Error("must not be used"); }
