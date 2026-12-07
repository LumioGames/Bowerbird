# ADR-107：外部长任务支持 `checkpoint` 持久化与服务重启自动续传

- 状态：生效（提议，待评审）
- 日期：2026-12-06

## 背景

[ADR-052](ADR-052-pipeline-cache-and-jobs-details.md) 规定创建任务在服务重启时记为失败。但 Tripo3D 建模（含重拓扑与 2K PBR 烘焙）以及后续的视频生成单次耗时常在 1–5 分钟且按次计费。如果远端任务已提交并正在渲染时本机服务重启或升级（[ADR-102](ADR-102-server-update-restart-notice.md)），直接把任务标为失败并让用户手动重试会导致重复提交远端任务、重复扣费并丢失已完成结果。

## 决策

- **`jobs` 表增加 `checkpoint_json TEXT` 列**，在 `JobContext` 中提供：
  - `readonly checkpoint: Record<string, unknown> | null`（首次运行为 `null`，续传时为上次保存的对象）；
  - `saveCheckpoint(state: Record<string, unknown>): Promise<void>`（原子写入 SQLite，插件在拿到远端 `taskId` 后立即调用）。
- **服务启动恢复策略**：
  - 对启动时处于 `running` 且 `checkpoint_json` 非空的创建任务，内核不标为失败，而是将其重置为 `queued` 并重新调度执行，把持久化的 `checkpoint` 交还插件；
  - 插件检测到 `job.checkpoint.remoteTaskId` 存在时，直接轮询该远端任务状态并下载成品，**绝不重新提交新建任务**；
  - 没有保存 `checkpoint` 的中断任务仍遵循 ADR-052 记为 `failed (retryable: true)`。
- **单次重试与取消清理**：任务正常完成（`done` / `waiting-pick`）或被用户明确取消（`cancelled`）后清空 `checkpoint_json`。

## 替代方案与否决理由

- **由插件自己在 `dataDir` 维护断点文件**：内核重启时仍会按 ADR-052 将任务标为失败，无法自动恢复队列与 SSE 进度通知。

## 兼容影响

- 部分细化 [ADR-052](ADR-052-pipeline-cache-and-jobs-details.md) 中「重启时进行中的创建任务一律记为失败」一条：带 `checkpoint` 的任务自动续传，其余不变。
- `packages/core/src/pipeline/pipeline.ts`、`packages/plugin-sdk/src/server.ts`、`plugins/gen-model`、`knowledge/features/pipeline-and-cache.md`、`knowledge/features/generation-pipelines.md`。
