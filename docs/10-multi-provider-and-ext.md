# Step 10：`StreamFn` 多模型适配与项目指令 / 扩展机制

对应源码快照：`steps/10-multi-provider-and-ext/`（完成验收后归档） · 里程碑 Tag：`step-10-multi-provider-and-ext`

## 1. 本步目标与预期效果

最后一步用来检验整套架构是否真正做到了「可扩展、不改循环」：

1. **多供应商切换**：在不修改 `loop.ts` 与 `agent.ts` 的前提下，接入第二家真实模型协议（Anthropic Messages API）以及离线 `faux` 假模型提供者，统一收口到 `StreamFn` 注入。
2. **项目级上下文与动态提示词**：从工作区自动加载 `AGENTS.md` 等项目指令文件，并汇总当前启用工具的描述片段，由 `prompt.ts` 动态生成结构化 `systemPrompt`。

## 2. 配置项变更（`config.ts` / `pico.config.json`）

在 `PicoConfig` 中扩展 `model` 并新增 `extensions` 配置段：

| 配置路径 | 默认值 | 说明 | 对应环境变量 |
| --- | --- | --- | --- |
| `model.provider` | `"openai"` | 模型适配器类型（`"openai" \| "anthropic" \| "faux"`） | `PICO_PROVIDER` |
| `model.anthropicVersion` | `"2023-06-01"` | Anthropic API 版本头 | `PICO_ANTHROPIC_VERSION` |
| `extensions.contextFiles` | `["AGENTS.md"]` | 启动时自动加载的项目指令文件名列表 | `PICO_CONTEXT_FILES`（逗号分隔） |
| `extensions.enableDynamicTools` | `true` | 是否允许从本地扩展目录动态加载自定义工具 | `PICO_ENABLE_DYNAMIC_TOOLS` |

*(Anthropic 鉴权继续只从环境变量 `ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL`、`ANTHROPIC_BASE_URL` 读取，不写入配置文件。)*

## 3. 核心设计与文件改动

### 3.1 `stream-fn.ts` 与 `providers/`：统一 `StreamFn` 契约

参考 `packages/agent/src/stream-fn.ts` 与 `packages/agent/src/types.ts#L33`：

1. 定义统一的模型调用函数类型 `StreamFn`：
   ```ts
   export type StreamFn = (
   	context: ModelContext,
   	signal?: AbortSignal,
   ) => AsyncIterable<ModelStreamEvent>;
   ```
   并提供 `setDefaultStreamFn(fn)` / `getDefaultStreamFn()`，让 `loop.ts` 与 `agent.ts` 彻底脱离具体的 `Model` 对象构造细节。
2. 拆分 `providers/` 目录：
   - `providers/openai.ts`：迁移原有的 `openAIModel`，导出满足 `StreamFn` 的工厂函数。
   - `providers/anthropic.ts`：实现 Anthropic `/v1/messages` SSE 适配器，将内部的 `systemPrompt`、`user`、`assistant(calls)`、`tool` 转换为 Anthropic 的 `system`、`content: [{ type: "tool_use" }]` 与 `user: [{ type: "tool_result" }]`，并把 `content_block_delta`（`text_delta` / `input_json_delta`）还原为统一的 `ModelStreamEvent`。
   - `providers/faux.ts`：将此前测试里零散的假模型抽取为可脚本化的离线 `faux` 提供者，供自动化测试复用。
3. 根据 `config.model.provider` 在 `main.ts` / `tui.ts` 启动时选择对应的 `StreamFn`（切换供应商零改动 `loop.ts` 与 `agent.ts`）。

### 3.2 新增 `prompt.ts`：结构化 `buildSystemPrompt`

参考 `packages/coding-agent/src/core/system-prompt.ts`：

- 自动探测工作区中存在的 `config.extensions.contextFiles`（如 `AGENTS.md`），用 `<project_instructions path="...">...</project_instructions>` 包裹注入。
- 遍历已注册工具的 `spec` 生成工具概览段落，并附带当前工作目录（`cwd`）与行为准则（先读后改、优先使用专用文件工具等）。

### 3.3 轻量扩展加载（可选工具目录）

当 `config.extensions.enableDynamicTools` 为 `true` 时，支持从 `.pico/tools/*.ts` 动态导入符合 `Tool` 接口的自定义工具并注册到 `tools` Map 中（导入失败时打印清晰警告而不崩溃启动）。

## 4. 验收清单

- [ ] `bun run typecheck` 通过（0 错误）。
- [ ] **离线跨协议一致性测试**：使用同一套 `Agent` + `loop.ts` 代码，分别注入 `faux`、OpenAI 适配器（Mock `fetch`）和 Anthropic 适配器（Mock `fetch`），验证多轮工具调用产出的内部 `AgentMessage[]` 结构完全一致。
- [ ] **项目指令加载测试**：在测试目录放置包含特定约束的 `AGENTS.md`，启动 `tui.ts` 后确认模型遵守其中约定。
- [ ] **架构自检**：回顾从 Step 01 到 Step 10 的演进，`loop.ts` 中不应出现任何 `"openai"` / `"anthropic"` 厂商字段，也不应出现终端 `console.log` 或 `readline` 调用。

## 5. 里程碑归档提示

验收通过后，同步源码到 `steps/10-multi-provider-and-ext/`，更新 `docs/index.md` 状态并打 Tag：

```sh
git tag -a step-10-multi-provider-and-ext -m "Step 10: StreamFn multi-provider and project extensions"
```
