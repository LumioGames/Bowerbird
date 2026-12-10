---
status: in_progress
---

# 场景插件：物体挂组件、version 3、W2 查看器与新时间轴 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan wave by wave (hosts without subagents: its Inline Fallback section). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 场景从 `bowerbird.model` 拆成常开的内置插件 `bowerbird.scene`，文件改成物体树挂组件（version 3，旧版本照读、有升级动作），查看器改成 W2（画面最大，右边上大纲下细节，下面停靠的序列器式时间轴）。

**Architecture:** 三维底座抽成构建时共用的包 `@bowerbird/three-kit`，两个插件各自打包它；插件开发包加「插件自定义扩展点」和「声明只读别的插件的设置」两样通用能力；场景插件定义 `bowerbird.scene:components` 扩展点。场景的格式、运行时、服务端、界面都在 `plugins/scene`。

**Tech Stack:** TypeScript、three.js、React、vitest（node / jsdom）、Playwright、esbuild（`bowerbird-plugin-build`）、pnpm 单仓。

**设计依据（定稿）:** [`knowledge/features/scene-plugin.md`](../knowledge/features/scene-plugin.md)、[ADR-115](../decisions/ADR-115-scene-objects-with-components.md)、[ADR-116](../decisions/ADR-116-scene-plugin-and-component-extension-point.md)、[ADR-117](../decisions/ADR-117-scene-viewer-hierarchy-inspector-timeline.md)。挑定：版式 **W2（UE 式）**；时间轴 **A（序列器）＋ E 的「双击分镜放大到这一段」**，缩放画法照 F；插件分法 **甲**。卡里写「按设计」处以 scene-plugin.md 对应小节为准。方案图在 `~/Library/Application Support/Claude/side-session-notes/local_7cba0611-6239-4e2e-9219-dc4246ee6ad5/scene-options/W2-UE式.png`（版式）和 `.../timeline-options/A-序列器.png`、`F-放大以后.png`（时间轴）。

## Global Constraints

- Node `>=22.12`、pnpm 10；在笔记本上先 `export PATH=/opt/homebrew/opt/node@24/bin:$PATH`（默认 node v26 跑测试会坏）。
- 单测从仓根跑：`npx vitest run --project node <路径>`、`npx vitest run --project web <路径>`；在插件目录里跑找不到测试。
- 浏览器测试（`pnpm e2e`）不在笔记本上跑；需要时由主 loop 在 Mac mini 上跑。worker 只跑构建、类型检查和单测。
- 行为不倒退：version 1、2 场景的画面、`bb render` 的输出逐帧不变（同一份输入两次出图每一帧字节一致；序列里某一帧与单独渲染那一刻字节一致）。
- Bowerbird 只定结构，不管用途：不写任何画风或某个项目专属的处理。
- 插件只依赖插件开发包、`@bowerbird/schema` 和共用包（`@bowerbird/pipeline-kit`、新的 `@bowerbird/three-kit`）；内核不引用任何具体插件（`engineering.md`）。
- `plugins/*/src/web/` 下除各自的 `i18n.ts` 外不得出现中文字面量（`i18n.test.ts` 会查）；新文案进 `i18n.ts`，英文必须有、占位符一致，日韩可缺。服务端、命令行、MCP 的报错直接写中文句子，说出文件、字段和原因。
- 不改澄湖日记仓库（`/Users/lumio/Work/MiniGames/ClearwaterDays`）的任何文件，只读它当样例；不停、不重启 7420 端口的服务。
- 不推送、不合进 main；每卡在自己的分支上提交。
- 每卡交回：改动清单、跑过的命令和关键输出、已知缺口；完整报告写进派活时给的报告文件。

## 波次总览

