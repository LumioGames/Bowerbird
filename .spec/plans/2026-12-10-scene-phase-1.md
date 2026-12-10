---
status: in_progress
---

# 3D 场景第一期「文件说了算」与默认预览设定 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan wave by wave (hosts without subagents: its Inline Fallback section). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一份 `*.scene.json`（version 2）装下整个镜头——成员、镜头、引用 LookDev 再改、时间轴与分镜——网页打开即所见、`bb render` 不给参数就按场景出图或整段出序列帧；各处按同一个顺序取默认预览设定。

**Architecture:** 纯逻辑放 `plugins/model/src/shared/`（格式校验、时间轴求值、画面设定合成、预览设定取法），服务端和网页共用；网页侧在 three.js 运行时把「某一时刻的场景状态」套到成员、镜头和 LookDev 上，查看器、缩略图、`bb render` 都走这一条路。`bb render` 改成整段在一个浏览器页面里逐帧交回、边画边写盘。

**Tech Stack:** TypeScript、three.js、React、vitest（node / jsdom 两个项目）、Playwright（e2e 与 `bb render`）、pnpm 单仓。

**设计依据:** [`knowledge/features/scenes.md`](../knowledge/features/scenes.md)、[ADR-113](../decisions/ADR-113-scene-is-a-complete-shot.md)、[ADR-114](../decisions/ADR-114-one-preview-look-everywhere.md)。本计划只拆活，不重述设计；卡里写「按设计」处以 scenes.md 对应小节为准。

## Global Constraints

- Node `>=22.12`、pnpm 10；在作者的笔记本上先 `export PATH=/opt/homebrew/opt/node@24/bin:$PATH`（默认 node v26 跑测试会坏）。
- 浏览器测试与性能基准在 Mac mini 上跑（`ssh -4 cui@192.168.1.100`，`~/bowerbird-test`），不在笔记本上跑 e2e。
- 收口命令：`pnpm install && pnpm build && pnpm test`、`pnpm e2e`、`/workflow:lint`（结构体检；本仓库实际用 `node <lumio 插件>/tools/spec-lint.mjs`）。
- Bowerbird 只定结构和规范，不管用途：不写任何画风或某个项目专属的处理（如像素网格对齐、某项目的灯光技巧）；见 ADR-113。
- `plugins/model/src/web/` 下除 `i18n.ts` 外不得出现中文字面量（`web/__tests__/i18n.test.ts` 会查）；新文案一律加进 `web/i18n.ts`，英文必须有、占位符与中文一致，日文、韩文可缺（回退英文）。
- 服务端（`server/`）、命令行、MCP 的报错与摘要直接写中文句子，沿用现有口吻：说出文件、字段和原因。
- 不改澄湖日记仓库的任何文件；不停、不重启作者开着的 7420 端口服务；不改那个库里的文件。
- 不推送、不开公开 PR，除非用户在对话里明说。
- 旧的 version 1 场景照常读，含义不变；version 1 文件出现新字段报「这是 version 2 的字段」。
- 同一份输入两次出图每一帧字节一致；序列里某一帧与单独渲染那一刻字节一致。

## 波次总览

| 波次 | 卡 | 规模 | 文件集（不重叠） |
|------|----|------|------------------|
| 0 契约 | C1 `formats-v2` | 大 | `shared/scene/format.ts`、`shared/scene/state.ts`、`shared/lookdev/format.ts`、两份 schema、`web/i18n.ts`、`web/failure.ts`、`web/lookdev/errors.ts`、`__tests__/scene-v2.test.ts`、`__tests__/lookdev.test.ts`、`docs/lookdev.md`、`docs/usage.md`（场景格式小节） |
| 0 契约 | C2 `sdk-contracts` | 小 | `packages/plugin-sdk/src/web/types.ts`、`packages/mcp/src/capabilities.ts`（只加类型）、`knowledge/features/plugin-system.md` |
| 0 契约 | C3 `model-settings-v2` | 大 | `plugins/model/package.json`、`web/settings.ts`、`shared/preview-look.ts`、`__tests__/preview-look.test.ts` |
| 1 | I1 `timeline-eval` | 大 | `shared/scene/timeline.ts`、`__tests__/scene-timeline.test.ts` |
| 1 | I2 `lookdev-compose` | 大 | `shared/scene/compose.ts`、`__tests__/scene-compose.test.ts` |
| 1 | I3 `shell-view-params` | 大 | `packages/web/src/plugins/shell-api.ts`、`packages/web/src/detail/*`、对应测试、`knowledge/features/web-shell.md` |
| 1 | I4 `render-stream` | 大 | `packages/web/src/render/render-page.ts`（+测试）、`packages/cli/src/render.ts`（+测试）、`packages/mcp/src/capabilities.ts`（render 能力）、`knowledge/features/api-and-agent.md` |
| 1 | I5 `lookdev-runtime` | 大 | `web/lookdev/runtime.ts`、`web/lookdev/values.ts`（新）、`web/lookdev/shading.ts`、`web/lookdev/post.ts`、`web/__tests__/lookdev-values.test.ts` |
| 1 | I6 `scene-runtime` | 大 | `web/three/scene-load.ts`、`web/three/scene-pose.ts`（新）、`web/three/stage.ts`、`web/__tests__/scene-pose.test.ts` |
| 1 | I7 `stage-fixture` | 大 | `fixtures/scripts/lib/stage.mjs`（新）、`fixtures/scripts/generate-stage.mjs`（新）、`fixtures/scripts/stage.test.ts`（新） |
| 2 | J1 `look-resolve-web` | 大 | `web/lookdev/catalog.ts`、`web/lookdev/store.ts`、`web/lookdev/preview-look.ts`（新）、`web/lookdev/scene-look.ts`（新）、`web/__tests__/preview-look-web.test.ts` |
| 2 | J2 `scene-server` | 大 | `server/scene.ts`、`server/render-inputs.ts`、`server.ts`、`__tests__/scene-server.test.ts`（新） |
| 3 | K1 `viewer-scene` | 大 | `web/viewer/*`、`web/i18n.ts`、`e2e/tests/b-scene-viewer.spec.ts`（新）、`knowledge/features/builtin-plugins.md` |
| 3 | K2 `render-scene` | 大 | `web/render.ts`、`web/render-plan.ts`（新）、`web/index.tsx`、`web/__tests__/render-plan.test.ts`、`e2e/tests/b-scene-render.spec.ts`（新）、`docs/usage.md`（出图小节） |
| 3 | K3 `preview-look-everywhere` | 大 | `web/thumbnail.ts`、`web/compare/common.tsx`、`web/__tests__/thumbnail-size.test.ts`（新）、`e2e/tests/b-preview-look.spec.ts`（新） |

（表里 `shared/`、`web/`、`server/`、`__tests__/` 都在 `plugins/model/src/` 下。）

依赖边：C1→I1、I2、I5、I6、I7、J2、K*；C2→I3、I4、K1、K2；C3→J1、J2、K3；I1→K1、K2、K3；I2→J1、J2；I3→K1；I4→K2；I5→J1、K1、K2、K3；I6→K1、K2、K3；I7→K1、K2、K3；J1→K1、K2、K3；J2→（无下游，收口时一起验）。

**共同集成验收链**（I5、I6、J1、K1、K2、K3 共享同一份「某一时刻的场景状态 → 画面」不变量）：全部合入后在 Mac mini 上跑 `pnpm build && pnpm e2e -- b-scene-viewer b-scene-render b-preview-look b-model`，见文末「整体验收」。

---

## C1 `formats-v2`：场景格式 version 2 与 LookDev 扩展（类型、校验、Schema、报错文案）

把 scenes.md「一份场景文件」到「分镜」、「阴影」的格式全部落成类型和严格校验；version 1 不变。同时加 LookDev 的两处扩展（光的 `shadow` 可写一组设置、后期步骤可选 `id`），以及第一期所有「非界面」报错文案。

### 涉及范围

- `plugins/model/src/shared/scene/format.ts`
- `plugins/model/src/shared/scene/state.ts`（新建，只有类型）
- `plugins/model/src/shared/lookdev/format.ts`
- `plugins/model/scene.schema.json`
- `plugins/model/lookdev.schema.json`
- `plugins/model/src/web/i18n.ts`
- `plugins/model/src/web/failure.ts`
- `plugins/model/src/web/lookdev/errors.ts`
- `plugins/model/src/__tests__/scene-v2.test.ts`（新建）
- `plugins/model/src/__tests__/lookdev.test.ts`
- `docs/lookdev.md`（阴影设置、后期步骤 `id`）
- `docs/usage.md`（只改「3D 场景文件」小节：version 2 字段一览与一个完整例子；出图小节归 K2）

### 验收标准

