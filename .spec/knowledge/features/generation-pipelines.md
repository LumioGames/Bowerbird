---
name: generation-pipelines
description: 多模态资产生成管线——可选内置生成插件、I/O 路由与动态参数、OpenAI gpt-image-2.6、Gemini Nano Banana 3 与 Tripo3D MCP 规格、候选池与一体化血缘画布；做生成插件或改画布时查
metadata:
  type: doc
  status: 实施中
---

# 多模态资产生成管线

将 Bowerbird 从「资产管理与查看」扩展为「资产管理 × 多模态创作工作台」，在保持内核完全 AI 无关的前提下，打通多网关生图与贴图（`bowerbird.gen-image`）、Tripo3D MCP 3D 生成（`bowerbird.gen-model`）、一体化血缘创作画布与人机审阅返工闭环。

## 背景 / 目标

- 内核不认识任何 AI 服务或厂商，所有生成能力走标准 `Creator` 扩展点与内核唯一入库通道（ADR-003、ADR-016）。
- 美术在独立的创作画布中沿血缘查看输入、编辑提示词、切换模型、生成多份候选和做局部编辑（ADR-133）。
- 参数面板严格匹配各模型真实 API，杜绝为原生多模态模型虚构 `CFG / Seed / input_fidelity / 参考图 role`（ADR-105）。
- 网页画布与 Agent（`bb_create`）共用一套接口与血缘记录，支持「直接入库待审（`auto`）」与「投递画布挑图（`pick`）」双闸门交付（ADR-106）。

## 设计

### 内核与 SDK 扩展

- **可选内置插件（ADR-104）**：清单支持 `optionalBuiltin: true`。官方生成插件放 `plugins/gen-image`、`plugins/gen-model` 随主包分发，但仅在资产库 `library.json.plugins` 启用时激活；未启用时不改变纯资产浏览界面。
- **I/O 路由与动态参数 Schema（ADR-105）**：
  - `Creator.ioRoutes` 声明 `(accepts → produces, modeLabel)`，供画布连线和右键菜单推导生成模式；
  - `Creator.getParams({ modelId, inputKinds, inputCount, routeId })` 动态返回当前模型真实 JSON Schema、端点标识（`images.generate` / `images.edit` / `Interactions` / `Diffusion` / `MCP`）、多图控制模式（`prompt-ref` / `adapter-weight`）及编辑遮罩模式（`markup-png` / `alpha-mask` / `mask-denoise`）；
  - 画布发生成请求时只带这份表单 `properties` 里声明的参数，所以想从画布收到的参数要在表单里声明；命令行、MCP 和 HTTP 接口传什么收什么（ADR-112）；
  - `ServerPlugin.diagnose()` 提供统一四步环境/连通性诊断与按 OS 定制的可复制修复命令（绝不静默安装）。
- **持久化 `waiting-pick` 与通用候选池（ADR-106）**：
  - `JobStatus` 新增 `waiting-pick`；`JobContext.stageCandidates()` 将临时候选文件（须在插件 `tmpDir` 内）持久化到 SQLite，服务重启不丢失；
  - 内核提供 `/jobs/{id}/candidates`、`/jobs/{id}/candidates/{cid}`（路径安全校验流式读取）、`/jobs/{id}/pick`（新建入库或 `replaceAssetId` 保留 GUID 定稿为新版本）、`DELETE /jobs/{id}/candidates`；
  - 声明 `Creator.acceptsCandidates` 的创建方式接受 `{ role, candidateRef: { jobId, cid } }`。命令行和 MCP 可以写 `角色=candidate://任务ID/候选ID`。内核在发起运行前将候选定稿到原任务指定的文件夹，保留它自己的出处。先检查全部引用和必填输入。已定稿候选与资产当前指纹相同时复用资产，否则传入候选文件，来源仍指向该资产，出处参数 `inputVersions` 记录当时的版本。历史候选文件已清理时拒绝运行。旧任务没有记下定稿指纹时，从候选文件补记指纹和版本号，文件已清理则沿用资产当前内容。定稿失败时返回原因，不发起运行。预演只说明会先定稿哪些候选并展示请求，不写任务或资产。
  - 真实运行在任务的 `pickedAssets` 里按候选标识返回各自登记的资产标识，预演没有任务号。重试、续跑或定稿旧任务前，先补办遗留候选的定稿。未结束或失败的任务输入里只要还带着候选引用，清理就会一直保留上游候选文件。缓存清理会删除超过七天的候选临时文件，保留已定稿候选与资产的对应关系。
  - `FileInput` 预留 `{ kind: 'bundleDir', dir, name }` 供未来 PBR 套组与粒子特效包式入库。