| 波次 | 卡 | 模型 | 文件集（不重叠） |
|------|----|------|------------------|
| 0 | M0 `split` 拆出三维底座和场景插件，行为不变 | opus | `packages/three-kit/**`（新）、`plugins/model/**`、`plugins/scene/**`（新，除 `src/shared/v3/**`）、`packages/bowerbird/scripts/stage.mjs`、`vitest.config.ts`、`tsconfig*.json`（根）、`pnpm-lock.yaml`、`e2e/tests/b-scene-*.spec.ts`、`b-preview-look.spec.ts`（只改路径和导入）、`fixtures/scripts/**`（只改导入）、`tests/contract/scene-thumbnail-key.test.ts`、`packages/mcp/src/capabilities.ts`（只改提到场景插件的文字） |
| 0 | P1 `sdk` 插件自定义扩展点、声明读别的插件的设置 | sonnet | `packages/schema/**`、`packages/core/**`、`packages/server/**`、`packages/plugin-sdk/**`、`packages/web/src/plugins/**`、`packages/web/src/pages/settings/plugins.tsx`（+ i18n）、`.spec/knowledge/features/plugin-system.md` |
| 0 | F1 `format-v3` 物体树格式、组件声明、旧版本转换、回写 | sonnet | `plugins/scene/src/shared/v3/**`（新，纯 TS，只用相对导入） |
| 1 | T1 `workspace-ui` 大纲、细节、时间轴三个界面部件 | opus | `plugins/scene/src/web/workspace/**`（新）、`plugins/scene/src/web/i18n.ts`（只加 `ws.*` 键） |
| 1 | R1 `runtime-v3` 物体树的三维运行时、按时刻求值、合成画面、出图与缩略图 | opus | `plugins/scene/src/web/three/**`、`plugins/scene/src/web/lookdev/**`、`plugins/scene/src/shared/scene/compose*.ts`、`timeline*.ts`、`plugins/scene/src/web/render*.ts`、`thumbnail*.ts`、`scene-hover.ts` 及对应测试 |
| 1 | U1 `server-v3` 服务端读 version 3、关系、出图输入、组件扩展点、升级动作、设置 | sonnet | `plugins/scene/package.json`、`plugins/scene/src/server/**`、`plugins/scene/src/server.ts`、`plugins/scene/scene*.schema.json`、`plugins/scene/src/shared/read.ts`（只在需要时调整）、`docs/usage.md` 场景格式小节、`packages/mcp/src/capabilities.ts` 的场景说明 |
| 2 | V1 `viewer-w2` W2 查看器：画面、大纲、细节、时间轴联动，替换旧时间条 | opus | `plugins/scene/src/web/viewer/**`、`plugins/scene/src/web/index.tsx`、`plugins/scene/src/web/i18n.ts`（`sv.*`、`scene.*`）、`e2e/tests/b-scene-viewer.spec.ts`、`.spec/knowledge/features/builtin-plugins.md` |

依赖边：M0→T1、R1、U1、V1；P1→U1、V1（插件页、`settingsOf`）；F1→T1、R1、U1、V1；T1、R1→V1。M0 合入后由主 loop 写 `plugins/scene/src/shared/read.ts`（把 version 1、2 经旧解析器转成 version 3，见 F1「接口」），再扇出 wave 1。

**共同集成验收链**：全部合入后，主 loop 在笔记本上跑 `pnpm install && pnpm build && pnpm typecheck && pnpm test`；在 Mac mini 上跑 `pnpm e2e`（与 main 的基线比失败清单）；用澄湖日记 `share.scene.json` 的克隆副本（`cp -cR` 到 scratch，不碰原库）验收：升级前后 `bb render` 同几帧逐字节一致，W2 界面停在跟拍那段截图。

---

## M0 `split`：拆出 `@bowerbird/three-kit` 和 `bowerbird.scene`，行为一处不变

**目标**：现在场景的格式、服务端、查看器、时间条、出图、缩略图、悬停都在 `plugins/model` 里，和模型共用三维代码。拆成三处，**用户看到的行为、测试结果、`bb render` 输出都不变**：

