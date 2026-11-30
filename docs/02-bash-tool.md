# Step 02：接入 `bash` 工具（超时、截断与错误自修正）

对应源码快照：[steps/02-bash-tool/](../steps/02-bash-tool/) · 里程碑 Tag：`step-02-bash-tool`

## 1. 本步目标与预期效果

在保持 `loop.ts` 与 `openai.ts` 零改动的前提下，仅通过扩展 `tools.ts` 接入真实系统能力 `bash`（支持超时、输出截断、`AbortSignal` 取消，以及非零退出码回传）。

运行：

```sh
bun run main.ts "请用 bash 查看当前目录有哪些文件，并统计它们各自的行数。"
```

预期流程：

1. 模型首次调用 `bash`（例如 `wc -l ./*`），遇到目录导致退出码为 `1`。
2. `bashTool` 将输出和 `Exited with code 1` 作为工具错误（`isError: true`）回传给模型。
3. 模型自动修正命令（例如改用 `find . -maxdepth 1 -type f ... | xargs -0 wc -l`）再次执行成功，并汇总出完整结果。

## 2. 改动清单

本阶段仅修改了 [`tools.ts`](../steps/02-bash-tool/tools.ts)，并补充了开发期类型依赖（`package.json`、`tsconfig.json`、`bun.lock`）：

| 文件 | 改动说明 |
| --- | --- |
| [`tools.ts`](../steps/02-bash-tool/tools.ts) | 新增 `runBash()` 与 `bashTool`，并在 `tools` Map 中注册 `["bash", bashTool]`。 |
| [`package.json`](../package.json) / [`tsconfig.json`](../tsconfig.json) | 仅引入 `@types/node` 与 `@types/bun` 供编辑器类型检查，运行时保持零第三方依赖。 |

## 3. 关键设计取舍

1. **非零退出码也是正常的工具结果**：`runBash()` 在 `code !== 0` 时抛出包含已捕获输出的 `Error`，由 `loop.ts` 的 `executeTool()` 统一转为 `isError: true` 的 `ToolResultMessage`。这让模型能够看到真实报错并自我修正，而不是直接中断对话。
2. **输出截断保护上下文**：将 `stdout + stderr` 限制在末尾 `8000` 字符（`MAX_OUTPUT_CHARS`），防止大文件或长日志撑爆上下文窗口。
3. **超时与取消清理**：同时监听 `timeout` 定时器与外部 `AbortSignal`，触发后向子进程发送 `SIGKILL` 并清理事件监听，避免进程泄漏。

## 4. 验收清单

- [ ] `bun run main.ts "请用 bash 查看当前目录有哪些文件，并统计它们各自的行数。"` 能看到模型执行命令并在报错时自动重试修正。
- [ ] 让模型执行 `sleep 20` 且不传自定义超时（默认 15s）或外层 30s 超时时，进程被正确终止而不挂起。
- [ ] 传入非法参数（如空 `command` 或负数 `timeout`）时，`bashTool.execute()` 在本地校验阶段即拒绝执行并返回错误给模型。