- [ ] `checkScene` 接受 `version: 1` 与 `2`，其他版本报 `version`（`supported: '1, 2'`）。
- [ ] version 1 文件里出现 `lookdev`、`defaults`、`timeline`、成员的 `tags` 或 `clipFile`，报 `v2Field`，`field` 指到那个字段（例：`items[3].tags`）。
- [ ] 原有 `__tests__/scene.test.ts` 不改一行全部通过（version 1 含义不变）。
- [ ] `lookdev` 写字符串等于 `{ base: 字符串, lights: [], set: {} }`；写对象时 `base` 必填；`lights` 每项是对象且有非空字符串 `id`；`set` 的键过 `parseSetPath`，值只能是数、布尔、数组（全是数）、`#RRGGBB`。
- [ ] `defaults`：`camera` 不在 `cameras` 里报 `unknownCamera`（`detail` 带 `camera` 和逗号连接的 `cameras`）；`range` 倒过来或超出 `[0, duration]` 报 `range`；`time` 不在 `range`（没写 `range` 时 `[0, duration]`）里报 `range`；没有 `timeline` 时写 `range` 报 `needsTimeline`；`size` 两个 1..8192 的整数。
- [ ] `timeline`：`duration` 必填且 > 0；`fps` 默认 30，范围 (0, 240]；`tracks`、`shots` 默认空数组。
- [ ] 关键帧轨道：`item`/`camera`/`lookdev` 三选一；`property` 合法（成员 `position|rotation|scale|visible`，镜头 `position|target|fov|height`，`lookdev` 轨道不写 `property`、写路径）；`fov` 用在正交镜头、`height` 用在透视镜头报 `cameraConflict`；`keys` 非空、`t` 严格递增（不递增报 `order`，`detail.prev` 是上一个 `t`）、都在 `[0, duration]`；`scale` 的值可写一个数，校验后变成 `[s, s, s]`；`visible` 的轨道或关键帧写了 `step` 以外的 `interp` 报 `interp`；`lookdev` 轨道各关键帧的值类型和形状一致。
- [ ] 动作轨道：每段 `clip` 必填、`from < to` 且在 `[0, duration]`、按 `from` 排好且不重叠（重叠报 `overlap`，`detail` 带 `other`、`from`、`to`）；`offset` 默认 0 且 ≥ 0；`speed` 默认 1 且 > 0；`loop` 默认 `true`；`sample` 可选且 > 0；`inPlace` 默认 `false`。
- [ ] 同一个东西的同一项有两条轨道报 `duplicateTrack`；成员既有 `clip` 又有动作轨道报 `clipAndActions`；轨道或分镜引用不存在的成员报 `unknownItem`，引用的名字对应两个以上成员报 `duplicateName`（`detail.items` 列出序号）；分镜的 `camera` 不存在报 `unknownCamera`。
- [ ] 分镜按 `from` 排好、不重叠，`set` 同 `lookdev.set` 的规则。
- [ ] LookDev：太阳、点光、聚光的 `shadow` 可写 `true`/`false` 或 `{ size?, extent?, center? }`；`size` 只能是 512、1024、2048、4096、8192（报 `enum`），默认 2048；`extent` > 0；`center` 三个数。解析后的文档 `shadow` 仍是布尔（写了对象就是 `true`），另有 `shadowMap: { size, extent?, center? }`（`shadow` 为 `false` 时也给默认 `{ size: 2048 }`），现有读 `shadow` 的代码不用改。
- [ ] LookDev 后期步骤可写可选的 `id`（非空字符串），重复报 `duplicateStepId`。
- [ ] `scene.schema.json` 同时描述 version 1 与 2（`oneOf`，按 `version` 分），`lookdev.schema.json` 加上两处扩展；沿用 `__tests__/scene.test.ts`「keeps scene.schema.json aligned with the checker」与 `__tests__/lookdev.test.ts`「the published JSON Schema」的对照做法，给 version 2 字段和两处 LookDev 扩展加同样的对照用例（新用例放 `__tests__/scene-v2.test.ts`，LookDev 的加在 `lookdev.test.ts` 那一组里）。
- [ ] `web/i18n.ts` 加下文「新文案」全部键（中文、英文）；`web/failure.ts` 的 `sceneReason` 和 `web/lookdev/errors.ts` 能把每个新错误码说成句子；`web/__tests__/i18n.test.ts` 通过。
- [ ] `pnpm --filter @bowerbird/plugin-model run typecheck` 干净；`npx vitest run --project node plugins/model` 与 `--project web plugins/model` 全过。

### 新文案（键 → 中文 / 英文）

场景格式（`failure.ts` 的 `sceneReason` 用）：

| 键 | 中文 | English |
|----|------|---------|
| `scene.err.v2Field` | 这是 version 2 的字段 {field}，把 version 改成 2 | This is a version 2 field ({field}); change version to 2 |
| `scene.err.duplicateName` | 名字「{name}」对应好几个成员（{items}），时间轴按名字找成员，请改成不同的名字 | The name "{name}" matches several items ({items}); the timeline finds items by name, so make the names unique |
| `scene.err.unknownItem` | 没有叫 {item} 的成员，有 {items} | No item named {item}; there are {items} |
| `scene.err.unknownCamera` | 没有叫 {camera} 的镜头，有 {cameras} | No camera named {camera}; there are {cameras} |
| `scene.err.order` | 要比上一个关键帧（{prev}）大 | Must be later than the previous key ({prev}) |
| `scene.err.overlap` | 和 {other} 重叠（{from}–{to} 秒） | Overlaps {other} ({from}–{to} s) |
| `scene.err.duplicateTrack` | 和 {other} 改的是同一项，一项只能有一条轨道 | Changes the same property as {other}; one track per property |
| `scene.err.clipAndActions` | 成员 {item} 有动作轨道，不能再写 clip，二选一 | Item {item} has an action track, so it cannot also have clip |
| `scene.err.setPath` | 路径写法不对：{reason} | Bad path: {reason} |
| `scene.err.interp` | visible 只能用 step | visible can only use step |
| `scene.err.needsTimeline` | 没有时间轴的场景不能写这一项 | Only a scene with a timeline can have this |
| `ld.err.duplicateStepId` | 后期步骤的 id「{id}」重复了 | Post step id "{id}" is used twice |

成员（I6 抛，`failure.ts` 说成句子；占位符同现有 `scene.err.member.*`：`{member}`、`{file}`、`{detail}`）：

| 键 | 中文 | English |
|----|------|---------|
| `scene.err.member.ambiguousClip` | 成员「{member}」（{file}）的动作在几份文件里都有：{detail}；用 clipFile 写明是哪一份 | Item "{member}" ({file}): the clip is in several files: {detail}; name one with clipFile |
| `scene.err.member.noClipFile` | 成员「{member}」的 clipFile {detail} 在资产库里找不到 | Item "{member}": clipFile {detail} is not in the library |
| `scene.err.member.noRootMotion` | 成员「{member}」（{file}）的动作 {detail} 里没有带位移的骨头，不能 inPlace | Item "{member}" ({file}): clip {detail} has no bone with a position track, so inPlace cannot apply |
| `scene.err.member.twoRoots` | 成员「{member}」（{file}）的动作 {detail} 里有两根一样靠近根的带位移骨头，不知道扣哪一根 | Item "{member}" ({file}): clip {detail} has two equally root-most bones with position tracks; inPlace cannot choose |

画面设定合成（I2 抛 `SceneLookError`，J1 用 `scene.err.doc` 包上文件和字段）：

| 键 | 中文 | English |
|----|------|---------|
| `scene.err.look.noBase` | 资产库里没有 {base} | {base} is not in the library |
| `scene.err.look.noLight` | 底子里没有叫 {id} 的光；新加一盏要写 type | The base has no light {id}; a new light needs a type |
| `scene.err.look.lightType` | 不能改光的 type（底子里是 {type}） | A light's type cannot change (the base has {type}) |
| `scene.err.look.noPath` | 底子 {base} 的 {path} 没有这一项 | The base {base} has nothing at {path} |
| `scene.err.look.valueType` | 要和底子里的一样是 {expected} | Must be {expected}, like the base |
| `scene.err.look.invalid` | 合成以后不符合 LookDev 的规则：{reason} | The combined look breaks a LookDev rule: {reason} |

出图（K2 用）与预览设定（J1 用）：

| 键 | 中文 | English |
|----|------|---------|
| `render.badRange` | 参数 range 只能是 all、default 或 <从>..<到>（秒） | The range parameter must be all, default or <from>..<to> (seconds) |
| `render.rangeOut` | 参数 range 超出时间轴（0 到 {duration} 秒） | The range parameter is outside the timeline (0 to {duration} s) |
| `render.noShot` | 没有叫 {shot} 的分镜，有 {shots} | No shot named {shot}; there are {shots} |
| `render.noShots` | 没有叫 {shot} 的分镜，这个场景没有分镜 | No shot named {shot}; this scene has no shots |
| `render.seqConflict` | 参数 frames 不能和 range、shot 同时给 | frames cannot be given together with range or shot |
| `render.tooManyFrames` | 一次最多 {max} 帧，这次要 {n} 帧 | At most {max} frames at a time; this asks for {n} |
| `render.noTimeline` | 这个场景没有时间轴，不能用参数 {name} | This scene has no timeline, so {name} cannot be used |
| `look.err.folderTwice` | 设置 lookdevByFolder 里文件夹 {folder} 写了两行 | Setting lookdevByFolder lists the folder {folder} twice |
| `render.sum.look` | 画面设定 {look}（场景改了 {n} 处） | Look {look} ({n} changes in the scene) |
| `render.sum.lookParam` | 用了参数 lookdev（{look}），场景的画面改动没有套用 | Used the lookdev parameter ({look}); the scene's look changes were not applied |
| `render.sum.frames` | {width}×{height}，{shots} 段分镜，{frames} 帧 | {width}×{height}, {shots} shots, {frames} frames |
| `render.sum.still` | {width}×{height}，第 {time} 秒 | {width}×{height} at {time} s |
| `render.warn.idleClips` | 成员 {item} 有动作 {clips}，但场景没让它动 | Item {item} has clips {clips}, but the scene does not play any |

### 依赖

无

### 接口

Produces（`shared/scene/format.ts`，新增与改动部分）：

