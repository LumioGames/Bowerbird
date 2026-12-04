# ADR-100：缺失与停放资产的移入回收站与移出操作不得碰触磁盘真文件

- 状态：生效（提议，待评审）
- 日期：2026-12-03

## 背景

- 资产的文件与 `.bmeta` 都不在磁盘、而其原路径已被另一个资产占用时，内核按 R7 将它停放在虚拟索引路径 `.bowerbird/missing/<id>/<name>`，并在 `parked` 表记下原路径（ADR-051）。
- 实测中发现三处安全漏洞，导致清理「文件缺失」资产时可能误伤磁盘上的真实文件：
  1. `bb rm <path>` / `bb untrack <path>` 调用 `resolveAssetId` 按文件夹查询，查不到停放资产（其 `folder` 是 `.bowerbird/missing/<id>`），却匹配到占着该路径的现有真资产，把真文件移进回收站；
  2. 对停放资产执行 `untrack` 时，`trashSidecarOf` 会把 `.bowerbird/missing/<id>/<name>.bmeta` 写到磁盘再移走，违背「磁盘上不建 `.bowerbird/missing/` 目录」的约定，并把内部路径记成回收站的 `originalPath`；
  3. 扫描尚未跑完前若磁盘原路径已有另一个资产的 `.bmeta`，对缺失资产执行 `trash` / `untrack` 或 `confirm-deleted` 时未校验 `.bmeta` 里的 `id`，会把别人的 `.bmeta` 移走。

## 决策

- **校验 `.bmeta` 归属**：内核新增 `sidecarBelongsTo(rel, id)`，停放路径一律返回 `false`，普通路径读取 `.bmeta` 校验 `meta.id === id`。
- **缺失 / 停放资产安全移入回收站与移出**：
  - `trashRow` 当 `recordOnly || row.missing || parked` 时绝不移动磁盘文件，也不清 `files` 缓存表；只有 `sidecarBelongsTo(row.path, row.id)` 为真时才移动磁盘 `.bmeta`，否则把索引里的元数据副本直接写入 `.bowerbird/trash/<trashId>/`。
  - `missing-file:confirm-deleted` 显式传入 `{ recordOnly: true }`。
  - `trashSidecarOf` / `doUntrack` 在 `.bmeta` 不属于当前资产或资产处于停放路径时，直接将索引元数据写入 `.bowerbird/trash/`，以 `originalPath + '.bmeta'` 作为回收站原路径，绝不往磁盘创建 `.bowerbird/missing/`，也不扫描内部停放目录。
- **路径解析防歧义**：`resolveAssetId` 除按文件夹查现存资产外，同时核对 `missing-file` 问题里的原路径。若同一路径同时对应现有资产和停放的缺失资产，返回 `409 conflict` 并列出全部 GUID，要求改用 GUID 操作；若只对应唯一停放资产，则正确解析到它的 GUID。

## 替代方案与否决理由

- **让 `resolveAssetId` 在冲突时默认优先选缺失资产或现存资产**：无论优先选哪一个，都可能与使用者意图相反；`bb rm` 是删除操作，遇到同名歧义必须拒绝对话并让使用者给出明确 GUID。

## 兼容影响

- `knowledge/features/sync-and-integrity.md`：补充缺失与停放资产删除/移出时的磁盘保护与路径解析防歧义规则。
- `knowledge/features/api-and-agent.md`：命令行按路径解析遇到同路径停放缺失记录与现存资产并存时返回 `conflict`。
