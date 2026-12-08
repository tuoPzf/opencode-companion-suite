import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  const reply = (v) => process.stdout.write(JSON.stringify({ id: m.id, ...v }) + "\n");
  if (m.type === "init") return reply({ ok: true, value: true });
  if (m.type === "shutdown") { reply({ ok: true }); return process.exit(0); }
  if (m.type === "hook") {
    if (m.payload?.mode === "hang") return; // never answers
    if (m.payload?.mode === "die") return process.exit(3);
    return reply({ ok: true, value: { echo: m.payload, hook: m.hook } });
  }
  reply({ ok: false, error: "unknown" });
});
