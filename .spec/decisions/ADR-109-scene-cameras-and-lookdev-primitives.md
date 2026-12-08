# ADR-109：3D 场景文件、命名镜头与 LookDev 通用渲染原语（渲染分辨率、深度/法线、时间）

- 状态：生效（提议，待评审）
- 日期：2026-12-07

## 背景

在跨项目 3D 美术生产与验收中（无论是写实 PBR、卡通渲染、移动端降分预览还是低分辨率风格化管线），LookDev v1、模型查看器与 `bb render` 缺少五项通用底层能力：

1. 将多个 3D 模型按位姿组合成一个场景资产联调比例、阴影与按成员材质规则，并在任一成员更新时自动提醒「上游已更新」；
2. 保存并复用命名机位镜头，使查看器与 `bb render` 能按固定构图反复对照；
3. 控制内部渲染目标分辨率与最终合成的缩放滤波方式（如 0.5× 移动端降分预览、720p 目标分辨率、2× 超采样或自定义最近邻缩放）；
4. 在自定义后期 GLSL 中读取场景不透明几何的深度与视图空间法线，供创作者自行编写雾效、描边、景深、SSAO 等任意后期效果；
5. 在自定义着色、后期与背景 GLSL 中获取连续时间 `time`，并在 `bb render` 中按固定时刻或连续帧序列导出。

Bowerbird 坚持**不绑定任何具体画风、不内置特定艺术风格特效**的原则：只提供引擎级通用渲染原语与资产管线能力，具体画风由项目通过参数组合与自定义 GLSL 自行实现。

## 决策

全部能力均作为 LookDev v1、`bowerbird.model` 与 `bb render` 的向后兼容扩展落地，不另起新版本格式；用户 GLSL 着色文件依然不出现任何 Bowerbird 标识，所有输入均经 `inputs` 通过 `entry` 函数参数传入。

### 1. LookDev v1 通用渲染原语

- **内部渲染分辨率 `resolution`**：LookDev 顶层新增可选字段 `resolution`（作用于 3D 场景、G-buffer、背景与全部后期通道）：
  - `height`（整数 `1..4096`，固定内部高度，宽按输出画幅等比取整 `max(1, round(height * outW / outH))`）或 `scale`（数字 `0.1..2`，按输出尺寸比例缩放），两者严格互斥（二选一）；
  - `filter`：最终合成到输出尺寸的采样方式，`"linear"`（默认，双线性滤波）或 `"nearest"`（WebGL2 `texelFetch` 严格最近邻）；
  - `enabled`：布尔（默认 `true`）。
  - 缩放比例非整数倍时直接铺满输出画幅（不加黑边）；`antialias` 的 MSAA 仅作用于内部缓冲，不模糊 `nearest` 合成；缩略图在启用 `thumbnailLookdev` 时沿用 `resolution`。
- **自定义后期 `depth` 与 `normal`**：`POST_FIELDS` 新增 `depth`（`sampler2D`）与 `normal`（`sampler2D`）。仅当存在启用中的后期步骤申请两者之一时，才在主颜色通道**之前**额外执行一遍与主渲染同分辨率的 WebGL2 MRT G-buffer 通道（零无谓开销，且为后续透明/水体着色读取不透明深度预留渲染顺序口子）：
  - `depth`：视图空间线性距离（米，`-mvPosition.z` 存于 `.rgb`，几何 `.a = 1.0`；空背景 `65000.0`，`.a = 0.0`）；
  - `normal`：视图空间单位法线（`+X` 右、`+Y` 上、`+Z` 朝镜头，有符号 `[-1, 1]` 存于 `.rgb`，几何 `.a = 1.0`；空背景 `(0, 0, 0, 0)`）；
  - 尊重骨骼蒙皮、变形目标、透明裁剪（`alphaTest`）、法线贴图、`flatShading` 与双面材质；半透明混合材质（`transparent: true`）不写入 G-buffer。
- **时间 `time`**：`SURFACE_FIELDS`、`POST_FIELDS`、`BACKGROUND_FIELDS` 均新增 `time`（`float`，秒）。查看器在任意着色器使用 `time` 或场景含动画成员时持续推进共享时钟，提供暂停/继续与归零；有动画片段时与动画时间轴共用同一个钟。`bb render --param time=<秒>`（默认 0）对静态模型、动画模型和场景均生效。

### 2. 3D 场景文件（`*.scene.json`）与探针库路径关系

