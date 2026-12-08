import assert from "node:assert/strict";
import test from "node:test";

import { normaliseOptions, OptionError } from "../src/config.js";
import { createState, normaliseState, StateError } from "../src/state.js";
import { parseVerdict, buildPrompt } from "../src/index.js";

test("options require an absolute chat directory and a model", () => {
  assert.throws(() => normaliseOptions({}), OptionError);
  assert.throws(() => normaliseOptions({ chatDirectory: "chat", providerID: "p", modelID: "m" }), /absolute/);
  const options = normaliseOptions({ chatDirectory: "/tmp/example-chat", providerID: "p", modelID: "m" });
  assert.equal(options.tickMinutes, 5);
  assert.equal(options.agentID, "companion");
  assert.deepEqual(options.extensions, []);
});

test("extensions accept strings and objects", () => {
  const options = normaliseOptions({
    chatDirectory: "/tmp/example-chat",
    providerID: "p",
    modelID: "m",
    extensions: ["./memory", { specifier: "./extra", id: "extra", options: { x: 1 } }],
  });
  assert.equal(options.extensions[0].specifier, "./memory");
  assert.equal(options.extensions[1].id, "extra");
  assert.deepEqual(options.extensions[1].options, { x: 1 });
});

test("non-positive timings are rejected", () => {
  for (const key of ["tickMinutes", "minGapMinutes", "quietMs", "replyTimeoutMs"]) {
    assert.throws(
      () => normaliseOptions({ chatDirectory: "/tmp/example-chat", providerID: "p", modelID: "m", [key]: 0 }),
      OptionError
    );
  }
});

test("state round-trips and rejects garbage", async () => {
  const memory = new Map();
  const storage = {
    async get(key) { return memory.get(key); },
    async set(key, value) { memory.set(key, value); },
  };
  const state = createState(storage, "k");
  assert.equal((await state.read()).unanswered, 0);
  await state.write({ ...(await state.read()), unanswered: 2, lastSpoke: 1000 });
  assert.equal((await state.read()).unanswered, 2);
  assert.throws(() => normaliseState({ unanswered: -1 }), StateError);
  assert.throws(() => normaliseState({ lastSpoke: "soon" }), StateError);
});

test("verdict parsing is strict and clamps bubbles", () => {
  assert.deepEqual(parseVerdict('{"speak": true, "bubbles": 9, "title": "吃饭了吗"}'), {
    speak: true,
    bubbles: 3,
    title: "吃饭了吗",
    reason: "",
  });
  assert.equal(parseVerdict("nope").speak, false);
  assert.equal(parseVerdict('{"speak": "yes"}').reason, "missing-speak");
  assert.equal(parseVerdict('{"speak": true, "title": "主动陪伴"}').title, "");
});

test("prompt carries time, quiet minutes and the last exchange", () => {
  const prompt = buildPrompt({
    moment: new Date(Date.UTC(2026, 11, 8, 1, 0)),
    options: { utcOffsetMinutes: 480 },
    minutesSince: 75,
    unanswered: 1,
    recent: { items: [["assistant", "早啊"], ["user", "在忙"]], lastUserAt: Date.UTC(2026, 11, 8, 0, 30) },
  });
  assert.match(prompt, /75 分钟/);
  assert.match(prompt, /对方：在忙/);
  assert.match(prompt, /约 30 分钟/);
});

test("adapter specs are validated in options", () => {
  const base = { chatDirectory: "/tmp/example-chat", providerID: "p", modelID: "m" };
  assert.throws(() => normaliseOptions({ ...base, adapters: "nope" }), OptionError);
  assert.throws(
    () => normaliseOptions({ ...base, adapters: [{ id: "p", kind: "process", command: "x", timeoutMs: -1 }] }),
    /timeoutMs/
  );
  assert.throws(
    () => normaliseOptions({ ...base, adapters: [{ id: "dsh", kind: "module" }] }),
    /reserved/
  );
  assert.throws(
    () => normaliseOptions({ ...base, adapters: [{ id: "a", kind: "module" }, { id: "a", kind: "module" }] }),
    /duplicated/
  );
  const ok = normaliseOptions({ ...base, adapters: [{ id: "custom", kind: "module", exports: ["activate"] }] });
  assert.equal(ok.adapters[0].exports[0], "activate");
});

test("proactive memory writes a rolling file and index pointer", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { recordProactiveMemory } = await import("../src/index.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-"));
  await recordProactiveMemory(dir, { title: "下雨了", text: "第一句", sessionID: "ses_a", at: new Date("2026-12-08T01:00:00Z") });
  await recordProactiveMemory(dir, { title: "早上", text: "第二句", sessionID: "ses_b", at: new Date("2026-12-08T02:00:00Z") });
  const body = fs.readFileSync(path.join(dir, "companion-proactive.md"), "utf8");
  assert.match(body, /name: companion-proactive/);
  assert.match(body, /## 2026-12-08T01:00:00.000Z 下雨了/);
  assert.match(body, /第一句/);
  assert.match(body, /第二句/);
  const index = fs.readFileSync(path.join(dir, "MEMORY.md"), "utf8");
  assert.match(index, /companion-proactive\.md/);
  assert.equal(fs.statSync(path.join(dir, "companion-proactive.md")).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("capability note is appended once and never overwrites the persona", async () => {
  const suite = (await import("../src/index.js")).default;
  const made = [];
  const ctxFor = (system) => ({
    options: { chatDirectory: "/tmp/example-chat", providerID: "p", modelID: "m" },
    log: () => {},
    storage: { async get() { return undefined; }, async set() {} },
    agent: {
      async get() { return { id: "companion", system }; },
      async transform(fn) {
        fn({ update: (id, mutate) => { const a = { system }; mutate(a); made.push(a.system); } });
      },
    },
    session: { async list() { return { data: [] }; } },
    generate: { async text() { return "{}"; } },
  });

  await suite.setup(ctxFor("原始人设"));
  assert.equal(made.length, 1);
  assert.match(made[0], /原始人设/);
  assert.match(made[0], /companion-suite:capability/);

  made.length = 0;
  const withMarker = `原始人设\n\n[companion-suite:capability]\n已有说明`;
  await suite.setup(ctxFor(withMarker));
  assert.deepEqual(made, [withMarker], "already-present note must not change the system");

  made.length = 0;
  const broken = ctxFor("原始人设");
  broken.agent.get = async () => { throw new Error("lookup failed"); };
  await suite.setup(broken);
  assert.deepEqual(made, [], "a failed lookup must not create or overwrite the agent");

  const weird = ctxFor("原始人设");
  weird.agent.get = async () => ({ data: { name: "companion" } });
  await suite.setup(weird);
  assert.deepEqual(made, [], "an object without an id must not fall into the create branch");

  const noGet = ctxFor("原始人设");
  delete noGet.agent.get;
  await suite.setup(noGet);
  assert.deepEqual(made, [], "an agent without a get function must not be overwritten");
});