- **长任务断点续传（ADR-107）**：`JobContext.saveCheckpoint()` 将 Tripo3D 等外部远端 `taskId` 持久化到 `jobs.checkpoint_json`，服务重启后自动恢复轮询而非重复下单扣费。
- **MCP / CLI 双端协同**：`bb_create` / `bb create` 增加 `--delivery pick|auto`、`--wait`（免服务模式保活等待）、`--dry-run`（脱敏请求校验预览不扣费）与 `--replace`。

### 共享管线基础设施（`packages/pipeline-kit`）

- **`openai-images.ts`**：完整实现 OpenAI Images API（0 图走 `POST /images/generations` JSON，≥1 图走 `POST /images/edits` `multipart/form-data`，单图 `image` / 多图 `image[]` / `mask` / `markup`）；严格校验自定义尺寸（静态图 16 倍数、比例 1:3~3:1、单边 ≤ 3840、总像素 655,360–8,294,400；GIF 帧边长 16 倍数；`1k/2k/4k + aspect` 换算）；5 分钟超时、单批并发上限 3、精确退避重试（仅非 `insufficient_quota` 的 `429` 与 `>=500`，2s/4s/8s 最多 3 次，透传 `x-request-id` 与 `moderation_details`）。
- **`png-inspect.ts` & `image-ops.ts`**：
  - 零依赖 PNG 体检：读取实际返回宽高（防范兼容网关返回非请求尺寸）、以 `alpha ≥ 250` 统计三段透明度（识别模型实心像素 253/254 并对透明底缺失预警）、计算无缝贴图接缝比 `seam.x / seam.y`；
  - 基于 `sharp` 实现遮罩外原图像素锁定（`compositeMaskedEdit`：羽化回贴合成，解决 `gpt-image-2.6` 遮罩外轻度漂移）与 2×2 四视图按 `.bmeta.views` 自动裁切；
  - `compositeMaskedEdit` 的 `outside: { solidPx, fadePx }` 选项把贴回范围往遮罩外放一圈：`solidPx` 以内整圈采用新图，再往外 `fadePx` 淡回原图，更远处逐像素等于原图（按直线距离算）。给「守遮罩但会重画紧贴遮罩一圈」的模型用，不传时只往遮罩内羽化；
  - `alphaMaskToBinaryMask` 把画布导出的遮罩（涂过的地方透明）转成同尺寸的黑白 PNG（涂过的地方白），并数出涂了多少像素（ADR-110）；
  - `countTransparentPixels` 数一张图里不是完全不透明的像素（alpha 不到 255 的，其中全透明的另计），没有透明通道时都是 0；给「底图必须完全不透明」的接口在发请求前把关（ADR-110）。
- **`mcp-client.ts` & `diagnostics.ts`**：复用 `@modelcontextprotocol/sdk/client` 封装 `stdio`（按需拉起 + 空闲 5 分钟回收）与 `Streamable HTTP` MCP 客户端，并提供统一四步诊断与本机常见 MCP 配置只读扫描导入。
- **网关失败原因**只取各协议的结构化错误字段。Gemini 没有出图时，`finishReason` 和 `promptFeedback.blockReason` 限 1–40 个字符，以大写字母开头，只含大写字母和下划线。`finishReason` 跳过 `STOP` 和 `FINISH_REASON_UNSPECIFIED`。Interactions 的 `status` 只显示 `failed`、`incomplete`、`cancelled`、`requires_action`。
- MCP 工具报错只取校验通过的文本块。连接失败可显示本机原因码（1–64 位大写字母、数字或下划线），断开时可附本机进程退出码，HTTP 错误只带数字状态码。协议和结果校验失败用固定的中英文提示。模型自由文字、网页、子进程标准错误和 SDK 校验详情都不进入失败原因。
- 网关地址必须以 `http://` 或 `https://` 开头，禁止账号密码和 `#` 片段。生图的 `baseUrl` 和 Tripo REST 的 `apiBase` 后面还要拼接路径，不能带查询串。MCP 的 `httpUrl` 是完整端点，允许查询串。**查询串会原样保存并显示在设置里，建议把密钥放在请求头里。** 地址校验和连接失败时不回显 MCP 地址。

