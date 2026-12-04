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
- [Step 04：配置管理、`beforeToolCall` 确认钩子与文件工具](docs/04-safety-hooks.md)（源码快照：[steps/04-safety-hooks](steps/04-safety-hooks)）
- [Step 05：`Agent` 会话外壳与流式输出](docs/05-agent-and-streaming.md)
- [Step 06：上下文治理（`transformContext` + `convertToLlm`）](docs/06-context-pipeline.md)
- [Step 07：双层循环与运行中交互（`steer` / `followUp`）](docs/07-steer-and-followup.md)
- [Step 08：工具后置钩子 `afterToolCall` 与并发执行](docs/08-tool-after-and-parallel.md)
- [Step 09：会话持久化（JSONL）与断点恢复](docs/09-session-persistence.md)
- [Step 10：`StreamFn` 多模型适配与扩展机制](docs/10-multi-provider-and-ext.md)
- [Step 11：统一插件系统（`ExtensionAPI`）](docs/11-extension-system.md)
