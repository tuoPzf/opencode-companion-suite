import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { createHost, LoaderError, adaptExport } from "../src/loader.js";
import { defineExtension } from "../src/contract.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => path.join(here, "..", "fixtures", name);

test("loads a native extension and runs its hook", async () => {
  const logs = [];
  const host = createHost({ log: (entry) => logs.push(entry.message) });
  const handle = await host.load(fixture("native-ext.mjs"));
  assert.equal(handle.disabled, false);
  const results = await host.call("onTick", { n: 7 });
  assert.deepEqual(results, [{ id: "fixture-native", ok: true, value: { annotate: "native", seen: 7 } }]);
  await host.unloadAll();
  assert.equal(globalThis.__nativeCleaned, 1);
  assert.ok(logs.some((line) => line.includes("fixture-native@1.2.3")));
});

test("adapts an opencode-shaped plugin", async () => {
  const host = createHost();
  await host.load(fixture("opencode-ext.mjs"), { id: "opencode-shape" });
  const results = await host.call("beforeSpeak", {});
  assert.equal(results[0].value, "opencode-shaped");
  await host.unloadAll();
});

test("adapts a bare setup function", async () => {
  const host = createHost();
  await host.load(fixture("function-ext.mjs"), { id: "fn" });
  const results = await host.call("afterSpeak", { bubbles: 3 });
  assert.equal(results[0].value.bubbles, 3);
  await host.unloadAll();
});

test("adapts a hooks object and a manifest", async () => {
  const host = createHost();
  await host.load(fixture("hooks-ext.mjs"), { id: "hooks" });
  await host.load(fixture("manifest-ext.mjs"), { id: "manifest" });
  assert.equal((await host.call("onTick", {}))[0].value.from, "hooks-object");
  assert.deepEqual((await host.call("onMemoryRecall", {}))[0].value, ["mem-a"]);
  await host.unloadAll();
});

test("one failing hook does not stop the others", async () => {
  const host = createHost();
  await host.load(fixture("native-ext.mjs"));
  await host.load(fixture("broken-ext.mjs"), { id: "broken-ok" }).catch(() => {});
  const results = await host.call("onTick", { n: 1 });
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, true);
  await host.unloadAll();
});

test("a slow hook times out without hanging", async () => {
  const host = createHost({ hookTimeoutMs: 50 });
  await host.load(fixture("slow-ext.mjs"), { id: "slow" });
  const results = await host.call("onTick", {});
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /timed out/);
  await host.unloadAll();
});

test("setup failure is reported, not swallowed", async () => {
  const host = createHost();
  await assert.rejects(host.load(fixture("broken-ext.mjs"), { id: "broken" }), LoaderError);
});

test("loading the same id twice is rejected", async () => {
  const host = createHost();
  await host.load(fixture("native-ext.mjs"));
  await assert.rejects(host.load(fixture("native-ext.mjs")), /already loaded/);
  await host.unloadAll();
});

test("disabled extensions do not run setup", async () => {
  const host = createHost();
  const handle = await host.load(fixture("native-ext.mjs"), { options: { enabled: false } });
  assert.equal(handle.disabled, true);
  assert.equal(host.list().length, 0);
});

test("unknown shapes are rejected with a readable reason", () => {
  assert.throws(() => adaptExport(42, { id: "x" }), /unrecognised plugin shape/);
});

test("contract requires an id and setup", () => {
  assert.throws(() => defineExtension({ setup() {} }), /id/);
  assert.throws(() => defineExtension({ id: "x" }), /setup/);
});