#### 失败原因中的凭据遮蔽

- 使用者配置的密钥达到 8 个字符时，按整串和常见编码直接替换，不依赖下列识别规则。每个外部字段最多检查 8,000 个字符，截断时向前找最近的空白，最多回退 512 个字符，跨过截断处的配置密钥残段仍会遮蔽。
- 键名按 `-`、`_`、`.` 和驼峰边界分词，最后一个词须是凭据名（如 `key`、`token`、`jwt`、`sign`、`session`）或其复数。连写只认 `apikey`、`authkey`、`accesskey`、`secretkey`、`authtoken`、`accesstoken`、`sessionid`。命中后，查询串整段遮蔽，赋值、带引号的 JSON 字段、`=>` 和 `--token=值` 直接遮值。`Cookie:` 遮到行尾。
- 散文、其他请求头和 `--token 值` 这类空格分隔的选项，通常要求值至少 16 位且含数字。含 `/`、以常见文件扩展名结尾或形如 ISO 时间戳的值跳过。`password`、`passwd`、`pwd`、`secret` 只需 8 位且含数字或符号。`Bearer`、`Authorization`、`x-api-key` 后也遮至少 24 位、大小写混排的纯字母。Basic 凭据还可通过解码后的账号密码分隔符识别。
- 裸凭据前缀须在词首并区分大小写，后接至少 20 个令牌字符且其中有数字。`sk_` 写法只认 `sk_live_` 和 `sk_test_`，另支持 `ghs_`、`rk_live_`、`nvapi-` 等。`AKIA` 和 `ASIA` 后固定为 16 位大写字母或数字，须含数字。JWT 和 PEM 私钥块单独识别。

**已知边界**　没有识别特征的裸字符串、短于相应下限的值、纯字母的短令牌，以及使用全角冒号、中文键名或 XML 的写法都可能漏遮。配置密钥的整串替换不受这些写法影响。

### 首批官方生成插件

