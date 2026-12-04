# ADR-101：支持同一个资产库的多个本地工作副本（如 Git worktree）

- 状态：生效（提议，待评审）
- 日期：2026-12-03

## 背景

- 使用 Git 并行开发的项目经常通过 `git worktree` 或多份检出同时拥有同一仓库的多个本地副本，它们共享完全相同的 `.bowerbird/library.json`（含同一个库 GUID 与名称）。
- 之前 `Hub.addLibrary` 发现 `library.json.id` 已在本机登记于另一路径就直接报 `409 conflict`；命令行若指定了 `--library <库名>`，还会连上主副本正在运行的服务并把修改写进主副本。开发者被迫每次临时指定 `BOWERBIRD_HOME` 并重新全库扫描。

## 决策

- **按规范路径区分工作副本**：
  - 首次登记的副本继续沿用 `library.json.id` 作为本机库标识（100% 向后兼容）。
  - 同一库 GUID 在不同规范路径（`realpath`）下的其他工作副本，获得确定性的工作副本标识 `<library.json.id>~<sha256(规范路径前8位)>`，各自拥有独立的 `<BOWERBIRD_HOME>/libraries/<副本标识>/index.sqlite`、`writer.lock` 与插件数据目录；副本内的 `library.json` 保持原 GUID 不变。
- **命令行临时打开不污染本机列表**：
  - `Hub.addLibrary(root, name, { persist: false })` 允许在内存中打开额外工作副本并把其索引持久保存在 `libraries/<副本标识>/`，但不写入 `config.json` 的 `libraries` 列表。临时 worktree 删掉后，不会在网页切换器或 `/health` 里留下失效的 `unavailable` 项；而同一 worktree 里第二次跑命令直接复用已有索引，不再重扫。
  - 显式执行 `bb serve <副本目录>` 或通过接口添加资产库时，按同一确定性副本标识持久化登记，直接复用已有索引。
- **路由到当前工作副本**：
  - 当命令的工作目录位于某资产库内、且未指定 `--library` 或 `--library` 恰好指名该库的 `id`/`name` 时，连接探测（`connect.ts`）与本地选库（`pickLibrary`）优先按当前目录的规范路径匹配；若正在运行的服务打开的是另一份副本，则改由本进程直接打开当前工作副本，绝不误写主副本。
  - `resolveLibrary` 识别 `<GUID>~<8位十六进制>` 形式的副本标识，不触发 `GET /libraries` 全量列举。

## 替代方案与否决理由

- **要求开发者手动设置不同的 `BOWERBIRD_HOME`**：每次新建 worktree 都要配环境变量、丢弃本机插件配置并触发完整重扫。
- **把所有 CLI 访问过的 worktree 都写进 `config.json`**：临时 worktree 删除后会把 `/health` 拖成 `degraded`，并在网页库列表里堆积大量无效条目。

## 兼容影响

- `knowledge/features/library-format.md`：本机数据目录说明增加多工作副本的索引隔离与临时打开规则。
- `knowledge/features/api-and-agent.md`：命令行与 MCP 在工作副本中的库路由与副本标识说明。
- `docs/usage.md`：「多个资产库」补充同一仓库多个工作副本 / `git worktree` 用法。
