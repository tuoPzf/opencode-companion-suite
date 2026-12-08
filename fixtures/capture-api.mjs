export default {
  id: "capture",
  setup(api) {
    globalThis.__capturedApi = api;
  },
};
