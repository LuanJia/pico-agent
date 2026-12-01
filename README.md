# pico-agent

从零构建一个可扩展、易阅读的最小 AI Agent，并按步骤演进为一个可自我迭代的交互式 Coding Agent。

## 快速运行

```sh
cp .env.example .env
# 在 .env 中填入 OPENAI_API_KEY、OPENAI_MODEL、OPENAI_BASE_URL
bun run main.ts
```

## 教程目录（Runbook）

- [总览与架构路线](docs/index.md)
- [Step 01：最小 Agent 循环与 `add` 工具](docs/01-mvp-add-tool.md)（源码快照：[steps/01-mvp-add](steps/01-mvp-add)）
- [Step 02：接入 `bash` 工具](docs/02-bash-tool.md)（源码快照：[steps/02-bash-tool](steps/02-bash-tool)）
- [Step 03：实现极简多轮 TUI](docs/03-minimal-tui.md)（源码快照：[steps/03-minimal-tui](steps/03-minimal-tui)）
