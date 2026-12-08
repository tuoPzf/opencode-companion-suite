import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { createHost } from "../src/loader.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, "..", "fixtures", name);

test("duplicate ids across different files are rejected", async () => {
  const host = createHost();
  await host.load(fixture("native-ext.mjs"));
  await assert.rejects(host.load(fixture("native-copy.mjs")), /id already loaded/);
  await host.unloadAll();
});

test("a setup that registers hooks then throws leaves no hooks behind", async () => {
  const host = createHost();
  await assert.rejects(host.load(fixture("hook-then-throw.mjs"), { id: "htt" }), /late failure/);
  assert.deepEqual(await host.call("onTick", {}), []);
});

test("disabled extensions are not even imported", async () => {
  const host = createHost();
  globalThis.__disabledLoaded = 0;
  const handle = await host.load(fixture("side-effect.mjs"), { options: { enabled: false } });
  assert.equal(handle.disabled, true);
  assert.equal(globalThis.__disabledLoaded, 0);
  assert.equal(host.list().length, 0);
});

test("setup that never resolves times out", async () => {
  const host = createHost({ setupTimeoutMs: 50 });
  await assert.rejects(host.load(fixture("hang-setup.mjs"), { id: "hang" }), /timed out/);
});

test("api is rejected after unload", async () => {
  const host = createHost();
  await host.load(fixture("capture-api.mjs"), { id: "capture" });
  const api = globalThis.__capturedApi;
  await host.unloadAll();
  assert.throws(() => api.on("onTick", () => {}), /after unload/);
});

test("specifiers cannot escape the allowed plugin root", async () => {
  const host = createHost();
  await assert.rejects(
    host.load("../../etc/passwd", { baseDirectory: "/tmp/example-chat", allowedRoot: "/tmp/example-chat/.opencode/plugins" }),
    /escapes/
  );
  await assert.rejects(host.load("data:text/javascript,1", {}), /unsupported specifier/);
});

test("file:// specifiers obey the allowed root", async () => {
  const host = createHost();
  await assert.rejects(
    host.load("file:///etc/hosts", { allowedRoot: "/tmp/example-chat/.opencode/plugins" }),
    /escapes/
  );
});

test("runTick passes the new assistant texts to afterSpeak", async () => {
  const { runTick } = await import("../src/index.js");
  const storage = new Map();
  const store = {
    async get(key) { return storage.get(key); },
    async set(key, value) { storage.set(key, value); },
  };
  const seen = [];
  const host = {
    async call(name, payload) {
      if (name === "afterSpeak") seen.push(payload);
      return [];
    },
  };
  let round = 0;
  const ctx = {
    session: {
      async list() { return { data: [] }; },
      async context() {
        round += 1;
        // First two polls stream a bubble, then it stays stable.
        const content = round > 2 ? [{ type: "text", text: "嗨" }] : [{ type: "text", text: round === 1 ? "" : "嗨" }];
        return [{ type: "assistant", content }];
      },
      async create() { return { id: "ses_x" }; },
      async update() {},
      async synthetic() {},
    },
    generate: { async text() { return '{"speak": true, "bubbles": 2, "title": "打招呼"}'; } },
  };
  const { createState } = await import("../src/state.js");
  const state = createState(store, "k");
  const options = {
    chatDirectory: "/tmp/example-chat", providerID: "p", modelID: "m", agentID: "companion",
    tickMinutes: 5, minGapMinutes: 4, quietMs: 1, replyTimeoutMs: 5000, utcOffsetMinutes: 480,
    extensions: [],
  };
  const result = await runTick({ ctx, options, host, state });
  assert.equal(result.spoke, true);
  assert.deepEqual(seen[0].bubbles, ["嗨"]);
  assert.equal((await state.read()).unanswered, 1);
});

test("loads a dsh-style plugin directory and bridges its facade", async () => {
  const host = createHost();
  const log = [];
  const h = createHost({ log: (entry) => log.push(entry.message) });
  await h.load(fixture("dsh-hello"), { id: "dsh" });
  const results = await h.call("onTick", {});
  assert.deepEqual(results[0].value, { from: "dsh" });
  assert.equal(h.list()[0].id, "dsh-hello");
  assert.ok(log.some((line) => line.includes("plugin loaded")));
  await h.unloadAll();
  assert.equal(globalThis.__dshCleaned, true);
  assert.equal(host.list().length, 0);
});

