# opencode-companion-suite

给 OpenCode 用的**项目级**插件：让一个聊天角色自己判断什么时候来找你说话，同时提供一个可扩展的插件加载接口，用来接入记忆插件、DeepSeek Harness 插件、AstrBot 之类的其他 harness。

- 不需要守护进程、不需要 cron/systemd，插件跑在 OpenCode 自己的服务进程里；
- 只影响启用了它的那个项目，全局配置不动；
- 除了聊天目录和模型，其余全部有默认值。

> 状态：加载器与适配层有 46 项单元测试；项目级加载已在本机 OpenCode 2.1.4 上实测（插件出现在 `/api/plugin` 且 active，受控 tick 能建出真实会话、多条气泡、隐藏输入）；权限部分另外实测过：deny-all 下工具不可见，追加 `websearch` allow 后工具能被调用并返回结果。尚未实测的部分见「已知限制」。

## 它做什么

每隔 `tickMinutes`（默认 5 分钟）：

1. 读取本插件创建的最新会话里的最近对话，以及你多久没说话；
2. 让模型输出一条严格 JSON 决定：`{"speak": bool, "bubbles": 2-4, "title": "...", "reason": "..."}`；
3. 只有 `speak: true` 才动手：在聊天目录里建普通会话、收紧工具权限、连发几条隐藏输入，于是原生界面里出现多条助手消息；
4. 中途你回话就停止后续气泡；失败只记录，不自动重试。

只认带 `metadata["opencode-proactive-companion"].purpose = "proactive-companion"` 标记、且由本插件创建的会话。

## 快速开始

```text
<PROJECT>/.opencode/plugins/companion-suite/   # 本包（含根 index.js）
<PROJECT>/opencode.json
```

```jsonc
{
  "plugins": [
    {
      "package": "./.opencode/plugins/companion-suite",
      "options": {
        "chatDirectory": "<项目绝对路径>",
        "providerID": "your-provider",
        "modelID": "your-model"
      }
    }
  ]
}
```

注意：OpenCode 的项目级加载器读**包根目录的 `index.js`**，不读 `package.json` 的 `main`/`exports`，这个文件不能删。

安装、卸载、目录结构见 [docs/installation.md](docs/installation.md)，全部选项见 [docs/configuration.md](docs/configuration.md)。

## 接入其他插件 / 新 harness

`extensions` 用来加载别的插件，`adapters` 用参数描述一个新的 harness 形状，不需要改代码。写桥接脚本的完整协议、请求/响应格式、超时与并发规则见 [docs/adapter-protocol.md](docs/adapter-protocol.md)。

内置形状：本项目 `defineExtension`、OpenCode `{id,setup}`/`{setup}`/`{server:{setup}}`、纯函数、`{hooks}`、`{manifest,activate}`、DeepSeek Harness `name`/`inject` + `apply()`。

示例桥接脚本在 [examples/bridges](examples/bridges)，**不包含在 npm 包里**，只作为参考。

## 已知限制

- 扩展拿到的是受限 api（logger/on/provide/use/effect），不是 OpenCode 的 `ctx`；依赖 OpenCode `ctx` 的插件不能直接塞进 `extensions`。
- dsh 插件只能用到门面提供的那部分能力；依赖 Cordis 注入或 dsh 完整服务树的插件需要另写适配器。
- 记忆插件必须作为独立条目与该插件并列加载（插件 API 不能加载另一个插件）。
- 角色自动创建依赖 `ctx.agent.get/transform`；真实 2.1.4 上的返回形状与「缺失时能否创建」尚未实测，失败时只会记一条 warn，不会覆盖现有人设。
- 角色可以用 `websearch` / `webfetch` 查资料；其余工具（命令、改文件、子代理）默认拒绝。
- 判断是否开口时会参考最近最多 3 条本插件会话，降低重复话题的概率；但同一聊天窗口仍只看到自己的历史。
- 工具调用会打断「文本静默」判定：如果模型「先说话、再查资料、再补一句」，且查资料超过 `quietMs`（默认 5 秒），这一轮可能提前结束，后半句丢失；只有工具调用没有文本的回合会被记成空回合。暂未修，需要实测 part 序列后再改判定。
- 主动会话通常没有真实用户消息，部分记忆插件不会抽取；可用 `memoryDirectory` 让插件自己写一条记录（见 docs/configuration.md）。
- 未实测：location 卸载后 interval 是否停止、真实模型下 `ctx.generate.text` 的返回结构、角色缺失时的自动创建、与记忆插件同时加载的相互影响。

## 上游与致谢

详见 [docs/upstream.md](docs/upstream.md)。主要参考：

- [OpenCode](https://github.com/anomalyco/opencode) — 插件 API、会话与消息模型；
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — Cordis 插件形状（`name`/inject`/`apply`）；
- [AstrBot](https://github.com/AstrBotDevs/AstrBot) — 桥接示例的形态参考；
- [Claude Code](https://github.com/anthropics/claude-code) — hooks 事件映射参考；
- 主动消息的节奏设计参考了社区里的 proactive-chat 类插件（例如 Pancakes-Labs/astrbot_plugin_proactive_chat），本文档与代码均未复制其实现。

## 测试

```sh
node --test tests/*.test.mjs
```

## License

MIT，见 [LICENSE](LICENSE)。
