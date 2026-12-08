export default {
  id: "fixture-opencode",
  setup(ctx) {
    ctx.on?.("beforeSpeak", () => "opencode-shaped");
    return () => {};
  },
};