- **格式注册**：`bowerbird.model` 声明格式 `scene`（`extensions: [".json"]`，`priority: 110`，`thumbnail: "browser"`），仅匹配文本 `*.scene.json`，优先级高于 `bowerbird.doc` 的 `.json`（`priority: 100`），普通 JSON 与 `*.lookdev.json` 不受影响。JSON Schema 发布为 `plugins/model/scene.schema.json`。
- **格式内容**：`bowerbird: "scene"`、`version: 1`、可选 `name`、可选 `coordinates`（默认 `"gltf"`，沿用 LookDev 五种坐标系）、`items`（每项 `file`、可选 `name`/`position`/`rotation`（度）/`scale`/`clip`/`visible`）、可选 `cameras`。禁止场景嵌套场景；成员缺失、非模型或动作片段缺失时明确报错点出成员名与路径。
- **按成员匹配 `shading.rules`**：加载场景时给每个成员网格打上 `userData.bbAsset = { name, path, tags }`，`LookdevScene` 经 `StageLike.assetOf(mesh)` 按每个成员模型自身的属性匹配 `shading.rules`。
- **自动 `source` 关系与上游更新提醒**：`@bowerbird/plugin-sdk` 的 `ProbeResult` 新增可选 `relations?: ProbeRelation[]`（`{ type, path, role? }`），内核在 `applyProbe` 与 `pairPending` 中按库内规范路径配对关系并记录 `toHash`（当关系类型 `tracksVersion` 为真时）。场景探针上报指向每个成员模型的 `source` 关系，并在 `renderInputs` 中列出成员路径与 LookDev 文件：成员模型改动时自动触发 `stale-upstream` 与缩略图缓存失效。
- **查看器交互编辑**：选中场景成员挂载 three.js `TransformControls`（移动/旋转/缩放）并在侧栏提供数值编辑，保存写回 `*.scene.json`。

### 3. 命名镜头与 `bb render` 连续帧

- **镜头存储**：场景的命名镜头写在 `*.scene.json` 的 `"cameras"`（使用场景 `coordinates`）；单模型/动画的命名镜头写在 `.bmeta` 的 `fields["bowerbird-model"].cameras`（沿用 ADR-089 命名空间，使用 `gltf` 坐标）。查看器工具栏与「相机与展示」分区支持切换、保存、覆盖与删除；激活命名镜头时复用与 `bb render` 相同的 `buildThreeCamera` 矩阵，保证构图一致。
- **画幅自适应**：输出画幅变化时保持竖向 `fov`（透视）或竖向 `height`（正交）不变，水平视野按输出宽高比适配。
- **`bb render` / `bb_render`**：新增 `--param camera=<名>`（不做自动框满；不存在时列出已有镜头；与 `view` 或 `projection` 同时给报错），以及连续帧参数 `--param frames=<1..600> --param fps=<数>`（默认 12 fps，`FormatView.renderSequence` 在单次浏览器/WebGL 会话内完成多帧渲染，CLI 输出 `<base>-000.png` …，MCP 返回多张图片内容）。

## 替代方案与否决理由

- **在 `post` 下增加绑定画风的 `post.pixel`（「像素化分辨率」）特化开关**：把单一画风的语义硬编码进通用资产库的 Schema 与界面，违背 Bowerbird 只提供通用底层原语、不替单个游戏/画风定制特效的原则；提升为 LookDev 顶层的通用 `resolution`（`height` / `scale` + `filter: "linear" | "nearest"`）既与主流引擎渲染目标缩放一致，也能零耦合地支撑各类画风与目标设备预览。
- **用 `ProbeResult.references` 实现场景与成员模型的关系**：现有 `references` 仅生成不追踪版本的 `uses` 关系且禁止跨目录路径；在 SDK 增加通用的 `ProbeResult.relations` 可直接表达跨目录 `source` 追踪，并可供未来复合格式复用。
- **在 LookDev 里新建 `version: 2`**：会割裂现有 LookDev 资产，所有新增字段均为可选，直接扩展 v1 零迁移成本。
- **在着色文件里暴露内置全局名（如 `uTime` / `uDepth`）**：破坏 ADR-075「着色文件零 Bowerbird 标识、游戏引擎原样复用」的承诺，统一经 `inputs` 走 `entry` 参数传入。

## 兼容影响

- `@bowerbird/plugin-sdk`：`ProbeResult.relations`、`FormatView.renderSequence`。
- `@bowerbird/core`：`probe.rels_json` 列（幂等 `ALTER TABLE` 迁移）、`applyProbe` / `pairPending` 库路径关系配对。
- `@bowerbird/mcp`、`@bowerbird/cli`、`@bowerbird/web`：`render-page` 序列帧协议、`Renderer.renderSequence`、`renderFileName` / `sequenceFilePaths`。
- `@bowerbird/plugin-model`（`0.3.0`）：新增 `scene` 格式、`scene.schema.json`、`lookdev.schema.json` 扩展及查看器/出图实现。
- 文档同步：`docs/lookdev.md`、`docs/usage.md`、`.spec/knowledge/features/builtin-plugins.md`、`.spec/knowledge/features/plugin-system.md`。
