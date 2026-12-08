export default function setup(api) {
  api.on("afterSpeak", (payload) => ({ bubbles: payload?.bubbles ?? 0 }));
}