```ts
export type SetValue = number | boolean | number[] | string // string: only #RRGGBB
export type SetPathSegment = { key: string } | { index: number }
/** `post.steps[1].params.x` → [{key:'post'},{key:'steps'},{index:1},{key:'params'},{key:'x'}]; throws SceneError(field, 'setPath', { reason }) */
export function parseSetPath(path: string, field: string): SetPathSegment[]

export interface SceneLookdev {
  /** As written: builtin:…, a library path (relative to the scene, or /-rooted), or <plugin id>:<name>. */
  base: string
  /** Patches and additions in file order, as written (shape-checked only; I2 checks them against the base). */
  lights: Array<Record<string, unknown> & { id: string }>
  set: Record<string, SetValue>
}
export interface SceneDefaults { camera: string | null; time: number; range: [number, number] | null; size: [number, number] | null }
export type Interp = 'step' | 'linear' | 'smooth'
export interface Key<V> { t: number; value: V; interp?: Interp }
export type ItemProperty = 'position' | 'rotation' | 'scale' | 'visible'
export type CameraProperty = 'position' | 'target' | 'fov' | 'height'
export interface ItemKeyTrack { kind: 'item'; item: string; property: ItemProperty; interp: Interp; keys: Array<Key<Vec3 | boolean>> }
export interface CameraKeyTrack { kind: 'camera'; camera: string; property: CameraProperty; interp: Interp; keys: Array<Key<Vec3 | number>> }
export interface LookdevKeyTrack { kind: 'lookdev'; path: string; interp: Interp; keys: Array<Key<SetValue>> }
export interface ActionSegment { clip: string; clipFile?: string; from: number; to: number; offset: number; speed: number; loop: boolean; sample?: number; inPlace: boolean }
export interface ActionTrack { kind: 'actions'; item: string; actions: ActionSegment[] }
export type Track = ItemKeyTrack | CameraKeyTrack | LookdevKeyTrack | ActionTrack
export interface Shot { name: string; camera: string; from: number; to: number; set: Record<string, SetValue> }
export interface Timeline { duration: number; fps: number; tracks: Track[]; shots: Shot[] }

export interface SceneItem { /* existing fields */ tags: string[]; clipFile?: string }
export interface SceneDoc {
  bowerbird: 'scene'; version: 1 | 2; name: string; coordinates: Coordinates
  items: SceneItem[]; cameras: Record<string, CameraDef>
  lookdev: SceneLookdev | null
  /** Always present; a v1 file gets { camera: null, time: 0, range: null, size: null }. */
  defaults: SceneDefaults
  timeline: Timeline | null
}
export type SceneErrorCode = /* existing */ | 'v2Field' | 'duplicateName' | 'unknownItem' | 'unknownCamera' | 'order'
  | 'overlap' | 'duplicateTrack' | 'clipAndActions' | 'setPath' | 'interp' | 'needsTimeline'
```

轨道的 `interp` 是归一后的默认值（没写时 `visible` 为 `step`，其余 `linear`）；关键帧上的 `interp` 原样保留（没写就没有）。

Produces（`shared/scene/state.ts`，只有类型）：

```ts
import type { Vec3 } from '../lookdev/format.js'
import type { CameraDef, SetValue } from './format.js'
export interface PoseState {
  clip: string
  clipFile: string | null
  /** Seconds into the clip before wrapping: the runtime wraps (loop) or clamps (not loop) against the clip's duration. */
  time: number
  loop: boolean
  inPlace: boolean
}
export interface ItemState {
  index: number          // into doc.items
  position: Vec3; rotation: Vec3; scale: Vec3   // scene coordinates, rotation in degrees
  visible: boolean
  pose: PoseState | null // null: rest pose
}
export interface SceneState {
  time: number
  items: ItemState[]                       // same order and length as doc.items
  cameras: Record<string, CameraDef>       // every named camera with its keys applied at `time`
  camera: string | null                    // active: the shot's camera, else defaults.camera, else null (free camera)
  shot: string | null
  /** Everything that overrides the base LookDev at `time`, merged: lookdev.set < shot.set < lookdev keys. */
  set: Record<string, SetValue>
}
```

Produces（`shared/lookdev/format.ts`）：

```ts
export interface ShadowMap { size: number; extent?: number; center?: Vec3 }
// SunLight, PointLight, SpotLight gain: shadowMap: ShadowMap   (shadow: boolean unchanged)
// every PostStep variant gains: id?: string
export type LookdevErrorCode = /* existing */ | 'duplicateStepId'
```

---

## C2 `sdk-contracts`：插件开发包与 MCP 的新接口（只加类型）

### 涉及范围

- `packages/plugin-sdk/src/web/types.ts`
- `packages/mcp/src/capabilities.ts`（只改类型声明，不改 `render` 能力的 `run`）
- `.spec/knowledge/features/plugin-system.md`（格式视图的 `renderStream`、外壳能力 `viewParams` 各一段）

### 验收标准

- [ ] 下文接口原样加入；全部是可选成员，现有插件与外壳不改也能编译：`pnpm -r run typecheck` 干净。
- [ ] `pnpm test` 中 `packages/plugin-sdk`、`packages/mcp`、`packages/web` 的既有测试全过。
- [ ] `plugin-system.md` 写明：`renderStream` 先交 `plan` 再逐帧交 `frame`，`frame` 的 Promise 落定前不画下一帧；`viewParams` 只在有网址的页面上有，渲染页和渲染工作者里为 `null`；外壳自己的键（`tab`）不能用。

### 依赖

无

### 接口

Produces（`packages/plugin-sdk/src/web/types.ts`）：

```ts
export interface RenderFrameInfo {
  /** Seconds on the asset's own clock (a scene's timeline time). */
  time: number
  shot?: string
  /** Camera name used for this frame; absent for an auto-framed view. */
  camera?: string
}
export interface RenderPlan { frames: number; width: number; height: number; fps: number | null }
export interface RenderSink {
  /** Once, before the first frame. */
  plan(plan: RenderPlan): Promise<void>
  /** Each frame in order as soon as it is drawn; resolves once the caller has stored it (back-pressure). */
  frame(png: Blob, info: RenderFrameInfo): Promise<void>
}
export interface RenderSummary {
  /** One or two lines for the command's text output. */
  lines: string[]
  /** What `--json` prints under `summary`. */
  data: Record<string, unknown>
  /** Worth a look but did not stop the render. */
  warnings: string[]
}
// RenderOptions gains:
//   /** false: the caller used its default size (no --size); the plugin may use the asset's own (a scene's defaults.size). */
//   sizeGiven?: boolean
// FormatView gains:
//   renderStream?(asset: AssetDetail, source: FileSource, options: RenderOptions, sink: RenderSink): Promise<RenderSummary>

export interface ViewParams {
  get(key: string): string | null
  /** Replace the given keys (null removes one) in the page address, without a new history entry. Throws on a key the shell owns (`tab`). */
  set(values: Record<string, string | null>): void
}
// ShellApi gains:
//   /** The viewer's state in the page address; null where there is no address (render page, workers, quick look). */
//   readonly viewParams?: ViewParams | null
```

Produces（`packages/mcp/src/capabilities.ts`）：

```ts
// RenderRequest gains: sizeGiven?: boolean
export interface StreamFrameInfo { index: number; time: number; shot?: string; camera?: string }
export interface StreamSink {
  plan(p: { frames: number; width: number; height: number; fps: number | null }): Promise<void>
  frame(png: Uint8Array, info: StreamFrameInfo): Promise<void>
}
export interface StreamResult { summary: { lines: string[]; data: Record<string, unknown>; warnings: string[] } | null }
export type StreamRenderer = (req: RenderRequest, sink: StreamSink) => Promise<StreamResult>
export type Renderer = ((req: RenderRequest) => Promise<Uint8Array>) & { renderSequence?: SequenceRenderer; renderStream?: StreamRenderer }
```

---

## C3 `model-settings-v2`：预览设定的两项新设置与统一取法

### 涉及范围

- `plugins/model/package.json`（`bowerbird.contributes.settings`）
- `plugins/model/src/web/settings.ts`
- `plugins/model/src/shared/preview-look.ts`（新建，纯函数，服务端和网页共用）
- `plugins/model/src/__tests__/preview-look.test.ts`（新建）

### 验收标准

- [ ] 清单加 `lookdevByFolder`（`type: array`，`items` 是 `{ folder: string, lookdev: string }` 的对象，title「按文件夹的预览设定」，`scope: library`）与 `thumbnails`（`enum: studio | preview | full`，`enumNames` 中文「内置工作室 / 预览设定（不画背景）/ 和查看器一样」，默认 `studio`，`scope: library`）；去掉 `thumbnailLookdev`（服务端按原样存、原样读回库里的设置值，旧库里的这个键仍读得到）。
- [ ] `thumbnailsSetting(values)`：`thumbnails` 是三者之一就用它；否则 `thumbnailLookdev === true` → `preview`；否则 `studio`。测试覆盖四种输入。
- [ ] `previewLookFor(assetPath, s)`：资产所在文件夹或最近的上级在 `lookdevByFolder` 里有一行就用它（最深的那一行），否则 `s.lookdev`，再否则 `builtin:studio`；返回 id（`builtin:…`、`lib:<路径>`、`<插件>:<名>`，经 `settingToId`）与来源。`folder` 两头的 `/` 忽略；`a/b` 不匹配 `a/bc/x.glb`。同一个文件夹写两行抛 `PreviewLookError('folderTwice', { folder })`。测试覆盖：根下文件、深一层与深两层的覆盖、前缀不误配、重复行。
- [ ] `web/settings.ts` 的 `ModelSettings` 去掉 `thumbnailLookdev`，加 `lookdevByFolder`、`thumbnails`；`loadSettings` 用上面两个函数读；`DEFAULT_SETTINGS` 相应更新；全仓 `thumbnailLookdev` 的读处（`web/thumbnail.ts`、`server/render-inputs.ts`）这张卡**不改**，由 K3、J2 改——为此 `ModelSettings` 暂留一个 `/** @deprecated K3 removes */ thumbnailLookdev: boolean`（等于 `thumbnails !== 'studio'`），K3 合入时删掉。
- [ ] 已知差异写进卡的交回物：旧库在设置页上「缩略图」显示默认值「内置工作室」，实际生效的是旧设置换算出的值，保存一次设置后两者一致。
- [ ] typecheck 干净，`npx vitest run --project node plugins/model/src/__tests__/preview-look.test.ts` 通过。