1. `packages/three-kit`（`@bowerbird/three-kit`，`private: true`，tsc 构建到 `dist`，按子路径导出，例如 `@bowerbird/three-kit/web/three/load`、`@bowerbird/three-kit/shared/lookdev/format`）：模型和场景**都要用**的代码——读 glb、glTF、FBX，材质，包围盒，轨道相机，舞台，动作片段与配对、原地走，LookDev 的解析、空间、内置、运行时、着色、后期、数值，预览设定的取法，出图分帧，以及两个查看器共用的引擎和界面部件（工具栏、画面设定区、出图对话框、叠加层等，按实际共用情况定）。用 `git mv` 保留历史。
2. `plugins/scene`（`@bowerbird/plugin-scene`，`bowerbird.id = "bowerbird.scene"`，`displayName` 「3D 场景」，`version` `0.1.0`，常开的内置插件，构建脚本同模型插件）：**只有场景用**的代码——`shared/scene/*`、`server/scene.ts`、`scene.schema.json`、场景加载与摆姿势、场景画面合成、场景查看器（目前的行为：模型查看器里场景那一路，原样搬过来）、`SceneSection`、`Timebar`、`timebar-geometry`、`scene-view`、`scene-hover`、场景的出图与缩略图、i18n 里的场景键、所有场景测试。格式 `scene` 的清单项从模型插件搬到这里。
3. `plugins/model`：去掉 `scene` 格式和所有场景分支（`Viewer.tsx`、`engine.ts`、`stage.ts`、`render.ts`、`thumbnail.ts`、`GridCell.tsx`、`Panel.tsx`、`failure.ts`、`lookdev/catalog.ts` 的 `scene:` 预设、`lib/compare-modes.ts`、`lib/check.ts`、`index.tsx`、`server.ts`），`version` 升到 `0.4.0`（内核据此对场景重新识别）。描述里去掉「3D 场景」。

**要点**：
- 场景的服务端代码要读模型插件的预览设定（`server/render-inputs.ts` 现在用 `ctx.settings`）。P1 的 `ctx.settingsOf` 这一波还没有：先在场景插件里写一个 `readModelSettings(ctx)` 小函数，经 `ctx.library.root` 读 `.bowerbird/library.json` 的 `settings.plugins["bowerbird.model"]`，注释写明「P1 合入后换成 ctx.settingsOf」。网页侧现在用 `librarySettings(lib, 'bowerbird.model')`，照用。
- `index.tsx` 注册：模型插件只剩 `model`、`animation` 两种格式；场景插件注册 `scene`，`Viewer`、`Compare`、`GridCell`、出图函数照现在的行为接好。
- 打包：`packages/bowerbird/scripts/stage.mjs` 把 `plugins/scene` 加进分发插件清单；`three-kit` 被打进网页包，服务端若也用到就像 `pipeline-kit` 一样加进内部打包运行时。`vitest.config.ts` 加别名 `^@bowerbird/three-kit/(.*)$` → `packages/three-kit/src/$1`。
- 新文件夹 `plugins/scene/src/shared/v3/` 归 F1，M0 不要建、不要碰。
- e2e 里场景的测试只改导入路径和插件名，不改断言（`b-scene-viewer`、`b-scene-render`、`b-preview-look` 中的场景部分）。`fixtures/scripts` 生成场景样例的导入跟着改。
- `three` 的版本两个插件一致（同现在的版本号）。

**验收**：
- `pnpm install && pnpm build && pnpm typecheck` 通过；`pnpm test` 全绿，测试数不少于拆之前（拆前先记下 `npx vitest run --project node --project web` 的通过数）。
- `git grep -n "scene" plugins/model/src` 只剩与场景无关的词（例如 three.js 的 `THREE.Scene`），列在报告里逐条说明。
- 插件页（`/settings/plugins`）出现「3D 场景 bowerbird.scene 0.1.0」，「3D 模型」变成 0.4.0、格式标签里不再有 JSON。
- 用构建好的 `node packages/cli/dist/index.js render` 对 `fixtures` 生成的样例场景出 3 帧（`--params '{"frames":3}'` 或现有等价参数），与拆之前同一命令的输出逐字节相同（拆前先出一次存到 scratch）。

**规模**：大。

---

## P1 `sdk`：插件自定义扩展点、声明只读别的插件的设置

**目标**（按设计「插件怎么分」两条通用能力）：