test("a python harness plugin is rejected with a bridge hint", async () => {
  const host = createHost();
  await assert.rejects(host.load(fixture("py-hello"), { id: "py" }), /bridge adapter/);
});

test("a package.json entry cannot escape its plugin directory", async () => {
  const host = createHost();
  await assert.rejects(host.load(fixture("escape-entry"), { id: "esc" }), /escapes/);
});

test("a native {setup} plugin with a named apply stays native", async () => {
  const host = createHost();
  await host.load(fixture("native-with-apply.mjs"), { id: "nwa" });
  const results = await host.call("onTick", {});
  assert.deepEqual(results[0].value, "native");
  await host.unloadAll();
});

test("async dsh apply cleans up on unload", async () => {
  const host = createHost();
  await host.load(fixture("dsh-async.mjs"), { id: "dsh-async" });
  await host.unloadAll();
  assert.equal(globalThis.__asyncCleaned, true);
  assert.equal(globalThis.__effectRan, true);
});

test("dsh apply throwing still runs its effects' disposers", async () => {
  const host = createHost();
  await assert.rejects(host.load(fixture("dsh-throws.mjs"), { id: "dsh-throws" }), /apply failed/);
  assert.equal(globalThis.__effectAfterThrow, true);
  assert.equal(globalThis.__effectDisposed, true);
});

test("a declarative module adapter supports a new export name", async () => {
  const { createHost } = await import("../src/loader.js");
  const { adapterFromSpec } = await import("../src/adapters/spec.js");
  const host = createHost();
  host.registerAdapter("custom", adapterFromSpec({ id: "custom", kind: "module", exports: ["customSetup"] }));
  await host.load(fixture("custom-export.mjs"), { id: "custom-ext" });
  assert.deepEqual((await host.call("onTick", {}))[0].value, "custom");
  await host.unloadAll();
});

test("a process adapter bridges hooks over JSON lines", async () => {
  const { createHost } = await import("../src/loader.js");
  const { adapterFromSpec } = await import("../src/adapters/spec.js");
  const host = createHost();
  host.registerAdapter(
    "bridge",
    adapterFromSpec({
      id: "bridge",
      kind: "process",
      command: process.execPath,
      args: [fixture("bridge.mjs")],
      timeoutMs: 3000,
    })
  );
  await host.load(fixture("custom-export.mjs"), { id: "bridge-ext", forceAdapter: "bridge", baseDirectory: fixture(".") });
  const results = await host.call("onTick", { n: 3 });
  assert.equal(results[0].value.from, "bridge");
  await host.unloadAll();
});

test("invalid adapter specs are rejected", async () => {
  const { adapterFromSpec } = await import("../src/adapters/spec.js");
  assert.throws(() => adapterFromSpec({ kind: "module" }), /id is required/);
  assert.throws(() => adapterFromSpec({ id: "x", kind: "weird" }), /kind/);
  assert.throws(() => adapterFromSpec({ id: "p", kind: "process" }), /command/);
});

async function bridgeHost(extra = {}) {
  const { createHost } = await import("../src/loader.js");
  const { adapterFromSpec } = await import("../src/adapters/spec.js");
  const host = createHost();
  host.registerAdapter(
    "modes",
    adapterFromSpec({
      id: "modes",
      kind: "process",
      command: process.execPath,
      args: [fixture("bridge-modes.mjs")],
      timeoutMs: 200,
      ...extra,
    })
  );
  return host;
}

test("parallel bridge hooks keep their own responses", async () => {
  const host = await bridgeHost({ timeoutMs: 2000 });
  await host.load(fixture("custom-export.mjs"), { id: "par1", forceAdapter: "modes", baseDirectory: fixture(".") });
  await host.load(fixture("custom-export2.mjs"), { id: "par2", forceAdapter: "modes", baseDirectory: fixture(".") });
  const [first, second] = await Promise.all([
    host.call("onTick", { a: 1 }),
    host.call("onTick", { a: 2 }),
  ]);
  try {
    // Each call fans out to both extensions; results must stay paired per call.
    assert.deepEqual(first.map((result) => result.value.echo.a), [1, 1]);
    assert.deepEqual(second.map((result) => result.value.echo.a), [2, 2]);
  } finally {
    await host.unloadAll();
  }
});