### 依赖

无

### 接口

Produces（`shared/preview-look.ts`）：

```ts
export type ThumbnailMode = 'studio' | 'preview' | 'full'
export type LookSource = 'scene' | 'folder' | 'library' | 'builtin'
export interface FolderLook { folder: string; lookdev: string }
export interface PreviewLookSettings { lookdev: string | null; lookdevByFolder: FolderLook[] }
export interface PreviewLook { id: string; source: LookSource; /** the matching folder when source is 'folder' */ folder?: string }
export class PreviewLookError extends Error { constructor(readonly code: 'folderTwice', readonly detail: { folder: string }) }
export function thumbnailsSetting(values: Record<string, unknown> | undefined): ThumbnailMode
export function folderLooks(values: Record<string, unknown> | undefined): FolderLook[] // drops malformed rows
export function previewLookFor(assetPath: string, s: PreviewLookSettings): PreviewLook // never 'scene': J1 puts the scene first
```

Produces（`web/settings.ts`）：

```ts
export interface ModelSettings {
  lookdev: string
  lookdevByFolder: FolderLook[]
  thumbnails: ThumbnailMode
  maxPixelRatio: number
  /** @deprecated K3 removes */ thumbnailLookdev: boolean
}
```

---

## I1 `timeline-eval`：时间轴求值（纯函数）

### 涉及范围

- `plugins/model/src/shared/scene/timeline.ts`（新建）
- `plugins/model/src/__tests__/scene-timeline.test.ts`（新建）

### 验收标准

- [ ] `evaluateScene(doc, t)` 返回 C1 的 `SceneState`，规则按 scenes.md「关键帧轨道」「动作轨道」「分镜」：
  - 第一帧之前取第一个值、最后一帧之后取最后一个值；有轨道的项不看文件里的静态值。
  - `step` 停在这一帧的值；`linear` 逐分量直线；`smooth` 逐分量单调三次（Fritsch–Carlson），曲线过每个关键帧、两帧之间不超出两帧的值。测试：三帧 `0→0, 1→10, 2→10` 在 `t=1.5` 时恰为 10、不超过 10；`0→0, 1→10, 2→0` 在 `t=0.5` 落在 (0, 10)。
  - 关键帧上的 `interp` 管它到下一帧这一段，否则用轨道的。
  - 朝向逐轴按度插值（350→10 得 180 在中点）；颜色字符串按 sRGB 数值逐通道插值，输出 `#rrggbb` 小写、四舍五入；数组逐分量；布尔只 `step`。
  - 镜头关键帧改 `cameras[名字]` 的对应字段；`camera` 取当前分镜的镜头（`from ≤ t < to`），不在任何分镜里用 `defaults.camera`；`shot` 同理。
  - `set` = `lookdev.set` ∪ 当前分镜的 `set` ∪ `lookdev` 关键帧轨道在 `t` 的值，后者覆盖前者。
  - 成员：v1 风格的 `clip` → `pose = { clip, clipFile: item.clipFile ?? null, time: t, loop: true, inPlace: false }`；动作轨道：落在哪段（`from ≤ t < to`，最后一段的 `to` 也算在内）就用哪段，片段时间 = `offset + (tq − from) × speed`，其中 `tq` 在有 `sample` 时是 `from + floor((t − from) × sample) / sample`，否则 `t`；不在任何一段里 `pose = null`。
- [ ] `itemPositionSamples(doc)`：每个成员一组位置——`defaults.time` 时的位置加上它 `position` 轨道每个关键帧的值（场景坐标），给 I6 算阴影范围。
- [ ] 求值与输入无关的状态不存在：同一 `(doc, t)` 两次调用结果深相等；函数不读时钟、不用随机数。
- [ ] 覆盖测试至少：三种插值、关键帧级 `interp`、两头取值、颜色、`visible`、分镜切镜头与空隙、`set` 优先级、动作分段与空隙、`sample` 量化、`offset`/`speed`、v1 文件（无时间轴）在任意 `t` 下成员姿态时间等于 `t`。
- [ ] `npx vitest run --project node plugins/model/src/__tests__/scene-timeline.test.ts` 通过，typecheck 干净。

### 依赖

C1

### 接口

Consumes：C1 的 `SceneDoc`、`Track` 各类型、`SceneState`、`ItemState`、`PoseState`、`SetValue`。

Produces：

```ts
export function evaluateScene(doc: SceneDoc, t: number): SceneState
export function itemPositionSamples(doc: SceneDoc): Vec3[][] // index = doc.items index
```

---

## I2 `lookdev-compose`：场景画面设定的合成（纯函数）

### 涉及范围

- `plugins/model/src/shared/scene/compose.ts`（新建）
- `plugins/model/src/__tests__/scene-compose.test.ts`（新建）

### 验收标准

- [ ] `composeLookdev(baseRaw, look, opts)` 按 scenes.md「画面设定」：先按 `id` 套 `lights`（对得上只改写出的字段；`enabled: false` 去掉这盏；改 `type` 抛 `lightType`；对不上且没写 `type` 抛 `noLight`；对不上且写全了就加在末尾），再套 `set`，最后用 `checkLookdev` 检查整份，失败抛 `invalid`，`reason` 是 LookDev 错误的字段与代码。
- [ ] 路径解析：光按 `id`（`lights.sun.direction`）、`post.steps` 与 `shading.rules` 按序号，后期步骤有 `id` 时 `post.steps.<id>` 也行；路径不存在抛 `noPath`；值的类型或数组长度和底子不同抛 `valueType`（`expected` 写 `number` / `boolean` / `number[3]` / `#RRGGBB`）。
- [ ] 坐标：场景里写的方向（`direction`）和位置（`position`，含新加的光和 `set` 到 `lights.*.direction|position` 的值）按场景的 `coordinates` 读，换成底子的 `coordinates`（用 `shared/lookdev/space.ts` 的 `toThreeDir`/`fromThreeDir`、`toThreePos`/`fromThreePos` 经 three 坐标中转）。测试：场景 `blender`、底子 `gltf`，`[0, 0, -1]`（Blender 朝下）合成后是 `[0, -1, 0]`。
- [ ] 抛出的 `SceneLookError` 的 `field` 指场景文件里的位置：`lookdev.lights[1]`、`lookdev.set["post.steps[1].params.pxEdgeDark"]`；由时间轴带来的值用 `opts.fieldOf(path)` 给的位置（K/J 卡传 `timeline.tracks[n]` 或 `timeline.shots[n].set[...]`）。
- [ ] 不改入参（深拷贝后改）；同一输入两次输出深相等。
- [ ] `sameShape(a, b)`：两份 LookDev 原始 JSON 除可 `set` 的值（数、布尔、数组、颜色）外完全一样时为 `true`，给 J1 判断能否只换数值不重建。
- [ ] 覆盖测试至少：只写底子、改一盏光的一个字段、关掉一盏、加一盏点光、按 `id` 和按序号 `set`、类型不符、路径不存在、坐标换算、合成后越界（例如 `strength: -1`）报 `invalid`。
- [ ] `npx vitest run --project node plugins/model/src/__tests__/scene-compose.test.ts` 通过，typecheck 干净。

### 依赖

C1

### 接口

Consumes：C1 的 `SceneLookdev`、`SetValue`、`parseSetPath`、`checkLookdev`、`Coordinates`。

Produces：

```ts
export type SceneLookErrorCode = 'noBase' | 'noLight' | 'lightType' | 'noPath' | 'valueType' | 'invalid'
export class SceneLookError extends Error {
  constructor(readonly field: string, readonly code: SceneLookErrorCode, readonly detail: Record<string, string | number>)
}
export interface ComposeOptions {
  sceneCoordinates: Coordinates
  /** Overrides beyond look.set (a SceneState.set), applied after look.set. */
  extraSet?: Record<string, SetValue>
  /** Where a path in extraSet comes from, for errors; default `lookdev.set["<path>"]`. */
  fieldOf?(path: string): string
  /** Name of the base for messages (its path or id). */
  baseName: string
}
export function composeLookdev(baseRaw: Record<string, unknown>, look: SceneLookdev, opts: ComposeOptions): Record<string, unknown>
export function sameShape(a: Record<string, unknown>, b: Record<string, unknown>): boolean
```

---

## I3 `shell-view-params`：外壳把查看器状态放进网址

### 涉及范围

- `packages/web/src/plugins/shell-api.ts`
- `packages/web/src/detail/DetailPage.tsx`、`packages/web/src/detail/ViewerHost.tsx`、`packages/web/src/detail/nav.ts`（只改需要的）
- `packages/web/src/detail/nav.test.ts`、`packages/web/src/detail/DetailPage.test.tsx`
- `.spec/knowledge/features/web-shell.md`（详情页网址一段）

### 验收标准

- [ ] 详情页给插件的 `shell.viewParams` 读写当前网址的查询参数；`set` 用 `history.replaceState` 语义（不加历史记录），不触发详情页重新加载资产或重挂查看器（测试：`set({ t: '3.2' })` 后查看器组件的挂载次数不变）。
- [ ] `set` 一个外壳自己用的键（`tab`）抛错；值为 `null` 删掉那个键；`tab` 等外壳参数原样保留。
- [ ] 空格预览、渲染页（`createShellApi` 用于 `/render` 时）、渲染工作者里 `viewParams` 为 `null`。
- [ ] 从网格双击进详情页时网址不带这些参数（场景默认）；在详情页刷新，插件读到的值与刷新前一致。
- [ ] `pnpm --filter @bowerbird/web test` 相关测试通过，typecheck 干净。

