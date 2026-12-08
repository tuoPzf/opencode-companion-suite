# 适配器与桥接脚本

插件加载器接受两类适配：**模块适配**（同进程 JS）和**进程桥**（任意语言，JSON Lines）。

## 模块适配

```jsonc
{ "id": "my-harness", "kind": "module", "exports": ["activate"] }
```

`exports` 是探测顺序：在模块命名空间里依次找这些导出，支持三种形态：

1. 函数：直接当 `setup(api)`；
2. 对象带 `setup`；
3. 对象带 `apply`（Cordis 风格）。

```js
// my-harness/index.js
export function activate(api) {
  api.on("onTick", ({ recent }) => {
    if (recent.at(-1)?.[0] === "assistant") return { veto: true };
  });
  return () => {}; // 可选清理
}
```

不写 `exports` 时默认找 `setup`。内置适配器（dsh 等）会先参与自动识别，所以自定义形状建议同时用 `adapter` 强制指定。

## 进程桥

适合 Python、Go 等非 JS harness。

```jsonc
{ "id": "astrbot", "kind": "process",
  "command": "python3", "args": ["./astrbot_bridge.py"],
  "timeoutMs": 5000 }
```

调用方必须用 `adapter` 指定它：

```jsonc
{ "specifier": "./plugins/astrbot", "adapter": "astrbot" }
```

### 协议

每行一个 JSON 对象，UTF-8，不带其它输出。

```
插件 → 桥: {"type":"init","id":1,"options":{...}}
桥 → 插件: {"id":1,"ok":true,"value":true}

插件 → 桥: {"type":"hook","id":2,"hook":"onTick","payload":{...}}
桥 → 插件: {"id":2,"ok":true,"value":{...}}

插件 → 桥: {"type":"shutdown","id":3}
桥 → 插件: {"id":3,"ok":true}
```

规则：

- **`id` 必须原样带回**。插件按 id 配对，回错 id 会被当作未知回包丢弃。
- `init` 必须回 `{"ok":true,"value":true}`，否则加载失败、子进程被杀。
- 超过 `timeoutMs` 未回：子进程被 SIGKILL，本次及后续调用立即失败，不会把迟到的回包错配给下一次调用。
- 子进程崩溃、stdin 断开、命令不存在：只让该扩展失败，不影响插件本身。
- 并发调用是串行写入、按 id 配对，但桥内部仍应尽快回包。
- 插件退出时会发 `shutdown`，1 秒后仍未退出则 SIGTERM → SIGKILL。

### 钩子

| 钩子 | 返回值 | 用途 |
| --- | --- | --- |
| `onTick` | `{veto:true}` 可阻止本次开口 | 外部状态判断 |
| `onMemoryRecall` | 字符串或字符串数组 | 追加到判断提示词 |
| `beforeSpeak` | `{bubbles:[...]}` 可替换气泡文本 | 发送前改写 |
| `afterSpeak` | 无 | 记录实际发送内容 |
| `onMemoryStore` | 无 | 回合结束后写回记忆 |

## 最小 Python 桥

```python
#!/usr/bin/env python3
import json, sys

def handle(hook, payload):
    if hook == "onTick":
        return None          # 返回 {"veto": True} 可阻止
    return None

for line in sys.stdin:
    msg = json.loads(line)
    rid, kind = msg.get("id"), msg.get("type")
    if kind == "init":
        print(json.dumps({"id": rid, "ok": True, "value": True}), flush=True)
    elif kind == "shutdown":
        print(json.dumps({"id": rid, "ok": True}), flush=True); break
    elif kind == "hook":
        try:
            val = handle(msg.get("hook"), msg.get("payload") or {})
            print(json.dumps({"id": rid, "ok": True, "value": val}), flush=True)
        except Exception as e:
            print(json.dumps({"id": rid, "ok": False, "error": str(e)}), flush=True)
```

要点：

- 每行都要回，且**带回同一个 id**；
- `print(..., flush=True)`，否则管道缓冲会超时；
- 不要把调试日志写到 stdout，需要日志写 stderr；
- 异常要转成 `{"ok":false,"error":...}`，不要让进程退出。

## 常见 harness 怎么接

- **DeepSeek Harness**：内置适配器，直接 `extensions` 引用目录即可；如果插件依赖 Cordis 注入或 dsh 工具树，写模块适配器或在桥里补齐能力。
- **AstrBot**：写一个 Python 桥，把 AstrBot 的发送/接收接到 `beforeSpeak`/`onTick`，用 `adapter` 强制指定。见 `examples/bridges/astrbot_bridge.py`。
- **Claude Code**：hooks 是短命进程，不能直接当桥；需要一个常驻转发器把事件送进上述协议。见 `examples/bridges/claude_code_hooks.mjs`。

## 排错

1. `/api/plugin` 里状态 `failed`：看 `state.error`，多半是 setup 抛错或选项不合法；
2. 桥超时：确认 stdout 只有协议行、已 flush、id 正确；
3. 扩展没加载：检查路径是否越出 `.opencode/plugins/`、id 是否重复、是否被内置适配器抢先识别；
4. 想看 tick 结果：状态键里的 `lastReason` / `lastDecision`。