#### `bowerbird.gen-image`（`plugins/gen-image`）
- **两层配置**：本机（`scope: 'machine'`）维护网关配置（出厂预置 OpenAI 与 Google Gemini 官方地址，可自行配置 Diffusion 等网关）及 `writeOnly` `apiKey`；库级（`scope: 'library'`）维护默认模型、项目画风锚点 `styleAnchor` 与默认四视图网格。
- **测试连通**时带密钥请求 `/models`。HTTP 2xx 响应最多读取 64 KiB，JSON 对象有顶层 `error` 时与非 2xx 一样按协议提取错误原因。超限、读取失败、非 JSON 或没有 `error` 的 2xx 仍算连通。拉取清单时才检查清单结构，OpenAI 兼容网关可返回 `{ data: […] }` 或顶层数组，Google 清单按 `models` 和 `nextPageToken` 翻页。无法识别清单时单独提示，不影响连通性结论。
- **模型清单从后端拉（ADR-111）**：设置页每个网关在「测试连通」旁有「拉取模型清单」。它调插件路由 `POST /plugins/bowerbird.gen-image/list-models`（请求体 `{ profileId }`），插件用本机保存的地址和密钥去问后端：Google 是 `GET {baseUrl}/models?pageSize=200` 加 `x-goog-api-key`（会翻页），OpenAI 及兼容网关是 `GET {baseUrl}/models` 加 `Authorization: Bearer`。返回 `{ ok, message, models, others }`：`models` 是按名字认出的出图模型，`others` 是其余的。两类清单都不说明模型能不能出图，所以只能按名字认，认漏的可以从「其余」里点。设置页把它们显示成可点的标签，点一下加入或移出这个网关的「可用模型」（「全部加入」只补上还没有的），和手动输入共用一个输入框，保存后生效。路由不写任何配置；拉取失败照实显示原因，不退回内置清单；返回值和日志里不带密钥。生成表单的模型下拉仍取各网关「可用模型」的并集。
- **真实模型参数映射**：
  - **`gpt-image-2.6-sunburst` / `gpt-image-2.6-flare`**：支持 `size`（`auto / 1024x1024 / 1536x1024 / 1024x1536` / 自定义 `宽x高`）、`quality`（`auto / low / medium / high / xhigh / max`，默认 `auto`）、`complexity`（`low / medium / high`，默认 `high`）、`background`（`auto / opaque / transparent`，透明强制 `png/webp`）、`output_format`（`png / jpeg / webp / gif`，`gif` 展开 `frames` 与 `frame_duration_ms`，默认不暴露 `svg`）、`output_compression`（仅 `jpeg/webp` 显示 `0–100`）、`moderation`、`n` 及编辑模式 `markup` / 羽化 `mask`。**省略** 2.6 不存在的 `input_fidelity` 与参考图 `role` 字段，多输入图仅在提示词以 `@图1` / `@图2` 描述用途；不显示假 `CFG / Seed`。
  - **`gpt-image-1.5`**：`quality` 限 `auto..high`，无 `complexity` 与自定义尺寸，仅编辑模式暴露 `input_fidelity (high | low)`。
  - **`gemini-nano-banana-3`（ADR-110）**：`google-gemini` 网关里只有这个名字走 Interactions 接口（`POST {baseUrl}/interactions`，请求头 `x-goog-api-key`、`Api-Revision: 2026-05-20`），其余 Gemini 模型仍走 `generateContent`、Imagen 仍走 `predict`。参数是 `aspect`（`auto` 加 14 种画幅：`1:1 2:3 3:2 3:4 4:3 4:5 5:4 9:16 16:9 21:9 1:4 4:1 1:8 8:1`）、`res`（`1k / 2k / 4k / 8k`，发出去是 `image_size` 的 `1K`..`8K`）、`background`（`auto / opaque / transparent`）、`complexity`（`low / medium / high`，发出去是 `thinking_level` 的 `minimal / medium / high`）和 `n`（接口没有 `n`，要几张调几次）；固定出 PNG。`aspect` 为 `auto` 时取美术类型预设的默认尺寸换算出的画幅，换算不出 14 种之一（如「2:1 全景图」）就报错，不替用户改。别的模型的参数（`size`、`quality`、`moderation`、`seed` 等）不发，但在预览的 `ignoredParams` 和候选图的提示里说明。回应里取 `steps[]` 中 `model_output` 步骤的图，`thought` 步骤的草图不算；一次回应有几张就出几张候选。
    - **遮罩局部编辑**：沿用画布的遮罩画板（`editMaskMode: 'alpha-mask'`）。插件把遮罩转成黑白 PNG（白处重画），底图先转成摆正的 PNG 并标 `base_image`、遮罩标 `mask`，其余输入图作普通参考图排在后面；带遮罩时不发画幅也不发背景（要了也不发，都列进预演的「已略过的参数」；手选了画幅、或要的是透明底时，候选图上另有一句说明）。底图必须完全不透明：接口遇到带透明像素的底图会直接回 400 且不说原因，所以插件在发请求之前（预演也一样）就报错，让用户先把图垫成不透明的；带遮罩改出来的图也不是透明底。默认把结果贴回原图：遮罩往外 8 像素整圈采用新图，再 24 像素淡回原图，32 像素以外逐像素等于原图（以长边 1024 为准，按长边等比放大），可在表单里关掉。没有标注图层（markup），传了就报错。
  - **`Diffusion (flux-1.1-pro)`**：展开 `CFG`、`Seed`（可锁）、`negativePrompt`、`IP-Adapter / ControlNet` 浮点权重与局部重绘 `Denoise`。
- **游戏美术预设**：内置 `concept`、`sketch`、`turnaround`（登记自动写 `.bmeta.views`）、`texture`（自动算接缝比）、`icon`、`sprite`、`decal`、`ui`、`vfx`、`portrait`、`panorama`、`spritesheet`。

#### `bowerbird.gen-model`（`plugins/gen-model`）
- 支持本机已安装的 MCP 可执行文件、远程 Streamable HTTP MCP 和 Tripo REST v3（`https://openapi.tripo3d.ai/v3`）。
- 文本、单图和多视图分别走对应生成接口。四视图按资产网格裁切，REST 上传正、侧、背三张图。模型输入可重拓扑或绑定人形骨骼；REST v3 支持直接上传本地模型文件，MCP 处理已有的远端任务 ID。
- 生成可请求 Quad / Tri 拓扑、面数上限与 PBR 材质。启用人形绑骨后会追加独立处理任务。检查点分别保存每个候选的生成与绑骨任务 ID，重启后继续查询原任务。

### 网页创作入口与候选（ADR-133、ADR-134）