### 依赖

C2

### 接口

Consumes：C2 的 `ViewParams`、`ShellApi.viewParams`。

Produces：详情页内 `useShell().viewParams` 不为 `null`；其他地方为 `null`。

---

## I4 `render-stream`：整段在一个页面里出图，逐帧交回、边画边写盘

### 涉及范围

- `packages/web/src/render/render-page.ts`、`packages/web/src/render/render-page.test.ts`
- `packages/cli/src/render.ts`、`packages/cli/src/render.test.ts`
- `packages/mcp/src/capabilities.ts`（`render` 能力的 `run`、`sequenceFilePaths`）以及它的测试文件（`packages/mcp/src/*.test.ts` 里测 `render` 的那份）
- `.spec/knowledge/features/api-and-agent.md`（`bb render` 与 MCP `bb_render` 的行）

### 验收标准

- [ ] 渲染页：网址加 `sized=0|1`（`--size` 给没给），作为 `RenderOptions.sizeGiven` 交给插件。格式视图有 `renderStream` 就用它；否则单张用 `render`、序列用 `renderSequence`，并由渲染页代为发 `plan` 和逐帧。帧经 Playwright 的 `exposeBinding('__bowerbirdFrame', …)` 交回：`{ kind: 'plan', … }`、`{ kind: 'frame', index, png: <base64>, info }`、`{ kind: 'done', summary }`；每次调用等命令行写完才返回。错误仍走现有 `window.__bowerbirdRender` 的 `{ ok: false, code, message }`。
- [ ] 命令行：`createBrowserRenderer` 新增 `renderStream`，整段只开一个浏览器、一个页面（测试：注入新的 `launch` 缝，三帧的流里 `launch` 只被调用一次）。超时 `T` = `BOWERBIRD_RENDER_TIMEOUT`（默认 120 秒）：页面打开到 `plan` 用 `T`，之后每两帧之间各用 `T`；超时报「出图页没有交回第 N 帧：超时（T 秒）」。`plan.frames > 10000` 直接报 `render.tooManyFrames` 同义的中文句子并停。
- [ ] `render` 能力：有 `renderer.renderStream` 就一律走流（单张也是一帧的流），没有才走旧路；`--size` 没给时 `sizeGiven: false`、宽高仍传 1024；`frames` 校验改成 1..10000 的整数，`fps`、`time` 的校验移交插件（不再在 MCP 里查）。
- [ ] 写盘：单帧仍写 `<资产名>-<camera|view|render>.png`（`--out` 照旧）；多帧时每帧一到就写 `<名字>-<序号>.png`，序号位数取 3 与总帧数位数中大的；写完再写 `<名字>.frames.json`：`{ asset, width, height, fps, frames: [{ file, index, time, shot?, camera? }], summary }`（`file` 是相对 json 的文件名）。
- [ ] 输出：文本模式打印 `summary.lines`、`warnings`（每条前缀「提醒：」）和写出的位置（多帧时打印目录与帧数、frames.json 路径，不逐个列文件）；`--json` 给 `{ id, name, width, height, frames, fps, paths?, framesJson?, summary }`。
- [ ] MCP：`out` 参数对 MCP 也开放（本机路径）；帧数 ≤ 24 且没给 `out` 时直接交回图片；> 24 且没给 `out` 报「超过 24 帧要给 out（输出目录）」；给了 `out` 时写盘并交回路径与摘要，不交回图片。
- [ ] 既有 `render.test.ts`、`render-page.test.ts`、MCP 测试改到新行为后全过；新增用例覆盖：流的帧序号与文件名、frames.json 内容、10000 上限、超过 24 帧的 MCP 报错、单帧 `--out` 不变。
- [ ] `pnpm --filter @bowerbird/cli test`、`--filter @bowerbird/mcp test`、`--filter @bowerbird/web test` 相关文件通过，typecheck 干净。

### 依赖

C2

### 接口

Consumes：C2 的 `RenderSink`、`RenderPlan`、`RenderFrameInfo`、`RenderSummary`、`RenderOptions.sizeGiven`、`FormatView.renderStream`、`StreamSink`、`StreamRenderer`、`RenderRequest.sizeGiven`。

Produces：

```ts
// packages/web/src/render/render-page.ts
export interface RenderQuery { library: string; id: string; width: number; height: number; sized: boolean; params: Record<string, unknown> }
// packages/cli/src/render.ts
export interface BrowserRendererOptions { /* existing */ launch?: (executablePath: string, args: string[]) => Promise<import('playwright-core').Browser> }
// packages/mcp/src/capabilities.ts
export function sequenceFilePaths(basePath: string, count: number): string[] // unchanged signature
export function framesJsonPath(basePath: string): string // `<stem>.frames.json`
```

---

## I5 `lookdev-runtime`：阴影设置、固定阴影范围、只换数值不重建

### 涉及范围

- `plugins/model/src/web/lookdev/runtime.ts`
- `plugins/model/src/web/lookdev/values.ts`（新建：从 LookDev 文档取出「可以就地改的值」的纯函数）
- `plugins/model/src/web/lookdev/shading.ts`、`plugins/model/src/web/lookdev/post.ts`（只在要暴露「改参数值」的入口时改）
- `plugins/model/src/web/__tests__/lookdev-values.test.ts`（新建）

### 验收标准

- [ ] 阴影：投影的光按 `shadowMap.size` 设阴影图边长；写了 `extent`/`center` 时阴影范围固定在那（LookDev 坐标换成 three 坐标；`extent` 是半宽），不再跟着 `stage.focus` 走；没写时：调用过 `setShadowRegion(r)` 就固定在 `r`，否则同现在（跟着画面上的模型，半宽 = 半径 × 1.6）。
- [ ] `LookdevScene.applyValues(next)`：`next.raw` 与当前 `sameShape`（I2）时就地改光的颜色、强度、方向、位置、半径、角度，着色参数（含 `from` 绑定的重新取值）、后期参数、背景参数、曝光、内部分辨率（`resolution.height`/`scale`，换渲染目标尺寸），返回 `true`；不同就不改、返回 `false`（调用方重建）。不重新编译着色器（测试见下）。
- [ ] `values.ts` 的 `uniformValues(doc)` 把一份文档里所有着色、后期、背景参数展开成 `Map<string, ParamValue>`（键同 `set` 路径），`applyValues` 用它比对出要改的项；jsdom 测试覆盖：同形状两份文档只差一个参数时差异恰为那一项；`from` 参数跟着光的方向变。
- [ ] 现有查看器、缩略图、`bb render` 行为不变：`npx vitest run --project web plugins/model` 与 `--project node plugins/model` 全过；Mac mini 上 `pnpm e2e -- b-model b-model-anim` 与基线相同（基线失败项照旧，不新增失败）。
- [ ] typecheck 干净。

### 依赖

C1

### 接口

Consumes：C1 的 `ShadowMap`、`LookdevDoc`。形状是否相同由调用方 J1 用 I2 的 `sameShape` 判定后才调 `applyValues`；本卡的 `applyValues` 只再做一次廉价的结构检查（光的 id 与类型、着色规则的着色器、后期步骤类型、背景类型一致），不一致返回 `false`，不依赖 I2。

Produces：

```ts
// web/lookdev/runtime.ts (LookdevScene)
setShadowRegion(region: { center: THREE.Vector3; radius: number } | null): void
applyValues(next: Resolved): boolean
// web/lookdev/values.ts
export function uniformValues(doc: LookdevDoc): Map<string, ParamValue>
```

---

## I6 `scene-runtime`：把某一时刻的场景状态套到 three.js 上

### 涉及范围

- `plugins/model/src/web/three/scene-load.ts`
- `plugins/model/src/web/three/scene-pose.ts`（新建）
- `plugins/model/src/web/three/stage.ts`
- `plugins/model/src/web/__tests__/scene-pose.test.ts`（新建）

### 验收标准

- [ ] 加载：收集文档里用到的全部 `(成员, clip, clipFile)`（成员的 `clip` 与动作轨道每段），加载时一次备好对应的 `AnimationAction`。`clipFile` 相对场景文件或以 `/` 从库根算，库里没有抛 `SceneMemberError(…, 'noClipFile')`；没写 `clipFile` 时先找模型自己的片段，再找配对的动作文件（`web/anim/partners.ts` 现有的查找），在两份以上文件里都找到同名片段抛 `'ambiguousClip'`，`detail` 列出片段名和这些文件；找不到同现在 `'noClip'`。
- [ ] 标签：成员的 `tags` 和它在资产库里的标签合起来放进 `userData.bbAsset.tags`，着色规则按合起来的标签匹配（测试：规则 `{ match: { tag: '角色' } }` 只因场景标签就命中）。
- [ ] `applySceneState(loaded, state, coordinates)`：设每个成员的位置、朝向、缩放、显隐（沿用 `applyItemTransform`）；`pose` 为 `null` 时摆静止姿态；否则按片段时长把 `time` 循环（`loop`）或夹在两头，设到对应 `AnimationAction` 上并让混合器只求一次值（`action.time = τ; mixer.update(0)` 一类，不累计时间）。
- [ ] `inPlace`：找片段里最靠近根、带位移轨道的骨头（深度相同的有两根抛 `'twoRoots'`，没有抛 `'noRootMotion'`）；求出片段开头到结尾在它父节点空间的水平位移（x、z），在片段时间 τ 处从这根骨头的位置减去 `位移 × τ / 时长`，竖直分量不动。测试用 `fixtures/scripts/lib/rig.mjs` 的 `walk_off`（髋部 1 秒走 0.8 米）：`inPlace` 后髋部在 τ=0、0.5、1 的 x 都等于开头的 x，y 照原片段。
- [ ] 无状态：同一 `state` 套两次结果一样，先套 `t=5` 再套 `t=1` 与直接套 `t=1` 骨骼姿态相同（测试比较所有骨骼的局部矩阵）。
- [ ] `computeShadowRegion(loaded, samples, coordinates)`：各成员静止包围盒平移到 `samples[i]` 每个位置（场景坐标，换成 three 坐标）后的并集，取包围球；K 卡把它传给 `LookdevScene.setShadowRegion`。
- [ ] 加载结果记下每个用到的片段来自哪份文件：`loaded.clipSources`，没写 `clipFile`、从配对文件找到的标 `implicit: true`（给 K1 的「写明」提示用）。
- [ ] 旧路径不坏：`stage.poseScene(sec)` 改成内部调 `applySceneState(loaded, evaluate(sec))` 的等价实现前，不改它的对外行为——version 1 场景在查看器和 `bb render` 下与改前一致（`npx vitest run --project web plugins/model` 全过，Mac mini `pnpm e2e -- b-model-anim` 与基线相同）。
- [ ] typecheck 干净。

