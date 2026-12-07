---
name: generation-pipelines
description: 多模态资产生成管线——可选内置生成插件、I/O 路由与动态参数、OpenAI gpt-image-2.6 与 Tripo3D MCP 规格、候选池与一体化血缘画布；做生成插件或改画布时查
metadata:
  type: doc
  status: 实施中
---

# 多模态资产生成管线

将 Bowerbird 从「资产管理与查看」扩展为「资产管理 × 多模态创作工作台」，在保持内核完全 AI 无关的前提下，打通多网关生图与贴图（`bowerbird.gen-image`）、Tripo3D MCP 3D 生成（`bowerbird.gen-model`）、一体化血缘创作画布与人机审阅返工闭环。

## 背景 / 目标

- 内核不认识任何 AI 服务或厂商，所有生成能力走标准 `Creator` 扩展点与内核唯一入库通道（ADR-003、ADR-016）。
- 美术在资产详情的血缘画布中既能追溯上游，又能就地改提示词、切模型、多候选批产选优、局部编辑并定稿迭代新版本（ADR-108）。
- 参数面板严格匹配各模型真实 API，杜绝为原生多模态模型虚构 `CFG / Seed / input_fidelity / 参考图 role`（ADR-105）。
- 网页画布与 Agent（`bb_create`）共用一套接口与血缘记录，支持「直接入库待审（`auto`）」与「投递画布挑图（`pick`）」双闸门交付（ADR-106）。

## 设计

### 内核与 SDK 扩展

- **可选内置插件（ADR-104）**：清单支持 `optionalBuiltin: true`。官方生成插件放 `plugins/gen-image`、`plugins/gen-model` 随主包分发，但仅在资产库 `library.json.plugins` 启用时激活；未启用时不改变纯资产浏览界面。
- **I/O 路由与动态参数 Schema（ADR-105）**：
  - `Creator.ioRoutes` 声明 `(accepts → produces, modeLabel)`，供画布连线和右键菜单推导生成模式；
  - `Creator.getParams({ modelId, inputKinds, inputCount, routeId })` 动态返回当前模型真实 JSON Schema、端点标识（`images.generate` / `images.edit` / `Diffusion` / `MCP`）、多图控制模式（`prompt-ref` / `adapter-weight`）及编辑遮罩模式（`markup-png` / `mask-denoise`）；
  - `ServerPlugin.diagnose()` 提供统一四步环境/连通性诊断与按 OS 定制的可复制修复命令（绝不静默安装）。
- **持久化 `waiting-pick` 与通用候选池（ADR-106）**：
  - `JobStatus` 新增 `waiting-pick`；`JobContext.stageCandidates()` 将临时候选文件（须在插件 `tmpDir` 内）持久化到 SQLite，服务重启不丢失；
  - 内核提供 `/jobs/{id}/candidates`、`/jobs/{id}/candidates/{cid}`（路径安全校验流式读取）、`/jobs/{id}/pick`（新建入库或 `replaceAssetId` 保留 GUID 定稿为新版本）、`DELETE /jobs/{id}/candidates`；
  - 启用 `Creator.acceptsCandidates` 的创建插件可接收 `{ role, candidateRef: { jobId, cid } }`。内核按当前资产库解析并校验所属插件的临时文件，按调用方顺序传入 `CreateRequest.sourceInputs`。选用下游结果时会一并登记实际使用的上游候选并写入来源关系。重复选用返回已登记的资产。
  - 缓存清理保留正在使用的候选依赖，清理超过七天且无依赖的临时文件。画布按轮次保存当前选中的候选。
  - `FileInput` 预留 `{ kind: 'bundleDir', dir, name }` 供未来 PBR 套组与粒子特效包式入库。
- **长任务断点续传（ADR-107）**：`JobContext.saveCheckpoint()` 将 Tripo3D 等外部远端 `taskId` 持久化到 `jobs.checkpoint_json`，服务重启后自动恢复轮询而非重复下单扣费。
- **MCP / CLI 双端协同**：`bb_create` / `bb create` 增加 `--delivery pick|auto`、`--wait`（免服务模式保活等待）、`--dry-run`（脱敏请求校验预览不扣费）与 `--replace`。

### 共享管线基础设施（`packages/pipeline-kit`）

- **`openai-images.ts`**：完整实现 OpenAI Images API（0 图走 `POST /images/generations` JSON，≥1 图走 `POST /images/edits` `multipart/form-data`，单图 `image` / 多图 `image[]` / `mask` / `markup`）；严格校验自定义尺寸（静态图 16 倍数、比例 1:3~3:1、单边 ≤ 3840、总像素 655,360–8,294,400；GIF 帧边长 16 倍数；`1k/2k/4k + aspect` 换算）；5 分钟超时、单批并发上限 3、精确退避重试（仅非 `insufficient_quota` 的 `429` 与 `>=500`，2s/4s/8s 最多 3 次，透传 `x-request-id` 与 `moderation_details`）。
- **`png-inspect.ts` & `image-ops.ts`**：
  - 零依赖 PNG 体检：读取实际返回宽高（防范兼容网关返回非请求尺寸）、以 `alpha ≥ 250` 统计三段透明度（识别模型实心像素 253/254 并对透明底缺失预警）、计算无缝贴图接缝比 `seam.x / seam.y`；
  - 基于 `sharp` 实现遮罩外原图像素锁定（羽化回贴合成，解决 `gpt-image-2.6` 遮罩外轻度漂移）与 2×2 四视图按 `.bmeta.views` 自动裁切。
