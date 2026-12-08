# Bridge examples

These files are **examples only**. They are not part of the plugin package and
are not installed by it. Copy one, adapt the delivery side to your harness, and
reference it from `options.adapters` as a `process` adapter.

Protocol (one JSON object per line):

```
plugin -> bridge : {"type":"init","id":1,"options":{...}}
bridge -> plugin : {"id":1,"ok":true,"value":true}

plugin -> bridge : {"type":"hook","id":2,"hook":"onTick","payload":{...}}
bridge -> plugin : {"id":2,"ok":true,"value":{...}}

plugin -> bridge : {"type":"shutdown","id":3}
bridge -> plugin : {"id":3,"ok":true}
```

Hooks that may return a value: `onTick` (`{veto:true}` to stop), `beforeSpeak`
(`{bubbles:[...]}` to replace the texts), `afterSpeak`, `onMemoryRecall`,
`onMemoryStore`. Anything else is ignored.

Files:

- `generic_python.py` - minimal correct implementation; start here.
- `astrbot_bridge.py` - shows where to call AstrBot's send/receive APIs.
- `claude_code_hooks.mjs` - maps Claude Code hook events onto the suite hooks. **Not a process bridge**: Claude hooks are short-lived, so a daemon must forward events using the protocol above.