test("a bridge timeout does not misattribute the next reply", async () => {
  const host = await bridgeHost({ timeoutMs: 150 });
  await host.load(fixture("custom-export.mjs"), { id: "hang", forceAdapter: "modes", baseDirectory: fixture(".") });
  const first = await host.call("onTick", { mode: "hang" });
  assert.equal(first[0].ok, false);
  const second = await host.call("onTick", { mode: "normal" });
  assert.equal(second[0].ok, false);
  assert.match(second[0].error, /not running|closed/);
  await host.unloadAll();
});

test("a child that dies mid-hook rejects cleanly", async () => {
  const host = await bridgeHost({ timeoutMs: 2000 });
  await host.load(fixture("custom-export.mjs"), { id: "die", forceAdapter: "modes", baseDirectory: fixture(".") });
  const results = await host.call("onTick", { mode: "die" });
  assert.equal(results[0].ok, false);
  await host.unloadAll();
});

test("a missing bridge command fails setup without crashing", async () => {
  const { createHost } = await import("../src/loader.js");
  const { adapterFromSpec } = await import("../src/adapters/spec.js");
  const host = createHost();
  host.registerAdapter(
    "missing",
    adapterFromSpec({ id: "missing", kind: "process", command: "/nonexistent-bridge", args: [] })
  );
  await assert.rejects(
    host.load(fixture("custom-export.mjs"), { id: "missing", forceAdapter: "missing", baseDirectory: fixture(".") }),
    /failed in setup/
  );
});

test("forcing a process adapter works for a python-shaped directory", async () => {
  const host = await bridgeHost({ timeoutMs: 2000 });
  await host.load(fixture("py-hello"), { id: "py-bridge", forceAdapter: "modes", baseDirectory: fixture(".") });
  const results = await host.call("onTick", { ok: 1 });
  assert.equal(results[0].value.echo.ok, 1);
  await host.unloadAll();
});


test("a user message during the turn stops the burst", async () => {
  const { runTick } = await import("../src/index.js");
  const { createState } = await import("../src/state.js");
  const storage = new Map();
  const store = {
    async get(key) { return storage.get(key); },
    async set(key, value) { storage.set(key, value); },
  };
  let polls = 0;
  const ctx = {
    session: {
      async list() {
        return { data: [{ id: "ses_x", agent: "companion", location: { directory: "/tmp/example-chat" },
          metadata: { "opencode-proactive-companion": { purpose: "proactive-companion" } }, time: { updated: 1 } }] };
      },
      async context() {
        polls += 1;
        // First poll: only the assistant. Later: the user answers.
        if (polls > 3) return [{ type: "assistant", content: [{ type: "text", text: "嗨" }] }, { type: "user", text: "在呢" }];
        return [{ type: "assistant", content: [{ type: "text", text: "" }] }];
      },
      async create() { return { id: "ses_new" }; },
      async update() {},
      async synthetic() {},
    },
    generate: { async text() { return '{"speak": true, "bubbles": 2, "title": "打个招呼"}'; } },
  };
  const host = { async call() { return []; } };
  const options = {
    chatDirectory: "/tmp/example-chat", providerID: "p", modelID: "m", agentID: "companion",
    tickMinutes: 5, minGapMinutes: 4, quietMs: 400, replyTimeoutMs: 5000, utcOffsetMinutes: 480,
    extensions: [],
  };
  const state = createState(store, "k");
  const memory = await import("node:fs");
  const memDir = memory.mkdtempSync("/tmp/example-mem-");
  options.memoryDirectory = memDir;
  const result = await runTick({ ctx, options, host, state });
  assert.equal(result.spoke, false);
  assert.equal((await state.read()).unanswered, 0);
  assert.equal(memory.existsSync(`${memDir}/companion-proactive.md`), false, "an empty turn must not write memory");
  memory.rmSync(memDir, { recursive: true, force: true });
});