1. 清单（`packages/schema/src/manifest.ts`）的 `bowerbird` 块加 `extensionPoints?: Array<{ id: string; description?: string }>`（`id` 小写字母、数字、连字符）；`contributes` 接受形如 `"<插件标识>:<扩展点>"` 的键，值是数组（元素是对象，内核不看里面的字段）。加 `reads?: { settings?: string[] }`（插件标识的列表）。现有固定扩展点不变；其余未知键照旧报错。
2. 插件宿主：收集每个启用插件对 `<定义者>:<扩展点>` 的贡献；定义者没启用或没声明这个扩展点时，贡献忽略，记一条调试日志，不报错。
3. 服务端插件上下文：`ctx.contributions(point: string): Array<{ plugin: string; items: unknown[] }>`——只能取自己声明的扩展点（否则抛错），按插件标识排序，含自己的贡献。`ctx.settingsOf(pluginId: string): Readonly<Record<string, unknown>>`——只读那个插件的资产库范围设置（没写的用它清单里的默认值），没在 `reads.settings` 里声明就抛错。
4. 网页：`defineWebPlugin({ contributes: { "<定义者>:<扩展点>": [...] } })` 可选，给网页侧的贡献（例如组件的检查器面板）。外壳 API 加 `shell.contributions(point)`（清单里的贡献，和服务端同形）、`shell.webContributions(point)`（网页模块里的贡献，`Array<{ plugin, items }>`）、`shell.settingsOf(lib, pluginId)`（只读，同上规则；沿用现有 `librarySettings` 的取数方式）。
5. 插件页（`packages/web/src/pages/settings/plugins.tsx`）每个插件一行多显示：它定义的扩展点、它往别人扩展点里加了什么（「→ bowerbird.scene:components · 2 项」）、「读取：<插件显示名> 的设置」。
6. `plugin-system.md`：「扩展点一览」后加「插件自定义的扩展点」一节，清单字段表加 `extensionPoints`、`reads`，服务端、网页接口各加一段；「待解决」里「插件之间是否需要依赖声明」改写成 ADR-116 的结论（不做硬依赖，用自定义扩展点和声明读设置）。

**接口（Produces，U1、V1 用）**：上面第 3、4 条的签名原样；`packages/plugin-sdk` 的类型导出 `ExtensionPointDecl`、`Contribution = { plugin: string; items: unknown[] }`。

**验收**：清单 schema、宿主、服务端上下文、网页 API 各有单测（定义者没启用、没声明 `reads` 时抛错、排序、默认值）；`pnpm --filter ./packages/** typecheck` 通过；现有插件测试不受影响。

**规模**：大。

---

## F1 `format-v3`：物体树格式、组件声明、旧版本转换、回写

**目标**：在 `plugins/scene/src/shared/v3/` 落成设计「场景文件 version 3」「旧版本与升级」的纯逻辑，**只用相对导入**（这一波场景插件的包还在 M0 手里搭），不依赖 three.js、不读文件。

文件与职责（名字可调，导出名照下面）：

