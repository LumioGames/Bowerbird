# ADR-105：创建扩展点增加 I/O 能力路由、动态参数 Schema 与四步环境诊断

- 状态：生效（提议，待评审）
- 日期：2026-12-06

## 背景

[ADR-016](ADR-016-creation-as-extension-point.md) 定义的 `Creator` 只有静态 `params: JsonSchema` 与按角色声明的 `inputs`。接入真实多模型生图与多视角 3D 建模后，静态表单暴露出三处缺口：

1. **同一生图插件下不同模型的真实 API 参数截然不同**：例如 OpenAI `gpt-image-2.6-sunburst` / `gpt-image-2.6-flare` 支持 `quality (auto..max)`、`complexity`、自定义 `size`、`output_compression` 与 `images.edit` 专属 `markup`，且**没有** `input_fidelity`、参考图 `role` 字段或 `CFG/Seed`；`gpt-image-1.5` 仅编辑模式支持 `input_fidelity` 且无 `complexity`；Diffusion（`flux-1.1-pro`）才具备 `CFG / Seed / 负向提示词 / 适配器浮点权重`。静态 Schema 无法避免展示假参数。
2. **画布需要按「上游输入组合 → 目标节点类型」自动推导模式**：例如无输入→文生图（`images.generate`）、1+ 张图→多图参考编辑（`images.edit`）、四视图→多视角生 3D（`multiview_to_model`），并在右键菜单中精准匹配适用管线。
3. **外部 AI 网关与本机 MCP 环境需要可解释诊断**：例如 Tripo3D MCP 缺少 `uvx`、未配 Key、远端 MCP 不可达时，仅靠任务报错难以定位，需要统一的分步诊断契约。

## 决策

- **`Creator` 增量可选字段（保持 `apiVersion: 1` 兼容）**：
  - `ioRoutes?: IoRouteRule[]`：声明 `(accepts: { kind, views?, min?, max? }[] → produces: MediaKind, modeLabel, supportsEditMask?)`，供画布与右键菜单自动路由，内核依旧不认识具体 AI 服务。
  - `getParams?(query: DynamicParamQuery): Awaitable<DynamicParamSchema>`：接收当前 `modelId`、`inputKinds`、`inputCount`、`routeId`，动态返回真实 JSON Schema、`endpointLabel`（如 `images.generate` / `images.edit` / `Diffusion` / `MCP`）、`refControlMode`（`prompt-ref` | `adapter-weight` | `none`）与 `editMaskMode`（`markup-png` | `mask-denoise` | `none`）。
- **`ServerPlugin` 增量可选方法 `diagnose?()`**：返回结构化 `DiagnosticReport`（总状态 + 分步检查项 + 可复制修复命令 `remediationCmd` + 探测到的工具列表），**绝不在后台静默执行依赖安装**。
- **服务端与客户端接口**：
  - `GET /api/v1/libraries/{lib}/creators/{id}/schema?model=&inputKinds=&inputCount=&route=`；
  - `POST /api/v1/plugins/{id}/diagnose?library=`（经标准 Auth 门控与异常隔离调用）。
- **多图参考严守真实 API 语义**：对于无 API `role` 字段的模型（OpenAI `gpt-image-*`、Gemini），`refControlMode = 'prompt-ref'`，画布连线与检查器仅以 `@图1`、`@图2` 标号并辅助插入提示词，不伪造 API 角色字段或权重滑块。

## 替代方案与否决理由

- **在前端硬编码各模型表单字段**：违反 ADR-003，新增第三方生图/生视频插件时必须改外壳代码。
- **把所有模型参数合并到一张静态大表单**：导致 `gpt-image-2.6` 出现不存在的 `CFG / Seed / input_fidelity`，误导美术且增加无效参数报错。

## 兼容影响

- `packages/schema`、`packages/plugin-sdk`、`packages/core`、`packages/server`：全部增量可选，已有静态 `Creator` 零改动继续工作。
- `knowledge/features/generation-pipelines.md`、`knowledge/features/plugin-system.md`、`knowledge/features/api-and-agent.md`：记录动态参数 Schema 与诊断接口。