- **`mcp-client.ts` & `diagnostics.ts`**：复用 `@modelcontextprotocol/sdk/client` 封装 `stdio`（按需拉起 + 空闲 5 分钟回收）与 `Streamable HTTP` MCP 客户端，并提供统一四步诊断与本机常见 MCP 配置只读扫描导入。

### 首批官方生成插件

#### `bowerbird.gen-image`（`plugins/gen-image`）
- **两层配置**：本机（`scope: 'machine'`）维护多网关 Profile（`OpenAI Images`、`团队聚合网关`、`Google Gemini / Imagen`、`Diffusion`）及 `writeOnly` `apiKey`；库级（`scope: 'library'`）维护默认模型、项目画风锚点 `styleAnchor` 与默认四视图网格。
- **真实模型参数映射**：
  - **`gpt-image-2.6-sunburst` / `gpt-image-2.6-flare`**：支持 `size`（`auto / 1024x1024 / 1536x1024 / 1024x1536` / 自定义 `宽x高`）、`quality`（`auto / low / medium / high / xhigh / max`，默认 `auto`）、`complexity`（`low / medium / high`，默认 `high`）、`background`（`auto / opaque / transparent`，透明强制 `png/webp`）、`output_format`（`png / jpeg / webp / gif`，`gif` 展开 `frames` 与 `frame_duration_ms`，默认不暴露 `svg`）、`output_compression`（仅 `jpeg/webp` 显示 `0–100`）、`moderation`、`n` 及编辑模式 `markup` / 羽化 `mask`。**省略** 2.6 不存在的 `input_fidelity` 与参考图 `role` 字段，多输入图仅在提示词以 `@图1` / `@图2` 描述用途；不显示假 `CFG / Seed`。
  - **`gpt-image-1.5`**：`quality` 限 `auto..high`，无 `complexity` 与自定义尺寸，仅编辑模式暴露 `input_fidelity (high | low)`。
  - **`Diffusion (flux-1.1-pro)`**：展开 `CFG`、`Seed`（可锁）、`negativePrompt`、`IP-Adapter / ControlNet` 浮点权重与局部重绘 `Denoise`。
- **游戏美术预设**：内置 `concept`、`sketch`、`turnaround`（登记自动写 `.bmeta.views`）、`texture`（自动算接缝比）、`icon`、`sprite`、`decal`、`ui`、`vfx`、`portrait`、`panorama`、`spritesheet`。

#### `bowerbird.gen-model`（`plugins/gen-model`）
- 支持本机已安装的 MCP 可执行文件、远程 Streamable HTTP MCP 和 REST。公共 REST 使用 v3，旧公共地址会切换到相应地区的 v3 接口。自定义 v2 网关继续使用 v2 请求格式。
- 文本、单图和多视图分别走对应生成接口。四视图按资产网格裁切，REST 上传正、侧、背三张图。模型输入可重拓扑或绑定人形骨骼。v3 REST 接受本地模型文件，v2 和 MCP 处理已有的远端任务 ID。
- 生成可请求 Quad / Tri 拓扑、面数上限与 PBR 材质。启用人形绑骨后会追加独立处理任务。检查点分别保存每个候选的生成与绑骨任务 ID，重启后继续查询原任务。

### 网页外壳一体化交互（ADR-108）

- **资产库默认页**：静默视觉优先，顶栏提供「新建画布」与「上传」；右键按 `ioRoutes` 动态列出下游创建方式。
- **全局空格键 Quick Look**：资产库与画布候选共用同一预览器，`Space` 开关、`←/→` 切换、`Enter` 选用/打开、底部缩略图胶片条；图片支持 `RGB/R/G/B/A`（棋盘格透明底）、`3×3` 平铺、`png-inspect` 体检指标与红线批注；四视图支持四格拆解；模型候选可直接旋转、缩放并查看 PBR、线框、法线和 UV。面板展示可用的几何统计、请求拓扑和文件大小，支持下载和选用。
- **一体化血缘画布**：资产详情顶栏精简为 `画布 | 审阅 | 版本` 与 `v1 | v2 | +` 版本切换器；左轨 44px 节点/素材/模板抽屉 + 中区无限画布（空节点上传/生成、多候选卡片、连线 `@图1/@图2` 或 `IP/CN` 权重胶囊、删除/复制/断线/`⌘Z` 撤销）+ 右侧 296px 动态检查器（`I` 折叠）。画布草稿保存在本机 `~/.bowerbird/libraries/<lib>/canvases/`，仅在「定稿」时写入资产库。

## 待解决

- Phase 2B 扩展插件：`bowerbird.gen-video`、`bowerbird.gen-audio` 与 ComfyUI 工作流节点导入，按本文档既有 `ioRoutes` 与 `waiting-pick` 契约接入。
- Phase 3 粒子特效插件（`bowerbird.vfx`）：待目标引擎（Unity / Godot / Cocos）确定后基于预留的 `FileInput.bundleDir` 与浏览器预览器推进。

## 相关

- 决策：[ADR-016](../../decisions/ADR-016-creation-as-extension-point.md)、[ADR-104](../../decisions/ADR-104-optional-builtin-plugins.md)、[ADR-105](../../decisions/ADR-105-creator-io-routes-and-dynamic-params.md)、[ADR-106](../../decisions/ADR-106-persistent-waiting-pick-and-candidates.md)、[ADR-107](../../decisions/ADR-107-external-job-checkpoint-and-resume.md)、[ADR-108](../../decisions/ADR-108-unified-lineage-creation-canvas.md)
- 关联文档：[`plugin-system.md`](plugin-system.md)、[`pipeline-and-cache.md`](pipeline-and-cache.md)、[`api-and-agent.md`](api-and-agent.md)、[`web-shell.md`](web-shell.md)