- `types.ts`：`Vec3`、`SceneObject`、`ModelComponent`、`AnimatorComponent`、`CameraComponent`、`LightComponent`、`VolumeComponent`、`KeyTrackV3`、`ClipTrackV3`、`ShotV3`、`SceneDocV3`（字段见设计；关键帧、插值、动作片段字段与 version 2 相同，照 `plugins/model/src/shared/scene/format.ts` 现有类型抄过来并注明来源）。
- `components.ts`：`ValueKind = 'number' | 'vec3' | 'color' | 'boolean' | 'string'`；`ComponentDecl = { type: string; plugin: string; displayName: string; icon: string; fields: FieldSchema; animatable: Record<string, ValueKind> | 'lookdev-path'; requires?: string[] }`；`BUILTIN_COMPONENTS`（`model`、`animator`、`camera`、`light`、`volume`，`plugin: 'bowerbird.scene'`）；`TRANSFORM_PROPS`（`position: vec3`、`rotation: vec3`、`scale: number 或 vec3`、`visible: boolean`）；`FieldSchema` 是 JSON Schema 的子集（`type`、`enum`、`minimum`、`maximum`、`items`、`minItems`、`maxItems`、`properties`、`required`、`additionalProperties`、`pattern`、`oneOf` 只到这一层）和 `validateFields(schema, value, at): string[]`。`light` 的字段只查 `type` 在 LookDev 光的种类里（`environment`、`hemisphere`、`sun`、`point`、`spot`）且没写 `id`、`position`，其余合成时按 LookDev 规则查（R1、U1 的事）。
- `paths.ts`：`indexObjects(doc): SceneIndex`，`SceneIndex = { order: string[]; get(path): IndexedObject | undefined; resolve(ref: string): IndexedObject /* 抛 SceneFormatError，名字对应多个时列出路径 */; children(path): string[] }`，`IndexedObject = { path; name; parent: string | null; depth; object: SceneObject }`。
- `parse.ts`：`parseSceneV3(json: unknown, file: string, opts?: { components?: ComponentDecl[] }): SceneDocV3`，严格校验并按设计「报错」小节报中文错误（文件、物体路径、组件、字段）。未知组件类型：在 `opts.components` 里没有、又带 `:` 的，记进返回的 `notices`（不报错）；不带 `:` 的未知类型报错。全局画面最多一个；镜头上的画面不能再挂第二个；`animator` 要求同物体有 `model`；所有灯的名字全场景唯一；轨道的 `object`/`component`/`property` 合法且属性能打关键帧；同一属性一条轨道；分镜的 `camera` 指向有 `camera` 组件的物体；`defaults` 同 version 2 规则。返回 `{ doc, notices: string[] }`。
- `convert.ts`：`convertToV3(legacy: LegacySceneJson, version: 1 | 2): { doc: SceneDocV3; origins: Map<string, Origin> }`，输入是**已经被旧解析器校验过的** version 1 或 2 的 JSON；对照表按设计「旧版本与升级」（含分镜 `set` 的两种去处、「画面」「镜头」重名时加数字）。`Origin = { kind: 'item'; name } | { kind: 'camera'; name } | { kind: 'volume' } | { kind: 'light'; id } | { kind: 'group' }`。读旧格式字段时以 `plugins/model/src/shared/scene/format.ts`（M0 后在 `plugins/scene/src/shared/scene/format.ts`）为准，**只读不改**。
- `write.ts`：`serializeV3(doc): string`（两空格缩进、键顺序固定：`bowerbird, version, name, coordinates, defaults, objects, timeline`；物体内 `name, position, rotation, scale, visible, tags, components, children`）；`applyEdit(source: { json: unknown; version: 1 | 2 | 3; origins?: Map<string, Origin> }, edit: SceneEdit): { json: unknown; version: 1 | 2 | 3; upgraded: boolean }`，`SceneEdit` 至少有 `setTransform(path, {position?, rotation?, scale?})`、`setCamera(path, fields)`、`setDefaults({camera?, time?, lookdev?})`；旧版本写得下就改原 JSON（只动改到的字段，其余字节不变），写不下才转成 version 3 再改并 `upgraded: true`。
- `summary.ts`：`describeUpgrade(legacy, version): string[]`——升级动作预览用的中文逐条说明（「lookdev → 物体「画面」的 volume」「分镜「跟拍」的 set → 镜头/follow 上的 volume」……）。

**测试**（`plugins/scene/src/shared/v3/__tests__/`）：每条校验规则一条正例一条反例；转换对照表每一行；把仓库 `fixtures/scripts/lib/stage.mjs` 生成的样例和一份照 `share.scene.json` 结构手写的缩小样例（3 个镜头、分镜带 `set`、男孩有位置朝向和动作轨道）转成 version 3 再校验通过；`applyEdit` 在 version 2 上改变换不升级、字节只变那几处；在 version 2 上加子物体时升级。

**规模**：大。

---

## T1 `workspace-ui`：大纲、细节、时间轴三个界面部件

**目标**：按设计「查看器：层级、检查器、时间轴」和方案图 W2、A、F，做三个**只管显示和发事件**的 React 部件，放 `plugins/scene/src/web/workspace/`。不碰三维、不读文件；数据从属性进来，交互从回调出去。外观沿用外壳的 Tailwind 主题（看 `plugins/model/src/web/viewer/` 现有面板的写法）。