网页里，声明了非空 `ioRoutes` 的创建方式都在画布上运行。右侧参数栏按所选创建方式、模型和输入取得动态表单。表单和创建插件用同一份声明补齐默认值，美术类型的预设决定默认尺寸和背景。模型不支持预设尺寸时，尺寸回落到 `auto`。运行时使用 `delivery: 'pick'`，结果先留在候选池。命令行和 MCP 仍可以选择 `auto` 或 `pick`。

- **从空白开始**。浏览页「新建」菜单和左栏「画布」里的「新建画布」打开空白工作区。从「新建」选生成图片、生成模型等方式时，新画布只有一个空节点，已选好创建方式并展开参数栏。
- **从资产开始**。详情顶栏的「在画布里创作」打开该资产的画布。右键「用它生成」列出接受这个资产的带路由创建方式，选择后把资产接到新节点。两处都按单个资产的格式、四视图要求及文件是否缺失匹配。预填时优先选匹配的必填输入，其次取第一个匹配项。
- **继续创作**。左栏列出已保存的画布，最近修改的排在前面。地址为 `/libraries/<库>/canvas/<标识>`。资产画布的标识是 `asset-<GUID>`，有草稿时恢复草稿，否则读取上下游各三层血缘和出处提示词建图。修改后自动保存到本机 `~/.bowerbird/libraries/<库>/canvases/`，不随资产库同步。顶栏可改名、删除和返回。
- **没有路由的创建方式**。起粗模等方式直接列在菜单中，使用创建对话框或插件自己的页面。对话框任务登记资产后，提示条可打开产出。只有一个产出且使用者仍在发起页时，自动打开它。
- **全局空格键 Quick Look**：资产库与画布候选共用同一预览器，`Space` 开关、`←/→` 切换、`Enter` 定稿/打开、底部缩略图胶片条；图片支持 `RGB/R/G/B/A`（棋盘格透明底）、`3×3` 平铺、`png-inspect` 体检指标与红线批注；四视图支持四格拆解；模型候选可直接旋转、缩放并查看 PBR、线框、法线和 UV。面板展示可用的几何统计、请求拓扑和文件大小，支持下载和定稿。
- **工作区**。左侧工具栏提供节点、素材和模板，中间是可平移缩放的画布，右侧参数栏用 `I` 开关。每张画布只有一套节点和连线，初次打开时按这套节点适应视口。从血缘建图时跳过废弃资产。旧草稿只读取 `activeVersionId` 指定的图，找不到时取第一套。保存时直接写 `nodes` 和 `edges`。
- **定稿**。一个节点对应一个资产。第一次定稿按文件夹和资产库的默认阶段登记，校验独立进行。节点保留各轮候选和当前选择，定稿过的候选标明版本号。未定稿的候选留在候选池。
- **迭代**（ADR-140）。只有在本节点定稿的资产或与产出同格式的中心资产才带 `replaceAssetId`。内核识别候选，格式标识和扩展名都相同才允许覆盖。历史候选重新定稿会写回一版。版本说明和出处记录多语言创建方式与提示词开头。版本插件不能保住旧内容时，每次覆盖都确认。
- **衍生**。邻居、库中添加或拖入的资产作为输入，结果另放在连线的新节点。复制节点也只接入原资产。格式不符可改为登记新资产，只有实际用作输入的资产才记为来源。回收站里的资产还可以恢复。新建血缘图会滤掉废弃的邻居，已有草稿保留这些节点，在载入时刷新废弃标记。
- **下游**。有资产时用当前内容，即使点选了尚未定稿的候选也不覆盖。画布提示所用的版本。要用旧版，先把它再定稿一次。没有资产时只自动定稿本轮在候选卡片上点选的一张，并提示节点与序号。打开预览和翻看图片不算点选。没有选择就暂停。局部编辑以编辑器里显示的图片为底图，候选引用带 `fileOnly: true`，不为此定稿。卡片区分当前内容和历史版本。
- **生成数量**。画布只提交改过的表单参数。生图表单和等待挑选默认 4 张，替换或直接入库默认 1 张，Tripo3D 均为 1 个。Seed 留空时随机。
- **画布只发当前表单里的参数（ADR-112）**：节点上存着各个模型表单里设过的参数，换模型时一个都不删，换回去设置还在（例外：换到 `gpt-image-1.5` 时，检查器会把它不支持的自定义尺寸、GIF、`xhigh` / `max` 直接改掉，换回去不复原）。提交生成时，画布向服务端要这次请求对应的表单（和检查器同一个查询、同一份缓存，30 秒内直接用缓存，重新要失败时也用缓存；局部编辑按一张输入图去问），只带表单声明的键，加上画布自己的 `model` 与 `grid`，再加上提交时现算的提示词、遮罩或标注图层、`compositeOutsideMask`、`denoise` 与 `refWeights`。检查器判断是否显示自定义尺寸、压缩质量、GIF 帧数，以及是否因透明背景与格式冲突而禁用生成时，也只看当前表单里有的尺寸、输出格式和背景；这三个附属输入框还要表单声明了 `customSize`、`outputCompression`、`frameCount` 才显示。表单取不到、缓存里也没有，或表单没有声明字段清单时不裁剪，节点整个发出；检查器这时显示的本地兜底表单不作为裁剪依据。

