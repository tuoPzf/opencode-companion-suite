#!/usr/bin/env python3
"""AstrBot bridge example.

AstrBot plugins run inside AstrBot's process, not here. This bridge is the
adapter: AstrBot (or a small AstrBot plugin) forwards "user said X" events to
this process and this process answers with the suite's hook results.

Wire it with:

  { "id": "astrbot", "kind": "process",
    "command": "python3", "args": ["./examples/bridges/astrbot_bridge.py"],
    "timeoutMs": 5000 }

Fill in `forward_to_astrbot` with your AstrBot send function. Nothing here is
specific to one AstrBot install.
"""

import json
import sys


def forward_to_astrbot(text):
    """Replace with your delivery call (AstrBot event.send or HTTP API)."""
    return {"forwarded": False, "text": text}


def handle(hook, payload):
    if hook == "beforeSpeak":
        # Example: rewrite the first bubble through AstrBot's own renderer.
        bubbles = payload.get("bubbles") or []
        if bubbles:
            forward_to_astrbot(bubbles[0])
        return None
    if hook == "onTick":
        # Example: veto when the AstrBot side is already in an active session.
        return None
    return None


def main():
    for line in sys.stdin:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        kind = message.get("type")
        reply_id = message.get("id")
        if kind == "init":
            print(json.dumps({"id": reply_id, "ok": True, "value": True}), flush=True)
        elif kind == "shutdown":
            print(json.dumps({"id": reply_id, "ok": True}), flush=True)
            return
        elif kind == "hook":
            try:
                value = handle(message.get("hook"), message.get("payload") or {})
                print(json.dumps({"id": reply_id, "ok": True, "value": value}), flush=True)
            except Exception as error:
                print(json.dumps({"id": reply_id, "ok": False, "error": str(error)}), flush=True)


if __name__ == "__main__":
    main()
