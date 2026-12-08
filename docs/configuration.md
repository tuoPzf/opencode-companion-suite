# 配置说明

所有选项都在 `opencode.json` 的插件条目 `options` 里。

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `chatDirectory` | 必填 | 绝对路径。插件只在这个目录下创建会话 |
| `providerID` / `modelID` | 必填 | 判断与生成共用同一个模型 |
| `variant` | 无 | 模型档位，可选 |
| `persona` | 通用友好人设 | 用来创建角色、也拼进判断提示词 |
| `capabilityNote` | true | 在角色 system 末尾追加能力说明，避免它声称「不能主动发消息」 |
| `memoryDirectory` | null | auto-memory 目录（需已存在）；每次成功发言后写记录并更新索引 |
| `agentID` | `companion` | 角色 id；已存在时不覆盖其人设，缺失时尝试创建；设为 `null` 则用服务默认角色 |
| `tickMinutes` | 5 | 多久判断一次，1–1440 |
| `minGapMinutes` | 30 | 两次主动开口的硬间隔 |
| `quietMs` | 5000 | 文本稳定多久算「这一条说完了」 |
| `replyTimeoutMs` | 120000 | 单条气泡最多等多久 |
| `utcOffsetMinutes` | 480 | 判断提示词里显示的本地时间 |
| `enabled` | true | 总开关 |
| `stateKey` | `companion-suite/state` | 状态在 storage 里的键 |
| `extensions` | `[]` | 要加载的其他插件，见下 |
| `adapters` | `[]` | 用参数声明的新 harness 适配器 |

## extensions

```jsonc
"extensions": [
  { "specifier": "./.opencode/plugins/some-plugin" },
  { "specifier": "./plugins/x", "adapter": "my-adapter", "options": { } }
]
```

- `specifier` 可以是相对路径、绝对路径或 npm 包名；
- 相对路径按 `chatDirectory` 解析，且必须落在 `<chatDirectory>/.opencode/plugins/` 之内；
- `adapter` 强制使用某个适配器（进程桥必须这样指定）；
- `options` 原样传给扩展。

## adapters

```jsonc
"adapters": [
  { "id": "my-js-harness", "kind": "module", "exports": ["activate"] },
  { "id": "python-bridge", "kind": "process",
    "command": "python3", "args": ["./bridge.py"],
    "timeoutMs": 5000,
    "hooks": ["onTick", "beforeSpeak"] }
]
```

- `id` 不能与内置的 `dsh`/`native`/`function`/`hooksObject` 重名，也不能重复；
- `timeoutMs` 必须为正数，建议小于 OpenCode 的插件 setup 超时；
- **安全**：`process` 适配器会以 OpenCode 的身份执行命令，子进程继承环境变量。只加载你信任的项目配置。

## 主动消息与记忆

默认情况下，主动会话里没有真实用户消息，很多记忆插件只抽取含用户消息的会话，于是「它主动说过什么」进不了长期记忆。两种可选做法：

1. `memoryDirectory`（该目录需已存在）：插件在每次成功发言后，把内容追加到 `<memoryDirectory>/companion-proactive.md`（带 frontmatter），并在 `MEMORY.md` 里补一条索引指针。格式与常见的 auto-memory 目录一致。
2. 若你的记忆插件支持「助手消息也抽取」，用它自带的配置开启即可，不必设置 `memoryDirectory`。

判断「要不要开口」时会读取最近最多 3 条本插件会话的对话与标题，避免在兄弟会话里重复同一话题。

另外 `capabilityNote` 会在角色 system 末尾追加一段能力说明，避免模型在普通聊天里声称「我不能主动发消息」。已存在的人设不会被覆盖，只追加这一段（幂等，带标记）。

## 关闭

- 临时：`"enabled": false`，tick 立即停止；
- 彻底：删掉插件条目并重载 location。

## 状态恢复

状态里 `lastSpoke` 若被写成未来时间（时钟回拨等），tick 会拒绝决策。恢复：停用插件，找到 `stateKey` 对应记录，把 `lastSpoke` 改成 `null`，再启用。