- `Outliner`：`{ doc: SceneDocV3; index: SceneIndex; selected: string | null; onSelect(path); decls: ComponentDecl[]; animated: Set<string>; lookLights?: Array<{ name: string; overridden: boolean }> }`。树（能折叠、能搜）、每行右边组件小图标、带轨道的打标记、底子来的灯显示在全局画面物体下标「来自画面设定」。
- `Details`：`{ path; object; decls; values: Record<string /*component*/, Record<string, unknown>>; driven(component, property): boolean; keyAt(component, property): boolean; lookBase?: Record<string, unknown>; editable: { transform: boolean }; onEditTransform(patch) }`。头部（勾选、图标、名字、路径、标签），一个组件一节（标出插件、能折叠、「⋯」菜单：复制值；画面的改动「还原到底子」先显示为禁用并提示第二期），被时间轴控制的值蓝底、菱形实心；画面的值显示底子值、改过的左边蓝线；字段按 `ComponentDecl.fields` 自动生成（数、三个数、颜色、开关、下拉、文件），没有 `fields` 的组件显示原样 JSON。
- `Timeline`：输入一个视图模型（由 T1 定义并导出 `buildTimelineModel(doc, index, decls, helpers)`，`helpers` 给每个时刻的值格式化）：`TimelineModel = { duration; fps; range?: [number, number]; shots: Array<{ name; camera; from; to; color }>; groups: Array<{ path; label; icon; rows: TimelineRow[] }> }`，`TimelineRow = { id; label; component?; property?; kind: 'keys' | 'clips'; keys?: number[]; clips?: Array<{ name; from; to; cycle?: number; detail: string }>; valueAt?(t): string }`。属性：`{ model; time; playing; onSeek(t); onPlay(); onPause(); onStep(±1 帧); selectedPath; onSelect(path); timeDisplay: 'seconds' | 'timecode' | 'frames'; wheel: 'scroll' | 'zoom'; height; onResize(h); folded; onFold(bool) }`。
  - 第一行固定「镜头切换」：色块写分镜名和镜头路径，当前这段描边；**双击一段放大到这一段**。
  - 按物体分组 → 组件 · 属性，能折叠；物体那一行合并显示所有关键帧；轨道头写名字、播放头处的值、条数。
  - 动作片段是有名字的块（「walk 循环 7.9 圈 · 每秒 12 个姿势 · 原地走 关」），每圈一条细分隔线。
  - 关键帧画法照 F：屏幕上近于 7 像素的并组；一组宽不到 16 像素画一个菱形；更宽画斜纹段写「逐帧 N 个」；放大到分得开时一个个画。把这套规则写成纯函数 `layoutKeys(times, view): Array<{ kind: 'key' | 'cluster' | 'run'; x; w?; count }>` 单独测。
  - 缩放：⌘/Ctrl＋滚轮或捏合（以指针处为中心）、滑条、「适合」、底部范围条（拖两头缩放、拖中间平移）；`wheel: 'zoom'` 时滚轮缩放、Shift＋滚轮平移；最大一帧 10 像素。刻度按缩放换（秒、半秒、帧）。
  - 播放头贯穿各轨道，头上「10.07 s · 604」（随 `timeDisplay`）；拖动擦洗、点刻度跳；←、→ 一帧，空格播放暂停（焦点在时间轴里时）。
  - `range` 以外画浅灰。播放条：到头、上一帧、播放、下一帧、到尾、循环，时间读数「10.07 s 第 604 / 1112 帧」。
  - 轨道区用 canvas（按设备像素比画清楚），轨道头用 DOM；一万个关键帧时拖动、缩放每帧绘制在 4 毫秒内（单测里量 `layoutKeys` + 画一帧的耗时，宽松上限）。
  - 根元素带 `data-scene-timeline`，并保留 `data-scene-time`（当前秒数，三位小数）给 e2e；行带 `data-track="<路径>/<组件>.<属性>"`，片段带 `data-clip`，分镜带 `data-shot`。
- 新文案加 `ws.*` 键到 `plugins/scene/src/web/i18n.ts`。

**接口**：Consumes F1 的 `SceneDocV3`、`SceneIndex`、`ComponentDecl`；Produces 上面三个部件、`buildTimelineModel`、`layoutKeys`，V1 原样用。

**验收**：jsdom 单测覆盖 `layoutKeys` 各情况、缩放与平移的换算、双击分镜的放大范围、键盘、`buildTimelineModel` 对缩小版 share 样例的输出（3 段分镜、男孩 3 条、follow 2 条，walk 7.9 圈）；三个部件各有渲染测试（选中、折叠、蓝底、蓝线）。