## 待解决

画布、生图与贴图、Tripo3D 生成模型已提供试验功能。透明底遮罩修改、跨模型参数取值检查及下列扩展仍未完成。

- `gemini-nano-banana-3` 的文生图、遮罩局部修改与贴回，以及 Google 官方地址和团队兼容网关的模型清单，已经用真实密钥直接调用插件里的函数验过；文生图还经由运行中的资产库（`bb create`）验过（2026-12-08，数字见 ADR-110、ADR-111）。还没验的：修正之后经由资产库的遮罩局部修改；设置页的「拉取模型清单」按钮和画布；`2K / 4K / 8K`；1:1 以外的画幅和非正方形底图的遮罩修改；带遮罩同时带参考图；JPEG 底图；一次要多张时的并发；底图只有少量半透明像素时接口拒不拒（插件一律拦下）；带透明像素的图不带遮罩、只当参考图时接口收不收；带遮罩时发 `background: opaque` 行不行；OpenAI 官方地址的模型清单。贴回范围的 8 + 24 像素只在长边 1024 的图上有实测依据（两次，都够用）。
- 透明底的图（图标、精灵这类）现在不能用 `gemini-nano-banana-3` 做遮罩局部修改，只会被拦下并说明。可能的后续：插件自动垫底色发出去、改完再把原图的透明度贴回来；轮廓不能变、边缘可能发白，要不要做待定。
- 画布换模型后，两个模型的表单里都有同名字段、但留下的值不在新表单的选项里时，仍然原样发出，下拉框却显示它的第一个选项（例：`gemini-nano-banana-3` 的 `aspect: 21:9` 换到只有 5 种画幅的旧 Gemini 模型；Diffusion 的 `size: 2048x1536` 换到 GPT 模型；GPT 2.6 的 `size: custom` 换到 Diffusion 模型，这时插件收不到 `customSize`，按不指定尺寸处理）。画布按表单裁剪参数（ADR-112）只管「表单里有没有这个字段」，不管值；这条裁剪也还没有在浏览器里对着真实服务验过。
- Phase 2B 扩展插件：`bowerbird.gen-video`、`bowerbird.gen-audio` 与 ComfyUI 工作流节点导入，按本文档既有 `ioRoutes` 与 `waiting-pick` 契约接入。
- Phase 3 粒子特效插件（`bowerbird.vfx`）：待目标引擎（Unity / Godot / Cocos）确定后基于预留的 `FileInput.bundleDir` 与浏览器预览器推进。

## 相关

- 决策：[ADR-016](../../decisions/ADR-016-creation-as-extension-point.md)、[ADR-104](../../decisions/ADR-104-optional-builtin-plugins.md)、[ADR-105](../../decisions/ADR-105-creator-io-routes-and-dynamic-params.md)、[ADR-106](../../decisions/ADR-106-persistent-waiting-pick-and-candidates.md)、[ADR-107](../../decisions/ADR-107-external-job-checkpoint-and-resume.md)、[ADR-108](../../decisions/ADR-108-unified-lineage-creation-canvas.md)、[ADR-110](../../decisions/ADR-110-nano-banana-3-via-interactions.md)、[ADR-111](../../decisions/ADR-111-gateway-model-list.md)、[ADR-112](../../decisions/ADR-112-canvas-sends-only-declared-params.md)、[ADR-133](../../decisions/ADR-133-canvas-is-a-workspace-and-the-only-way-to-generate.md)
- 关联文档：[`plugin-system.md`](plugin-system.md)、[`pipeline-and-cache.md`](pipeline-and-cache.md)、[`api-and-agent.md`](api-and-agent.md)、[`web-shell.md`](web-shell.md)
