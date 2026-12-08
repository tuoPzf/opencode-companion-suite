#!/usr/bin/env node
/**
 * Claude Code hook bridge example.
 *
 * Claude Code runs hooks as short-lived commands with JSON on stdin, so a hook
 * process cannot stay alive and answer the suite's protocol. Use this file as a
 * reference for translating Claude hook payloads into the suite hooks, and let
 * a small daemon (or your own wrapper) forward them over the JSON-lines
 * protocol described in README.md.
 */

const handlers = {
  onTick(payload) {
    // e.g. look at Claude's current task and veto when it is mid-edit.
    return null;
  },
  beforeSpeak(payload) {
    // e.g. shorten bubbles to fit the target channel.
    return null;
  },
  afterSpeak(payload) {
    return null;
  },
};

export function translate(event) {
  const name = event?.hook_event_name ?? event?.hook;
  const map = {
    SessionStart: "onTick",
    Stop: "onMemoryStore",
    UserPromptSubmit: "onTick",
  };
  const target = map[name];
  const handler = target ? handlers[target] : null;
  return handler ? { hook: target, value: handler(event) } : null;
}

// Standalone demo: reads one event from stdin and prints the translation.
if (process.argv[1]?.endsWith("claude_code_hooks.mjs")) {
  let raw = "";
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", () => {
    try {
      console.log(JSON.stringify(translate(JSON.parse(raw))));
    } catch {
      console.log(JSON.stringify(null));
    }
  });
}
