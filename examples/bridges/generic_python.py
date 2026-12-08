#!/usr/bin/env python3
"""Minimal bridge: speaks the JSON-lines protocol used by process adapters."""

import json
import sys


def handle(hook, payload):
    if hook == "onTick":
        # Return {"veto": True} to stop this tick.
        return None
    return None


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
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
            except Exception as error:  # report, do not crash the bridge
                print(json.dumps({"id": reply_id, "ok": False, "error": str(error)}), flush=True)
        else:
            print(json.dumps({"id": reply_id, "ok": False, "error": "unknown message"}), flush=True)


if __name__ == "__main__":
    main()
