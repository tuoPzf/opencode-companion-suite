# 安装与卸载

## 目录结构

```text
<PROJECT>/
├── opencode.json
└── .opencode/
    └── plugins/
        └── companion-suite/
            ├── index.js        # 必须是包根入口
            ├── package.json
            └── src/
```

## 方式一：从 tarball 安装

```sh
npm pack            # 在源码目录生成 opencode-companion-suite-<version>.tgz
mkdir -p <PROJECT>/.opencode/plugins
tar -xzf opencode-companion-suite-<version>.tgz -C <PROJECT>/.opencode/plugins
mv <PROJECT>/.opencode/plugins/package <PROJECT>/.opencode/plugins/companion-suite
```

也可以 `npm install <tarball>` 到任意目录，再把 `package` 指向那个目录。

## 方式二：直接复制源码

```sh
cp -r src index.js package.json <PROJECT>/.opencode/plugins/companion-suite/
```

## 配置

编辑 `<PROJECT>/opencode.json`（先备份）：

```jsonc
{
  "plugins": [
    {
      "package": "./.opencode/plugins/companion-suite",
      "options": {
        "chatDirectory": "<PROJECT 绝对路径>",
        "providerID": "<provider>",
        "modelID": "<model>"
      }
    }
  ]
}
```

- 相对路径按该配置文件所在目录解析；
- 2.1.4 的项目级加载器读取包根 `index.js`，不读 `main`/`exports`；
- 如果同一目录也装了记忆插件，把它作为另一个独立条目并列，不要塞进 `extensions`（原因见 adapter-protocol.md）。

## 让配置生效

改完配置后，无需重启整个服务：让该 location 重新加载即可。

```sh
opencode api post /api/location/reload --data '{"directory":"<PROJECT>"}'   # 返回 204
opencode api get '/api/plugin?location%5Bdirectory%5D=<URL 编码的项目路径>'
```

插件正常时会在返回的数组里出现 `opencode-companion-suite`，`state.status` 为 `active`。若显示 `failed`，`state.error` 会带堆栈，按提示修配置即可。

> 若改了源码但重载后行为没变，先 `DELETE /api/debug/location?directory=<PROJECT>` 再 reload，避免模块缓存。

## 卸载

1. 从 `opencode.json` 删掉该插件条目；
2. 删除 `.opencode/plugins/companion-suite`；
3. 重载 location。

插件不会删除历史会话；它创建的会话保持为普通聊天。状态存在 OpenCode 自己的 storage 里，键名由 `stateKey` 决定，需要清空时把该键删掉即可。
