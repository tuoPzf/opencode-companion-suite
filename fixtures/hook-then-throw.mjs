export default {
  id: "hook-then-throw",
  setup(api) {
    api.on("onTick", () => ({ leaked: true }));
    throw new Error("late failure");
  },
};
