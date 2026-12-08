# 配置说明

所有选项都在 `opencode.json` 的插件条目 `options` 里。

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `chatDirectory` | 必填 | 绝对路径。插件只在这个目录下创建会话 |
| `providerID` / `modelID` | 必填 | 判断与生成共用同一个模型 |
| `variant` | 无 | 模型档位，可选 |
| `persona` | 通用友好人设 | 用来创建角色、也拼进判断提示词 |
| `agentID` | `companion` | 角色 id；已存在时不覆盖其人设，缺失时尝试创建；设为 `null` 则用服务默认角色 |
| `tickMinutes` | 5 | 多久判断一次，1–1440 |
| `minGapMinutes` | 4 | 两次主动开口的硬间隔 |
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

## 关闭

- 临时：`"enabled": false`，tick 立即停止；
- 彻底：删掉插件条目并重载 location。

## 状态恢复

状态里 `lastSpoke` 若被写成未来时间（时钟回拨等），tick 会拒绝决策。恢复：停用插件，找到 `stateKey` 对应记录，把 `lastSpoke` 改成 `null`，再启用。
