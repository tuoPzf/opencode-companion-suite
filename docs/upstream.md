# 上游项目与致谢

本项目是独立实现，没有复制上述项目的源代码。以下按用途列出参考对象。

## 运行平台

- **[OpenCode](https://github.com/anomalyco/opencode)** — 插件 API、会话/消息模型、`session.synthetic` 与权限语义均以其 V2 接口为准。本项目的会话创建、隐藏输入、多气泡展示都依赖它。

## 插件形状与适配

- **[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)**（`dsh`）— Cordis「一切皆插件」架构。内置适配器识别其 `name` / `inject` / `apply(ctx)` 形状，并提供受限门面。
- **[Cordis](https://github.com/shigma/cordis)** — dsh 的插件运行时；本项目只模拟了它的一小部分上下文能力。

## 桥接示例参考

- **[AstrBot](https://github.com/AstrBotDevs/AstrBot)** — `examples/bridges/astrbot_bridge.py` 的形态参考，不包含其代码。
- **[Claude Code](https://github.com/anthropics/claude-code)** — hooks 事件映射参考（`examples/bridges/claude_code_hooks.mjs`）。

## 交互设计参考

- 社区里的主动消息类插件，例如 **[Pancakes-Labs/astrbot_plugin_proactive_chat](https://github.com/Pancakes-Labs/astrbot_plugin_proactive_chat)** 与 **[menglimi/astrbot_plugin_private_companion](https://github.com/menglimi/astrbot_plugin_private_companion)**：分段发送、未回复计数、安静时段等产品思路有参考价值。本项目按 OpenCode 的原生会话模型重新实现，代码与协议均不相同。

## License

本项目 MIT。上述项目各自保留其原始许可证与版权；使用或分发它们的代码时请遵守各自条款。