**规模**：大。

---

## R1 `runtime-v3`：物体树的三维运行时

**目标**：场景插件网页侧改成按 version 3 求值和画（version 1、2 经 `shared/read.ts` 转成 version 3 再进来）。从 M0 搬来的 `scene-load`、`scene-pose`、`scene-look`、`compose`、`timeline` 改成物体树：

- 一棵 `THREE.Object3D` 树对应物体树（每个物体一个节点，`userData.scenePath`），父子变换按文件；`model` 组件挂读进来的模型（沿用 three-kit 的读模型、按资产打 `bbAsset`）；`animator` 用现有的片段查找、配对、`sample`、`inPlace`（含 ADR 修正后的模型坐标扣法）；`camera` 物体按 `target` 或朝向；`light` 物体和全局画面底子的灯合成成最终的灯（按设计「画面」小节：同名子物体改底子灯、`visible: false` 关、别处的灯是新加的）。
- 求值：`evaluateScene(doc, index, t)` 给出每个物体的变换、每个组件每个能打关键帧的值、当前分镜和镜头、每个 animator 的片段时刻；优先级：关键帧 → 镜头上的画面 → 全局画面与灯物体 → 底子。
- 合成画面：`momentLook(doc, index, t, cameraPath | null, base)`：全局画面（底子＋`set`＋灯物体）再叠出画面的那个镜头上的画面；没有全局画面时以默认预览设定为底（同现在）。合成后按 LookDev 规则整份校验，报错指到物体路径和组件。
- 对外的门面（V1 用）：

```ts
export interface SceneRuntime {
  readonly doc: SceneDocV3
  readonly index: SceneIndex
  readonly sourceVersion: 1 | 2 | 3
  readonly root: THREE.Object3D
  objectOf(path: string): THREE.Object3D | undefined
  setTime(t: number): void
  readonly time: number
  shotAt(t: number): ShotV3 | null
  cameraAt(t: number): string | null          // 分镜的镜头，没有分镜时 defaults.camera
  valuesAt(t: number, path: string): Record<string, Record<string, unknown>>  // 组件 → 字段的有效值，含 'transform'
  driven(path: string, component: string, property: string): boolean
  keyAt(t: number, path: string, component: string, property: string): boolean
  look(t: number, cameraPath: string | null): ComposedLook
  lookLights(): Array<{ name: string; overridden: boolean }>
  dispose(): void
}
export function createSceneRuntime(source: { json: unknown; file: string }, deps: RuntimeDeps): Promise<SceneRuntime>
```

- 出图（`renderStream` 的场景一路）、缩略图、悬停播放改用 `SceneRuntime`；`bb render` 的参数和输出不变。

**接口**：Consumes F1、`shared/read.ts`、three-kit；Produces `SceneRuntime`、`createSceneRuntime`、`evaluateScene`、`momentLook`。

**验收**：`scene-pose`、`scene-compose`、`scene-timeline` 等现有测试改成喂 version 3（或经 read 转换的 version 2）后全过；新增：子物体跟父物体、镜头上的画面只在这个镜头生效、灯物体改底子灯与新加灯、优先级四层、version 2 与转换后的 version 3 在 10 个时刻的求值结果逐项相等；`render-plan`、缩略图键的契约测试不变。

**规模**：大。

---

## U1 `server-v3`：服务端、组件扩展点、升级动作、设置

**目标**：