### 依赖

C1

### 接口

Consumes：C1 的 `SceneDoc`、`SceneState`、`ItemState`、`PoseState`、`Vec3`、`Coordinates`；现有 `LoadedScene`、`LoadedSceneItem`、`applyItemTransform`。

Produces：

```ts
// web/three/scene-load.ts
export type SceneMemberErrorCode = 'missing' | 'nestedScene' | 'notModel' | 'noClip' | 'noShell' | 'load'
  | 'ambiguousClip' | 'noClipFile' | 'noRootMotion' | 'twoRoots'
// web/three/scene-pose.ts
export function applySceneState(loaded: LoadedScene, state: SceneState, coordinates: Coordinates): void
export function computeShadowRegion(loaded: LoadedScene, samples: Vec3[][], coordinates: Coordinates): { center: THREE.Vector3; radius: number }
// LoadedScene gains:
//   clipSources: Array<{ item: number; clip: string; file: string; implicit: boolean }>
```

---

## I7 `stage-fixture`：第一期的样例场景（替代「分享视频」的同款写法）

不复制澄湖日记的任何文件；用仓里已有的模型生成器做一个同结构的样例：一个人沿路线走、镜头跟拍、三段分镜，外加一份 version 1 场景和共享同一底子的两份场景（只一份改了太阳方向）。

### 涉及范围

- `fixtures/scripts/lib/stage.mjs`（新建）
- `fixtures/scripts/generate-stage.mjs`（新建，用法同 `generate-rig.mjs`：`node fixtures/scripts/generate-stage.mjs <dir>`，写 `<dir>/rig/…` 与 `<dir>/stage/…`）
- `fixtures/scripts/stage.test.ts`（新建）

### 验收标准

- [ ] `stageFiles()` 返回 `Map<库内路径, 字节>`，包含 `rigFiles()` 的全部文件，以及：
  - `stage/props/crate.glb`（`models.mjs` 的 `buildChest({ name: 'crate' })` 经 `writeGlb`）。
  - `stage/looks/dusk.lookdev.json`：`space: linear`、`coordinates: gltf`、一盏 `id: sun` 的太阳（`shadow: { size: 4096 }`）、一盏 `hemisphere`、`shading.default` 用 `pbr`、`post.steps` 带一个 `id: grade` 的 `color` 步骤、`resolution: { height: 240, filter: nearest }`。
  - `stage/route.scene.json`（version 2）：成员 `walker`（`/rig/puppet.glb`，`tags: ["角色"]`）与两个 `crate`（名字 `crate-a`、`crate-b`）；镜头 `wide`、`follow`、`dock`；`lookdev: { base: "looks/dusk.lookdev.json", lights: [{ id: "sun", direction: [-0.4, -1, 0.3] }], set: { "post.steps.grade.saturation": 1.1 } }`（`color` 步骤的字段是 `enabled`、`contrast`、`saturation`，直接挂在步骤上）；`defaults: { camera: "wide", time: 0, range: [0, 6], size: [640, 360] }`；`timeline: { duration: 6, fps: 12, tracks: [walker 的 position 三个关键帧（smooth）, walker 的 rotation 两个关键帧, follow 镜头的 position 与 target 各两帧, walker 的动作轨道 { clip: "walk_off", from: 0, to: 6, loop: true, inPlace: true, sample: 12 }], shots: [开场 0–2 wide, 跟拍 2–4.5 follow（set 把 resolution.height 改成 180）, 码头 4.5–6 dock] }`。
  - `stage/still.scene.json`（version 1）：`walker` 加一个 `crate`、一个镜头 `main`。
  - `stage/twin-a.scene.json` 与 `stage/twin-b.scene.json`（version 2）：同样的成员、镜头 `main` 与 `side`、`defaults.camera: "main"`、同一底子 `looks/dusk.lookdev.json`；只有 a 写 `lookdev.lights: [{ id: "sun", direction: [0.8, -0.5, 0] }]`。
- [ ] `stage.test.ts`：每份 `*.scene.json` 过 `checkScene`，每份 `*.lookdev.json` 过 `checkLookdev`；`route.scene.json` 用到了 C1 的全部轨道种类与 `shots`。
- [ ] `npx vitest run --project node fixtures/scripts/stage.test.ts` 通过。

### 依赖

C1

### 接口

Produces：

```js
// fixtures/scripts/lib/stage.mjs
export function stageFiles(): Map<string, Uint8Array>
// fixtures/scripts/generate-stage.mjs
export function writeStage(dir: string): string[] // library-relative paths written
```

---

## J1 `look-resolve-web`：网页侧「这个资产用哪份画面设定」与场景设定随时间变

### 涉及范围

- `plugins/model/src/web/lookdev/catalog.ts`
- `plugins/model/src/web/lookdev/store.ts`
- `plugins/model/src/web/lookdev/preview-look.ts`（新建）
- `plugins/model/src/web/lookdev/scene-look.ts`（新建）
- `plugins/model/src/web/__tests__/preview-look-web.test.ts`（新建）

### 验收标准

- [ ] 新的预设 id `scene:<场景路径>`：`resolveLookdev` 读场景文件，按 `lookdev.base` 取底子（相对路径换成 `lib:`），用 I2 合成（`extraSet` 为空），`watched` 含场景、底子和底子用到的文件；场景没写 `lookdev` 时不该用 `scene:` id（调用方先经 `previewLook` 判断），误用抛普通 `Error`。错误用 `scene.err.doc` 包上场景文件和字段（I2 的 `field`，或 C1 的场景错误）。
- [ ] `previewLook(shell, asset)`：场景且写了 `lookdev` → `{ id: 'scene:<path>', source: 'scene' }`；否则 C3 的 `previewLookFor(asset.path, settings)`；返回 `{ id, source, folder? }`。`lookdevByFolder` 重复行时抛出，界面用 `look.err.folderTwice` 说。
- [ ] `SceneLook`（`scene-look.ts`）：持有底子、场景文档与当前 `LookdevScene`；`at(state)` 用 `state.set` 合成，和上一次 `sameShape` 时调 I5 的 `applyValues`，否则重建并返回新的 `LookdevScene`；同一 `state.set` 不重复合成（缓存上次的 `set` 的 JSON 串）。
- [ ] jsdom 测试：用假 shell（照 `web/__tests__/lib.test.ts` 里已有假 shell 的写法）覆盖：场景引用相对路径底子、底子不存在报 `noBase`、文件夹设定命中、全库默认、内置兜底、`SceneLook.at` 在只改数值时不重建（构造次数不变）。
- [ ] typecheck 干净，`npx vitest run --project web plugins/model` 全过。

### 依赖

C1、C3、I2、I5

### 接口

Consumes：C1 `SceneDoc`、`SceneState`；C3 `previewLookFor`、`PreviewLook`、`LookSource`；I2 `composeLookdev`、`sameShape`、`SceneLookError`；I5 `LookdevScene.applyValues`、`setShadowRegion`。

Produces：

```ts
// web/lookdev/preview-look.ts
export interface AssetLook { id: string; source: LookSource; folder?: string }
export function previewLook(shell: Shell, asset: Pick<AssetDetail, 'path' | 'format'>, signal?: AbortSignal): Promise<AssetLook>
// web/lookdev/scene-look.ts
export class SceneLook {
  static create(args: { hub: RenderHub; stage: StageLike; shell: Shell; scenePath: string; doc: SceneDoc; asset: AssetInfo; signal?: AbortSignal }): Promise<SceneLook>
  /** The LookDev for this moment: the same object when only values changed, a new one after a rebuild. */
  at(state: SceneState): Promise<LookdevScene>
  readonly look: LookdevScene
  dispose(): void
}
```

---

## J2 `scene-server`：探针、关系、摘要文字与缓存键

### 涉及范围

- `plugins/model/src/server/scene.ts`
- `plugins/model/src/server/render-inputs.ts`
- `plugins/model/src/server.ts`（模型、动画格式的 `renderInputs` 按资产取预览设定）
- `plugins/model/src/__tests__/scene-server.test.ts`（新建）

### 验收标准

