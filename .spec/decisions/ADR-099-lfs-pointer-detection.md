# ADR-099：扫描器识别未拉取的 Git LFS 指针文件，并区分缺失原因

- 状态：生效（提议，待评审）
- 日期：2026-12-03

## 背景

- 游戏仓库常把大图、模型、音频放进 Git LFS。在新机器未安装 `git-lfs` 或尚未执行 `git lfs pull` 时，磁盘上的资产文件是一段 130 字节左右的 LFS 指针文本（`version https://git-lfs.github.com/spec/v1` / `oid sha256:...` / `size ...`）。
- 之前扫描器把它当成普通文件走 R4：直接用指针文本的 SHA-256 覆盖 `.bmeta`、追加一条 130 字节的假版本、重置校验状态、把下游标成「上游已更新」，同时缩略图与查看器报错却不提示原因。
- 另外，仓库里只提交了 `.bmeta` 而原文件从未入库时，扫描报 `missing-file`，但界面和命令行没有写清是「只有 `.bmeta`」还是「原文件与 `.bmeta` 都不在」。

## 决策

- **指针检测**：扫描器对常规小文件（`0 < size <= 1024` 字节）校验是否符合 Git LFS v1（含早期 `hawser`）指针格式（首行版本头 + 严格 `key value` 行 + `oid sha256:<64位十六进制>` + `size <整数>`，不含 NUL 字节或普通正文）。
- **不破坏 `.bmeta` 与不跑管线**：命中指针文件时，扫描器绝不触发 R4、不改写 `.bmeta`、不触发下游 `stale-upstream`、不把资产放进处理管线；索引表 `lfs_pointers (asset_id, oid, expected_size)` 记下指针信息，资产标记 `missing = 1`。对于只有文件没有 `.bmeta` 的指针文件同样按只看见的缺失资产登记，不写 `.bmeta`。
- **新问题类型 `lfs-pointer`**：新增派生完整性问题 `lfs-pointer`（级别 `error`，无内核修复动作，支持搜索语法 `is:lfs` / `-is:lfs`）。`bb health`、完整性页、检查器横幅和详情查看器都直接说明这是未拉取的 Git LFS 指针文件，提示先安装 `git-lfs` 再执行 `git lfs pull`。
- **拉取后自动恢复**：一旦 `git lfs pull` 用真实文件替换指针，下次扫描自动清除 `lfs_pointers`、`missing` 和 `lfs-pointer` 问题，`.bmeta` 仍保持原样并重新入队处理管线；若指针文件本身被删，则退回 `missing-file`。
- **区分缺失原因**：普通 `missing-file` 的 `details` 增加 `reason`：`sidecar-only`（磁盘上还有 `.bmeta`、找不到原文件）或 `both-gone`（原文件与 `.bmeta` 都不在磁盘），界面与命令行据实说明。

## 替代方案与否决理由

- **把 LFS 指针并入 `missing-file` 只靠 `details` 区分**：`missing-file` 带有「重新定位文件 / 确认删除」按钮，容易误导使用者去删或重定位尚未拉取的 LFS 文件；独立为 `lfs-pointer` 可关闭误操作按钮并能单独按 `--type lfs-pointer` / `is:lfs` 筛选。
- **只在格式插件探测阶段检查 LFS 指针**：太晚了——扫描器在管线之前就已经按 R4 改写了 `.bmeta` 并把下游标黄。必须在扫描器哈希与对账阶段拦截。

## 兼容影响

- `knowledge/features/sync-and-integrity.md`：完整性问题表新增 `lfs-pointer`，补充未拉取 LFS 指针不走 R4 与 `missing-file` 缺失原因说明。
- `knowledge/features/web-shell.md`：完整性页、检查器与查看器对 `lfs-pointer` 与 `missing-file` 原因的提示。
- `@bowerbird/schema`：`ISSUE_TYPES` 新增 `'lfs-pointer'`，旧 `.bmeta` 格式不变。
