# 架构

```text
OpenCode 服务
└── 项目级插件 companion-suite
    ├── tick 循环（setInterval + 首次 60s）
    │   ├── judge：读最近对话 → ctx.generate.text → 严格 JSON
    │   └── turn：建会话 → 收紧权限 → 隐藏输入 → 等稳定 → 下一条
    ├── 状态：ctx.storage（上次开口、未回复数、最近理由）
    ├── 加载器 PluginHost
    │   ├── 内置适配器：native / opencode / function / hooks / manifest / dsh
    │   └── 声明式适配器：module / process(JSONL)
    └── 扩展钩子：onTick / onMemoryRecall / beforeSpeak / afterSpeak / onMemoryStore
```

## 关键设计

### 为什么不用外部定时器

OpenCode 的插件运行在服务进程里，`setup` 里起 `setInterval` 即可；卸载时返回的 cleanup 负责 `clearInterval` 并卸载扩展。这样不需要 systemd/cron，也不会出现「服务停了定时器还在跑」。

### 判「说完了」

不依赖会话对象的 `time` 字段（2.1.4 上不存在），而是：

1. 记录本轮开始前的助手消息；
2. 轮询消息，只取 `content[].type === "text"` 的部分（排除 reasoning）；
3. 出现新助手消息且文本连续 `quietMs` 未变化，判定完成；
4. 期间若出现新的用户消息，立即停止后续气泡。

### 工具权限

默认拒绝一切工具，但显式放行 `websearch` 和 `webfetch`，让角色能自己查资料而不是编造；shell、edit、write、subagent 等仍然拒绝。规则按「最后匹配生效」工作：实测 deny 之后追加的 allow 能成功调用 websearch。注意 `webfetch` 是对外网络请求，不是本地只读操作。创建会话时带规则只是第一层，创建后再用 `session.update` 写入同样的规则，失败则中止本轮。已知 2.1.4 的创建回显可能为空，因此不以回显作为成功判据。

### 状态机

```text
idle ──tick──> cooldown（距上次 < minGap）──> 等下一次
             └> judge ──declined──> idle
                       └──speak──> claim（先写 lastSpoke）──> turn
                                                     ├─ 成功：未回复数 +1
                                                     ├─ 用户插话：清零
                                                     └─ 异常：保留冷却，不重试
```

先占位再发言，崩溃也不会连发。

### 跨会话上下文

判断是否开口时读取最近最多 3 条本插件会话的最近消息与标题（按时间排序），降低在兄弟会话里重复同一话题的概率；聊天窗口本身仍受会话隔离限制。主动开口的提示词里带当前时间，普通聊天没有可靠的时间注入（2.1.4 的 session instruction API 在本环境不可用）。

### 记忆与能力告知

- 主动会话通常没有真实用户消息，部分记忆插件只抽取含用户消息的会话。`memoryDirectory` 打开后，插件在每次成功发言后把内容写进 `<dir>/companion-proactive.md`（frontmatter + Markdown），并在 `MEMORY.md` 补一条索引，格式与常见 auto-memory 目录一致。
- `capabilityNote` 会在角色 system 末尾追加一条带标记的说明，让模型知道自己可能被插件触发开口；已存在的人设只追加、不覆盖，重复启动不会重复追加。

### 加载器边界

- 扩展拿到的是受限 api，不是 OpenCode `ctx`；
- 每个扩展的 setup 与 hook 都有超时；
- 一个扩展失败不影响其他扩展和主流程；
- 路径必须落在 `<chatDirectory>/.opencode/plugins/` 内，`data:`/`http(s):` 一律拒绝；
- 进程桥按 id 配对、写串行、超时杀进程。

## 目录

```text
index.js                 包根入口（OpenCode 读取）
src/index.js             主流程
src/loader.js            加载器、内置适配器、dsh 门面
src/adapters/spec.js     声明式 module/process 适配器
src/config.js            选项校验
src/state.js             状态读写与校验
tests/                   单元测试
fixtures/                测试夹具
examples/bridges/        桥接示例（不随 npm 包发布）
```