- [ ] 关系按 scenes.md「关系与提醒」表：成员（role = 成员名）、`lookdev.base` 是库里的文件时（role `画面设定`）、合成后的设定用到的着色文件、贴图、HDR、调色表（role `画面设定用到的文件`，经 I2 合成后用 `referencedFiles` 取）、`clipFile` 与动作轨道里写明的文件（role `动作 <成员名>`）；同一路径只记一条，保留第一个 role。
- [ ] 探针能查的在扫描时报：格式与字段错误（同现在的报法）、引用的成员、底子、`clipFile` 在库里不存在（每个一条，说出场景文件、字段和路径）。
- [ ] 摘要文字（`sceneSummaryText`）加：画面设定（底子和改了几处）、默认镜头与时刻、时间轴时长与 fps、分镜名单、每个成员的动作。
- [ ] `tech` 加 `duration`、`shots`（数目）；`analysis` 加 `lookdev`（底子）、`defaults`、`timeline`（时长、fps、分镜名、轨道数）。
- [ ] 缓存键（`renderInputs`）：场景 = 成员 + 写明的动作文件 + 它的画面设定（写了 `lookdev` 就是底子与合成后用到的文件；没写就是按 C3 取到的预览设定及其文件）+ `thumbnails` 的值；模型和动画 = 按 C3 `previewLookFor(资产路径)` 取到的那份及其文件 + `thumbnails` 的值；`thumbnails` 为 `studio` 且不是带 `lookdev` 的场景时同现在（只依赖内置）。`server/render-inputs.ts` 不再读 `thumbnailLookdev`。
- [ ] 测试覆盖：关系四类与去重、底子缺失的完整性问题、文件夹设定改变时模型的缓存键改变而别的文件夹的不变、场景改了 `lookdev.lights` 时缓存键改变、version 1 场景的关系与改前相同。
- [ ] `npx vitest run --project node plugins/model` 全过，typecheck 干净。

### 依赖

C1、C3、I2

### 接口

Consumes：C1 格式、C3 `previewLookFor`、`thumbnailsSetting`、`folderLooks`，I2 `composeLookdev`。

Produces：

```ts
export function sceneProbeResult(scenePath: string, doc: SceneDoc, baseRaw: Record<string, unknown> | null): ProbeResult
export function sceneReferences(scenePath: string, doc: SceneDoc, baseRaw: Record<string, unknown> | null): Array<{ path: string; role: string; field: string }>
export async function renderInputs(ctx: Pick<PluginContext, 'settings' | 'library'>, assetPath: string): Promise<RenderInput[]>
```

---

## K1 `viewer-scene`：查看器与空格预览「打开即所见」

### 涉及范围

- `plugins/model/src/web/viewer/Viewer.tsx`、`engine.ts`、`SceneSection.tsx`、`LookdevSection.tsx`、`Panel.tsx`
- `plugins/model/src/web/viewer/Timebar.tsx`（新建）
- `plugins/model/src/web/viewer/LookSource.tsx`（新建：设定名与来源、「临时」、「设为默认 ▾」）
- `plugins/model/src/web/i18n.ts`（界面文案）
- `e2e/tests/b-scene-viewer.spec.ts`（新建）
- `.spec/knowledge/features/builtin-plugins.md`（「3D 模型」里场景一段指向 scenes.md）

### 验收标准

- [ ] 打开：场景按 J1 的设定、`defaults.camera`、`defaults.time` 显示；有时间轴或带动作的成员时从 `defaults.time` 起循环播放 `defaults.range`（实时钟，帧步进按 `timeline.fps`）；每帧 `evaluateScene` → `applySceneState` → `SceneLook.at`；阴影范围用 `computeShadowRegion(loaded, itemPositionSamples(doc), doc.coordinates)` 一次定下。
- [ ] 分镜：播放到哪段用哪段的镜头；手动换镜头或拖动自由镜头后不再跟着切，直到点「回到场景默认」。
- [ ] 时间条（`Timebar.tsx`）：时间轴刻度、分镜色块（点一段只循环那一段）、各轨道关键帧位置（只读）、当前时刻；根元素带 `data-scene-time`（当前秒，保留三位小数）供测试读。
- [ ] 临时切换：换设定、换镜头、自由镜头、拖时间，显示「临时：…（场景默认：…）」与「回到场景默认」「存为场景默认」；保存只写变了的项（`lookdev.base`、`defaults.camera`、`defaults.time`），自由镜头先要求命名存成镜头；换底子后 `lights`、`set` 对不上时不保存并列出对不上的项；原来是 version 1 且没加新字段时仍写 1，加了就写 2。
- [ ] 网址：经 `shell.viewParams` 读写 `camera`、`t`、`look`、`shot`；场景默认 = 不带这些参数；刷新、发链接打开同一画面。单个模型也认 `camera`、`look`、`t`。
- [ ] 画框：写了 `defaults.size` 时按它的宽高比显示、外面留黑边；「查看选项」里可关。
- [ ] 来源与设为默认（单个模型、动画、场景都有）：环境一节和空格预览标题栏显示设定名与来源（「场景自带」「文件夹 <路径>」「全库默认」「内置」「临时」）；「设为默认 ▾」三项：这个场景（同「存为场景默认」，非场景时不显示）、这个文件夹（写 `lookdevByFolder`，已有该文件夹那一行就改那一行）、全库（写 `lookdev`）；后两项菜单里写明「改的是资产库设置，所有人都会变」。
- [ ] 隐式动作：`loaded.clipSources` 里 `implicit` 的片段，「场景」分区提示「动作 <片段> 来自 <文件>，写明以后它更新时会提醒」，点一下把 `clipFile` 写进对应成员或动作段（同「存为场景默认」的只写改动的规则）。
- [ ] 低分辨率：设定带 `resolution` 时查看器与空格预览按内部分辨率画；画布容器带 `data-internal-height`（当前内部高度，像素）供测试读。
- [ ] 出错不回退：场景、底子、成员、动作出错时显示错在哪个文件、字段或成员，不画默认画面；打开后文件改坏时保留上一次能用的画面并显示错误。
- [ ] 空格预览与完整查看器画面一致（同一套代码）；空格预览不写网址（`viewParams` 为 `null`）。
- [ ] e2e（`b-scene-viewer.spec.ts`，`startBB({ library: 'empty' })` 后 `writeStage(bb.root)`、`waitReady`）：
  1. 双击 `stage/route.scene.json`：来源显示「场景自带」、镜头选单当前是 `wide`、`data-scene-time` 在 1 秒内增加；刷新后仍是 `wide` 且时间在走。
  2. 换到 `follow`、拖到 3 秒：网址带 `camera=follow&t=3`；刷新后仍是 `follow`、时刻 3；点「回到场景默认」后网址不带这些参数。
  3. 打开 `stage/still.scene.json`（version 1）能显示、镜头 `main` 可选。
  4. 在 `stage/twin-b.scene.json` 换到镜头 `side` 再「存为场景默认」：文件里只有 `defaults.camera` 变成 `side`，其余字段不变（读文件、解析后比较）。
  5. 把 `lookdev.base` 改成不存在的路径：显示「…的 lookdev.base：资产库里没有…」，画布不画默认画面。
  6. `stage/route.scene.json` 拖到 1 秒（开场）时 `data-internal-height` 为 240，拖到 3 秒（跟拍，分镜 `set` 改成 180）时为 180。
- [ ] Mac mini：`pnpm e2e -- b-scene-viewer b-model b-model-anim` 新测全过、旧测与基线相同；`npx vitest run --project web plugins/model` 全过；typecheck 干净。

### 依赖

C1、C2、I1、I3、I5、I6、I7、J1

### 接口

Consumes：I1 `evaluateScene`、`itemPositionSamples`；I3 `shell.viewParams`；I5 `setShadowRegion`；I6 `applySceneState`、`computeShadowRegion`；J1 `previewLook`、`SceneLook`；C3 `ModelSettings`；I7 `writeStage`。

Produces：无下游接口。

---

## K2 `render-scene`：`bb render` 按场景出图与出序列

### 涉及范围

- `plugins/model/src/web/render.ts`
- `plugins/model/src/web/render-plan.ts`（新建，纯函数）
- `plugins/model/src/web/index.tsx`（三个格式视图注册 `renderStream`）
- `plugins/model/src/web/__tests__/render-plan.test.ts`（新建）
- `e2e/tests/b-scene-render.spec.ts`（新建）
- `docs/usage.md`（出图小节：场景默认、`range`/`shot`/`frames`、文件名与 frames.json、摘要、MCP 24 张上限）

### 验收标准