- 清单（`plugins/scene/package.json` 的 `bowerbird`）：`extensionPoints: [{ id: 'components' }]`；`reads: { settings: ['bowerbird.model'] }`；`contributes.actions` 加 `upgrade`（「升级到 version 3」，只对 `scene` 格式、version 1、2 的资产）；`contributes.settings`：`timeDisplay`（`seconds` | `timecode` | `frames`，默认 `seconds`）、`wheel`（`scroll` | `zoom`，默认 `scroll`）、`timelinePanel`（`open` | `folded`，默认 `open`），三个都是本机范围；自带五种组件也写进 `contributes["bowerbird.scene:components"]`（字段 schema 放 `components/*.schema.json`），和第三方走同一条路。
- 服务端读场景：经 `shared/read.ts` 读任意版本；组件声明 = F1 的自带 + `ctx.contributions('components')`；校验错误和提醒照设计。`probe` 的技术信息：物体数、模型数、镜头数、坐标（i18n 键换成 `objects`、`models`、`cameras`、`coordinates`，旧键 `items` 留作读旧缓存）；`relations`：所有 `model.file`、`animator.clipFile`、全局和镜头上的 `volume.lookdev`、灯的 `hdr` 等文件；`renderInputs`：预览设定改用 `ctx.settingsOf('bowerbird.model')`（换掉 M0 的临时 `readModelSettings`）。
- 升级动作：参数 `{ confirm?: boolean }`；不带 `confirm` 时只返回每个文件 `describeUpgrade` 的逐条说明和升级后的完整 JSON（不写盘）；`confirm: true` 时写回（`serializeV3`），GUID、`.bmeta` 不动；已经是 version 3 的跳过并说明。网页「⋯」里和 `bb action bowerbird.scene:upgrade`、MCP 都能用（沿用动作扩展点现有的接法）。
- `scene.schema.json` 改成 version 3，旧的另存 `scene.v2.schema.json`、`scene.v1.schema.json`（如有）；`docs/usage.md` 的场景格式小节改写成 version 3 的写法和旧版本说明；`packages/mcp/src/capabilities.ts` 里给 Agent 的场景说明改成 version 3（`camera` 参数写路径）。

**接口**：Consumes P1（`ctx.contributions`、`ctx.settingsOf`）、F1、`shared/read.ts`；Produces 清单里的扩展点与设置（V1 读设置用）。

**验收**：服务端单测：读 version 1、2、3；未启用插件的组件只出提醒；`settingsOf` 取到模型插件的 `lookdevByFolder`；升级动作预览不写盘、确认后写、version 3 跳过；关系列表含镜头上的画面引用的 LookDev。

**规模**：大。

---

## V1 `viewer-w2`：W2 查看器

**目标**：场景的 `Viewer` 换成 W2：画面最大（左），右边一栏上「大纲」（T1 `Outliner`）下「细节」（T1 `Details`），下面停靠时间轴（T1 `Timeline`），时间轴不压画面，画面区按剩余空间显示（`defaults.size` 的画框照旧）。现有工具栏（全渲染、视图分屏、透视正交、框选、镜头下拉、出图）、临时切换与「存为场景默认」、网址参数（`camera`、`t`、`look`、`shot`）、出错不回退、自由镜头、`TransformControls` 都保留。

- 选中联动：点画面里的物体（射线拾取到 `userData.scenePath`；镜头和灯点它们的辅助图标）、点大纲、点时间轴轨道头，三处同时选中，细节跟着换。
- 编辑：没有轨道控制的物体、镜头的变换可以拖动或在细节里改，保存经 F1 的 `applyEdit`（旧版本写得下照原版本写，写不下升级并提示一次）。
- 时间轴读场景插件的设置 `timeDisplay`、`wheel`、`timelinePanel`（本机设置，沿用读自己设置的方式）；高度和折叠存本机（localStorage）。
- 删掉 `Timebar.tsx`、`timebar-geometry.ts` 和它们的测试；`SceneSection` 里和大纲、细节重复的东西去掉，剩下的（画面设定来源、临时状态）并进 W2 的位置。
- e2e：`b-scene-viewer.spec.ts` 改用新选择器（`[data-scene-timeline]`、`data-scene-time`、`data-shot`、`data-track`、大纲行、细节节），加：双击分镜放大后刻度变细、拖播放头 `data-scene-time` 跟着变、点大纲选中后细节标题是那个物体。
- `builtin-plugins.md`：「3D 模型」一节去掉场景，新增「3D 场景」一节描述新查看器。

**接口**：Consumes T1、R1、U1 设置、F1 `applyEdit`、three-kit 的查看器部件。

**验收**：jsdom 单测：联动（三处选中同一物体）、保存走 `applyEdit`；`pnpm --filter @bowerbird/plugin-scene build` 通过；（e2e 由主 loop 在 Mac mini 上跑）。

**规模**：大。
