import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const reply = (value) => process.stdout.write(JSON.stringify({ id: message.id, ...value }) + "\n");
  if (message.type === "init") return reply({ ok: true, value: true });
  if (message.type === "shutdown") { reply({ ok: true }); return process.exit(0); }
  if (message.type === "hook") {
    if (message.hook === "onTick") return reply({ ok: true, value: { from: "bridge", payload: message.payload } });
    return reply({ ok: true, value: null });
  }
  reply({ ok: false, error: "unknown message" });
});