- [ ] `planFrames(doc, params)`（纯函数）：`frames` 与 `range`/`shot` 同给报 `render.seqConflict`；没有时间轴时用 `range`/`shot` 报 `render.noTimeline`；`range` 为 `all` → `[0, duration]`，`default` → `defaults.range ?? [0, duration]`，`a..b` → 数值，写法不对报 `render.badRange`，超出报 `render.rangeOut`；`shot` 是名字或名字数组，按给的顺序接起来，不存在报 `render.noShot`/`render.noShots`；`fps` 默认时间轴的 `fps`，没有时间轴时 12；每段 `[a, b)` 的帧数 = `max(1, ceil((b − a) × fps − 1e-6))`，时刻 = `a + i / fps`（不累加）；总帧数 > 10000 报 `render.tooManyFrames`；什么都没给 → 单帧，时刻 = `time` 参数或 `defaults.time`。返回 `Array<{ time: number; shot: string | null }>`。测试覆盖以上每条。
- [ ] `renderStream` 对场景：先 `planFrames`，再 `sink.plan({ frames, width, height, fps })`；画面设定按 J1（给了 `lookdev` 参数就整份换成那份，场景的 `lookdev` 改动不套，摘要里写「用了参数 lookdev，场景的画面改动没有套用」）；镜头每帧取 `state.camera`（给了 `camera` 参数就全程用它，不跟分镜切；仍不能和 `view`/`projection` 同给）；尺寸 `sizeGiven` 为假时用 `defaults.size`（没有就 1024×1024）；阴影范围整段固定；每帧 `evaluateScene` → `applySceneState` → `SceneLook.at` → 画 → `sink.frame`，等它返回再画下一帧。
- [ ] 单个模型和动画也实现 `renderStream`（单帧或 `frames` 序列，行为与现在 `render`/`renderSequence` 一致），`render`/`renderSequence` 保留给旧调用方。
- [ ] 摘要：`lines` 一两行（设定名与场景改了几处、尺寸、几段分镜几帧）；`data` 含设定来源与改动、每段分镜的镜头、每个成员的文件与内容指纹（`asset.hash`）、动作片段、套上的着色规则；`warnings` 含「成员 <名> 有动作 <片段们>，但场景没让它动」这类提醒。
- [ ] 确定性：时间只来自 `planFrames`，着色器 `time` 用同一个值；不读 `Date.now`/`performance.now`。
- [ ] e2e（`b-scene-render.spec.ts`，`startBB({ library: 'empty' })` + `writeStage`，用 `node e2e/helpers/b-launch.mjs render …`、环境变量 `BOWERBIRD_URL=bb.url` 跑命令）：
  1. `render stage/route.scene.json`（不给参数）：一张 640×360 的 PNG，摘要提到 `dusk.lookdev.json`。
  2. `render stage/route.scene.json --param range=all --out <tmp>/route.png`：72 帧 `route-000.png`…`route-071.png`，`route.frames.json` 里第 30 帧（t=2.5）的 `shot` 是「跟拍」、`camera` 是 `follow`；第 30 帧的字节与 `render stage/route.scene.json --param time=2.5 --out <tmp>/single.png` 相同。
  3. 同一条序列命令跑两次，72 帧逐个字节相同。
  4. `--params '{"shot":["码头","开场"]}'`：先码头后开场，帧数 = 18 + 24。
  5. `twin-a` 与 `twin-b` 用 `--param camera=main` 各出一张：两张字节不同；`twin-b` 与把 `twin-a` 的 `lookdev.lights` 删掉后的出图字节相同（证明改动只影响写了它的场景）。
  6. `render stage/still.scene.json --param camera=main`（version 1）照常出图。
  7. `--param frames=3 --param range=all` 报 `frames 不能和 range、shot 同时给`，退出码 1。
- [ ] Mac mini：`pnpm e2e -- b-scene-render` 全过；`packages/cli` 既有的真实出图测试（`render.test.ts` 的 real run）照旧通过；`npx vitest run --project web plugins/model` 全过；typecheck 干净。

### 依赖

C1、C2、I1、I4、I5、I6、I7、J1

### 接口

Consumes：C2 `RenderSink`、`RenderSummary`、`RenderOptions.sizeGiven`；I1 `evaluateScene`、`itemPositionSamples`；I4 的渲染页流式协议；I6 `applySceneState`、`computeShadowRegion`；J1 `SceneLook`、`previewLook`；I7 `writeStage`。

Produces：

```ts
// web/render-plan.ts
export interface FramePlanParams { frames?: unknown; range?: unknown; shot?: unknown; fps?: unknown; time?: unknown }
export function planFrames(doc: SceneDoc, params: FramePlanParams): Array<{ time: number; shot: string | null }>
// web/render.ts
export async function renderModelStream(asset: AssetDetail, source: FileSource, options: RenderOptions, sink: RenderSink): Promise<RenderSummary>
```

---

## K3 `preview-look-everywhere`：缩略图三档、对比页同一份、低分辨率整数倍

### 涉及范围

- `plugins/model/src/web/thumbnail.ts`
- `plugins/model/src/web/compare/common.tsx`
- `plugins/model/src/web/settings.ts`（只删 C3 留下的 `thumbnailLookdev` 兼容字段）
- `plugins/model/src/web/__tests__/thumbnail-size.test.ts`（新建）
- `e2e/tests/b-preview-look.spec.ts`（新建）

### 验收标准

- [ ] 缩略图与摘要图用 J1 `previewLook` 取到的那份，按 `thumbnails`：`studio` 一律内置工作室；`preview` 用取到的设定、走 `forThumbnail`（不画背景、只留逐像素后期）；`full` 原样。摘要图用同一份、画背景和全部后期。
- [ ] 写了 `lookdev` 的场景：缩略图不论 `thumbnails` 都按场景画——`defaults.camera`、`defaults.time`、背景与全部后期，宽高比取 `defaults.size` 并夹在 1:2 到 2:1。
- [ ] 设定带 `resolution` 且 `filter: nearest` 时，缩略图输出尺寸取内部分辨率的整数倍（长边不超过 512，至少 1 倍）；`thumbnailSize(internal, maxEdge)` 纯函数测试覆盖：内部 427×240 → 427×240（2 倍长边 854 超过 512，取 1 倍），内部 200×120 → 400×240（2 倍），内部 1000×600 → 1000×600（1 倍），长边恰好 512 的情况。
- [ ] 对比页两边用同一份：第一个资产的预览设定（`useCompareLook` 初值改为 `previewLook(左边资产)`），顶栏仍可换。
- [ ] 删掉 `ModelSettings.thumbnailLookdev` 和它在 `web/` 里的全部读处。
- [ ] e2e（`b-preview-look.spec.ts`，`startBB({ library: 'empty' })` + `writeStage`）：
  1. 把全库 `lookdev` 设成 `stage/looks/dusk.lookdev.json`、`thumbnails: full`（经 `bb.api.plugins.putLibrarySettings`）后：`rig/puppet.glb` 的网格缩略图重画（缩略图地址变了）；空格预览与查看器的来源显示「全库默认」；`render rig/puppet.glb` 的摘要提到 `dusk.lookdev.json`。
  2. 再给 `rig` 文件夹配一行 `lookdevByFolder` 指向 `builtin:sunset`：`rig/puppet.glb` 的来源变成「文件夹 rig」，`stage/props/crate.glb` 仍是「全库默认」。
  3. `stage/route.scene.json` 的缩略图宽高比为 16:9（640:360）。
  4. 设置页「模型」插件设置里能看到「按文件夹的预览设定」表格，加一行保存后经 API 读回这一行（用外壳现有的对象数组表格，不改外壳）。
- [ ] Mac mini：`pnpm e2e -- b-preview-look b-model b-compare b-settings` 新测全过、旧测与基线相同；`npx vitest run --project web plugins/model` 全过；typecheck 干净。

### 依赖

C1、C3、I1、I5、I6、I7、J1

### 接口

Consumes：J1 `previewLook`、`SceneLook`；C3 `ThumbnailMode`、`ModelSettings`；I1 `evaluateScene`；I6 `applySceneState`。

Produces：

```ts
// web/thumbnail.ts
export function thumbnailSize(internal: { width: number; height: number }, maxEdge: number): { width: number; height: number }
```

---

## 整体验收（全部合入后，主 loop 跑一次）

任务原始验收条目 → 证据：

| # | 验收 | 证据 |
|---|------|------|
| 1 | 双击场景按它的设定与 `main`（样例里是 `wide`）镜头显示、人在动、刷新后不变 | K1 e2e 第 1、2 条 |
| 2 | 分享视频写成一份场景，一条 `bb render` 在一个浏览器会话里出完整段；样例在本仓 fixtures | I7 `route.scene.json`；I4 单元测试 `launch` 只调用一次；K2 e2e 第 2 条 |
| 3 | 改点光或太阳方向只影响这个场景，不复制 LookDev | K2 e2e 第 5 条；I2 单元测试 |
| 4 | 旧的 version 1 场景照常 | C1（原 `scene.test.ts` 不改全过）、K1 e2e 第 3 条、K2 e2e 第 6 条 |
| 5 | 两次出图字节一致 | K2 e2e 第 2、3 条 |
| 6 | 空格预览画布像素 = 显示尺寸 × 像素比 | 已在分支 `fix/quicklook-canvas-size`（de858b9）修好并有回归测试；合入方式由用户定，本期不重复 |
| 7 | 改全库默认预览设定，网格缩略图、空格预览、查看器、`bb render` 都跟着变；故意的差异写明 | K3 e2e；差异表在 scenes.md「默认预览设定」 |

收口命令：

```bash
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
pnpm install && pnpm build && pnpm test
node /Users/lumio/.claude/plugins/cache/lumioagentspec/lumio/1.1.1/tools/spec-lint.mjs
# Mac mini（~/bowerbird-test 的工作副本里）
pnpm build && pnpm e2e
```

收口后：scenes.md `status` 改为「已实现」并按实际实现校对一遍；ADR-113/114 不改写；`closeout-gate` 定级后按「审查闭环」派 reviewer。

## 待澄清项

- 澄湖日记的 `sample-hd2.lookdev.json` 把太阳方向写死在着色参数 `pxSunDir` 里（没用 `from`）。在那份设定下，场景只改太阳方向时只会改阴影方向，要么那边把参数改成 `from`，要么场景用 `set` 一起改 `pxSunDir`（scenes.md 已写明）。本仓不动那个仓库；验收 3 用本仓样例证明。
- 「分享视频」在澄湖日记仓库里的改写由那边的人用本期功能去做；本期只交付能力和同结构的样例（I7）。
- 两个修复分支（`fix/quicklook-canvas-size`、`fix/b-model-chest-thumb-lease`）怎么合入 main 等用户定；本计划从 `design/scene-shot` 起分支，与这两个分支没有文件重叠，只有 `e2e/tests/b-model.spec.ts` 在两个修复分支之间可能有小冲突。
