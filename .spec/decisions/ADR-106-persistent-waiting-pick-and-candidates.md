# ADR-106：持久化 `waiting-pick` 任务态、通用候选文件流与 `replaceAsset` 定稿通道

- 状态：生效（提议，待评审）
- 日期：2026-12-06

## 背景

[ADR-016](ADR-016-creation-as-extension-point.md) 与 [ADR-042](ADR-042-creator-job-follow-up.md) 确立了「未挑中的候选留在插件 `tmpDir`、不进资产库，由使用者挑选后再登记」，但一期任务表 `jobs` 没有持久化候选清单与等待挑选状态：

1. 一旦插件 `run()` 返回，任务即记为 `done`，刷新网页或重启服务后无法再流式预览或挑选本次生成的 4 张候选图或 2 个 3D 候选模型；
2. 每个生成插件若各自实现候选下载路由与定稿替换逻辑，会重复造轮子并带来路径穿越风险；
3. 画布里迭代已有资产（如从 `chest.fbx` v1 迭代出 v2）需要「定稿替换目标资产内容并保留 GUID 与新血缘」，而 `JobContext` 只有新建登记的 `register()`；
4. Agent 通过 `bb_create` 发起生成时，需要按场景选择直接入库待审（`auto`）或投递到画布候选组等待美术挑选（`pick`）。

## 决策

- **新增任务状态 `waiting-pick`**：`JobStatus` 扩展为 `'queued' | 'running' | 'waiting-pick' | 'done' | 'failed' | 'cancelled'`。`jobs` 表幂等增加 `candidates_json`、`delivery`（`'pick' | 'auto'`）、`replace_asset_id` 列。
- **扩展 `JobContext`**：
  - `stageCandidates(items: CandidateFile[])`：校验每个 `tempPath` 均位于该插件 `tmpDir` 内，写入 `candidates_json` 并将任务转为 `waiting-pick`（发送 `job.updated` SSE）；服务重启后只要临时文件仍在磁盘，`waiting-pick` 完整保留；
  - `replaceAsset(assetId, output)`：走内核既有 `replaceContent` 通道原子更新目标资产内容，保留 GUID、写入新版本记录并更新血缘与出处；
  - 扩展 `FileInput` 预留 `{ kind: 'bundleDir', dir, name }`，供未来 PBR 套组与粒子特效包式资产原子入库。
- **内核统一提供候选读取与定稿端点**：
  - `GET /api/v1/libraries/{lib}/jobs/{jobId}/candidates`：返回候选清单与实测元信息（如宽高、Alpha 分布、接缝比、面数）；
  - `GET /api/v1/libraries/{lib}/jobs/{jobId}/candidates/{cid}`：在校验真实路径归属 `tmpDir` 后流式返回二进制内容（防符号链接与路径穿越）；
  - `POST /api/v1/libraries/{lib}/jobs/{jobId}/pick`：接收 `{ cids, folder?, name?, replaceAssetId?, discardOthers? }`，将选中候选登记为新资产或替换目标资产，把已登记 ID 追加到 `job.outputs`，若 `discardOthers` 为真则清理其余临时文件并把任务置为 `done`；
  - `DELETE /api/v1/libraries/{lib}/jobs/{jobId}/candidates`：清理全部候选临时文件并结束任务。
- **双闸门交付（`delivery: 'pick' | 'auto'`）与 `bb_create` 增强**：
  - Web 画布发起默认 `delivery: 'pick'`；Agent（`bb_create`）默认 `delivery: 'auto'` 直接入库到 `stage: production, review: pending`，也可显式传 `--delivery pick` 把返工候选送进画布待人选定；
  - `bb_create` 同时增加 `--wait`（免服务模式保活等待完成）、`--dry-run`（校验参数返回脱敏请求预览不扣费）与 `--replace`（直接替换目标资产）。

## 替代方案与否决理由

- **让每个插件通过 `register.route` 自建候选预览与挑选接口**：安全校验分散、外壳无法为未知第三方创建插件提供统一画布候选预览和 Quick Look。
- **把所有候选直接入库为草稿资产**：违背 ADR-016 §5，导致资产库和 Git 充斥废弃过程稿。

## 兼容影响

- `packages/schema`、`packages/plugin-sdk`、`packages/core`、`packages/server`、`packages/mcp`：增量兼容一期数据库（通过 `ALTER TABLE` 幂等加列）与已有插件。
- `knowledge/features/generation-pipelines.md`、`knowledge/features/pipeline-and-cache.md`、`knowledge/features/api-and-agent.md`：补充 `waiting-pick` 与双闸门交付规范。
