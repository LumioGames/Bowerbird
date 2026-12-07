# ADR-104：官方生成插件采用 `optionalBuiltin` 按库可选启用机制

- 状态：生效（提议，待评审）
- 日期：2026-12-06

## 背景

[ADR-003](ADR-003-microkernel-and-plugins.md) 规定 AI 能力一律做插件，[ADR-097](ADR-097-git-plugin-implementation-details.md) 提到 `plugins/` 下的内置插件始终启用且不能停用，而 `plugins-optional/` 不随主包打包、需要手动 `bb plugin add`。对于官方首批多模态生成插件（`bowerbird.gen-image` 生图与贴图、`bowerbird.gen-model` Tripo3D MCP），如果放进 `plugins-optional/`，使用者首次打开网页版仍需手动安装路径/包名，体验割裂；如果按传统内置插件始终强制激活，纯本地浏览用户会在顶栏与设置页看到未配置的 AI 入口。

## 决策

- **清单增加 `optionalBuiltin` 字段**：`PluginManifest`（`@bowerbird/schema`）新增可选布尔字段 `optionalBuiltin`（默认 `false`），`PluginInfo` 透传该字段。
- **随主包分发，但按资产库显式启用**：
  - `plugins/gen-image`、`plugins/gen-model` 随 `bowerbird` 主包 `plugins/` 一起分发与发现（`source: 'builtin'`），无需 `bb plugin add` 即可在「设置 → 插件」中看到；
  - `LibraryPluginsImpl.shouldBeActive()` 区分常驻内置插件（`source === 'builtin' && !manifest.optionalBuiltin`）与可选内置插件（`optionalBuiltin === true` 仅在目标库的 `library.json.plugins` 声明时激活，支持按库开启与停用）。
- **零侵入回退**：某个资产库未启用任何生成插件时，首页顶栏、资产详情与关系图保持一期纯本地资产管理形态，零额外干扰。
- **无新增第三方打包依赖**：`plugins/gen-image`、`plugins/gen-model` 与共享包 `@bowerbird/pipeline-kit` 只复用主包已有依赖（`sharp`、`@modelcontextprotocol/sdk`、`zod`）及 Node 22 内置能力（`fetch`、`FormData`、`zlib`）。

## 替代方案与否决理由

- **放进 `plugins-optional/` 要求手动安装**：增加美术与小团队上手门槛，无法做到「装一个 `bowerbird` 包即具备官方生图与 3D 建模能力」。
- **像格式插件一样始终强制激活**：对只做本地资产检索的库带来多余菜单、设置项与空凭据警告。

## 兼容影响

- `packages/schema/src/manifest.ts`、`packages/schema/src/api.ts`：新增可选 `optionalBuiltin`。
- `packages/core/src/plugins/library-plugins.ts`、`packages/core/src/plugins/host.ts`：按库启用/停用允许操作 `optionalBuiltin` 内置插件。
- `packages/bowerbird/scripts/stage.mjs`：将 `gen-image`、`gen-model` 加入分发插件清单，将 `@bowerbird/pipeline-kit` 加入内部打包运行时。
- `knowledge/features/generation-pipelines.md`、`knowledge/features/plugin-system.md`：记录可选内置插件生命周期。
