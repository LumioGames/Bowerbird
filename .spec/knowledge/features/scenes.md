---
name: scenes
description: 3D 场景——打开与播放、动作与分镜、阴影、出图、上游提醒和默认预览设定，排查预览或渲染结果时查
metadata:
  type: doc
  status: 已交付
---

# 3D 场景

**场景文件的结构以 [`scene-plugin.md` 的「场景文件 version 3」](scene-plugin.md#场景文件-version-3)为准。** 当前格式用物体树组织场景，每个物体可以挂组件。version 1、2 的文件仍可直接打开，兼容和保存规则见[旧版本与升级](scene-plugin.md#旧版本与升级)。

一份 `*.scene.json` 可以保存一个完整的镜头。双击场景、按空格预览或运行 `bb render` 时，都能看到同一时刻的模型、动作、灯光与画面效果。本文说明这些行为，以及模型、动画与场景共用的[默认预览设定](#默认预览设定)。

## 背景 / 目标

- 场景记录摆放、镜头、时间轴和对 LookDev 的调整。画风由 LookDev 和项目自己的着色文件定义（[ADR-109](../../decisions/ADR-109-scene-cameras-and-lookdev-primitives.md)）。
- 查看器与出图使用同一套默认值。时间轴可分成多段分镜，一次浏览器会话就能输出整段序列帧（[ADR-113](../../decisions/ADR-113-scene-is-a-complete-shot.md)）。
- 预览设定在查看器、缩略图、对比页和命令行之间共用，各处的显示差异见下文（[ADR-114](../../decisions/ADR-114-one-preview-look-everywhere.md)）。

## 设计

### 场景文件与画面设定

- 物体的变换、分组、标签继承和路径写法见[物体](scene-plugin.md#物体)。
- 模型、动作、镜头和灯光的字段见[组件](scene-plugin.md#组件)。
- 引用 LookDev、修改灯光以及合成全局画面和镜头画面的规则见[画面 `volume`](scene-plugin.md#画面-volume)。
- 校验场景文件可以使用 [version 3 Schema](../../../plugins/scene/scene.schema.json) 或 [version 1、2 Schema](../../../plugins/scene/scene.v2.schema.json)。

自定义着色要跟随灯光变化，需在着色参数中用 `from` 引用相应的光，例如 `{ "from": "sun.direction" }`。如果着色文件写死了太阳方向，改灯光只会改变阴影的方向。

### 默认视图 `defaults`

| 字段 | 含义 |
|------|------|
| `camera` | 默认镜头的[物体路径](scene-plugin.md#物体)。未指定时由自由镜头自动取景 |
| `time` | 打开时停在第几秒，播放从这里开始；`bb render` 出单张时就是这一刻。默认 0 |
| `range` | `[从, 到]` 秒：查看器循环播放的范围，也是 `bb render --param range=default` 的范围。默认整条时间轴 |
| `size` | `[宽, 高]` 像素：`bb render` 默认的输出尺寸；查看器按这个宽高比显示画框外留黑边 |

`range` 需要时间轴，起止时刻必须递增且在时间轴内。`time` 要落在播放范围内。没有时间轴时，`time` 可以是任意非负秒数。

### 时间轴播放

轨道如何绑定物体与组件、哪些属性能打关键帧、如何指定动作片段和分镜，见[场景插件的时间轴](scene-plugin.md#时间轴)。

查看器按真实时间播放，逐帧步进和序列出图使用时间轴的帧率。播放到分镜时自动切到该段的镜头，分镜以外用默认镜头。手动切换镜头后，点「回到场景默认」恢复自动切换。

#### 关键帧轨道

- 关键帧是 `{ "t": 秒, "value": 值 }`，可选 `"interp"`。按 `t` 从小到大排，不能有两个相同的 `t`，`t` 在 `0` 到 `duration` 之间。
- 插值：轨道上的 `interp` 是默认值，关键帧上的 `interp` 管从它到下一个关键帧这一段。
  - `step`：停在这一帧的值，到下一帧才变。
  - `linear`：逐分量直线（默认）。
  - `smooth`：逐分量的单调三次插值，曲线经过每个关键帧，不会冲过相邻两帧的值。
- 第一个关键帧之前取第一个值，最后一个之后取最后一个值。灯光和画面轨道可在指定时刻把控制权交还给画面设定，写法见[时间轴](scene-plugin.md#时间轴)。
- 朝向按每个轴的度数插值：从 350 到 10 会倒着转 340 度；要顺着转 20 度就写 370。
- 颜色按 sRGB 的数值逐通道插值。`visible` 只能 `step`（不写就是 `step`）。
- `fov` 和 `height` 的范围同命名镜头；画面设定里的值按 LookDev 的范围检查。

#### 动作轨道

按片段名、显示名或序号选择动作。未指定 `clipFile` 时先找模型自己的片段，再找配对的动作文件（ADR-088）。多个配对文件里都有同名片段时，需要用 `clipFile` 指明文件。

- 片段里的时间 = `offset` + (时刻 − `from`) × `speed`；`loop: true`（默认）循环，`false` 停在片段两头。
- `sample`：每秒换几次姿势（例如 12），两次之间姿势不变。不写时每帧都换。
- `inPlace: true`：原地做。去掉片段里最靠近根、带位移轨道的那根骨头的水平漂移（片段开头到结尾的位移里、在模型里是水平的那部分（模型 y 朝上），按时间均匀扣掉；量在模型里量，扣在它父节点的空间里扣，所以父节点转过或缩放过——比如 Tripo 绑的骨骼里胯骨挂在转过的 BoneRoot 下——也扣得干净），上下起伏和左右晃动保留。这样走路片段可以配上物体的 `position` 关键帧走路线，不会走双份。片段里没有带位移的骨头，或最靠近根的有两根，报错。
- 各段之间和首尾以外的时刻，模型保持静止姿态。动作轨道与同一物体上的固定动作 `clip` 不能同时使用。

### 阴影

LookDev 文件中，太阳、点光和聚光的 `shadow` 可以用布尔值开关，也可以像下例一样指定阴影范围和分辨率。场景中覆盖灯光的方式见[画面 `volume`](scene-plugin.md#画面-volume)。

```json
{ "id": "sun", "type": "sun", "direction": [0.55, -1, 0.2], "shadow": { "size": 4096, "extent": 6, "center": [0, 0, 0] } }
```

- `size`：阴影图边长，512 到 8192 之间的 2 的幂，默认 2048。
- `extent`：阴影铺多大（半宽，米，按 LookDev 坐标的长度单位）；`center`：铺在哪。不写时自动算。
- 自动算的范围：单个模型同现在，跟着画面上的模型走；场景是整条时间轴固定的一块，按物体在 `defaults.time` 的位置加上它们位置关键帧到过的地方算一次，播放和出序列时不动，影子边不会因为范围变了而闪。
- 按镜头看得见的范围铺不在这一期。

### 打开即所见（网页）

- 双击场景或按空格预览时，从 `defaults.time` 开始，使用该时刻的分镜或默认镜头。有时间轴时，按 `defaults.range` 循环播放。
- 切换画面设定、镜头或时刻只影响当前查看。点「回到场景默认」可撤销临时切换，点「存为场景默认」才会写回文件。旧文件的写回规则见[旧版本与升级](scene-plugin.md#旧版本与升级)。
- 查看器把临时选择写进网址，例如 `?camera=main&t=3.2&look=lib:art/lookdev/day.lookdev.json`。刷新或分享链接可还原画面。单个模型也支持 `camera`、`look`、`t`。
- 画框按 `defaults.size` 的宽高比显示，画框外留黑边，可在「查看选项」中关闭。
- 场景加载失败时会显示出错位置。打开后再改文件出错，查看器保留上一次能用的画面。

物体选择、变换编辑、保存与时间轴操作见[查看器里的层级、检查器与时间轴](scene-plugin.md#查看器层级检查器时间轴)。

### 出图 `bb render`

- **不给参数就按场景**。默认时刻、镜头、画面和尺寸与查看器一致。以下参数只影响本次出图。
  - `lookdev` 整份替换场景画面，摘要会说明跳过了哪些改动。
  - `camera` 让所有帧使用指定镜头，不能和 `view`、`projection` 同时给。镜头对画面设定的影响见[时间轴](scene-plugin.md#时间轴)。
  - `time` 指定时刻，`--size` 指定输出尺寸。
- **出序列**：以下任一给出时出一组连续帧，按 `fps`（默认时间轴的 `fps`，没有时间轴时 12）取时刻，镜头和所有关键帧逐帧变化：
  - `range`：`all`（整条时间轴）、`default`（`defaults.range`，没写时同 `all`）或 `<从>..<到>` 秒；
  - `shot`：分镜名，一个或几个（几个用 `--params '{"shot":["开场","跟拍"]}'`），按给的顺序接起来；
  - `frames`：从 `time` 起多少帧，不能和 `range`、`shot` 同时给。
- **一次浏览器会话**：整段在同一个页面里画完，每画好一帧就交回、写盘，不在内存里攒。一次最多 10000 帧；等待上限按帧算（加载另算），`BOWERBIRD_RENDER_TIMEOUT` 仍可改。
- **文件名**：`<名字>-<序号>.png`，整段连续编号，序号位数取 3 位和总帧数位数中大的那个；同时写一份 `<名字>.frames.json`，逐帧列出文件、时刻、分镜、镜头，拼视频和配音乐时对时间用。
- **摘要**：成功时打印一两行（用了哪份设定及场景改了几处、尺寸、几段分镜几帧、用时）；`--json` 给完整摘要：设定的来源与改动、每段分镜的镜头、每个模型的文件与内容指纹、动作片段、套上的着色规则，以及提醒（例如模型带有动作片段但场景没有播放）。
- **一个字节不差**：同一条命令跑两次，每一帧都一样；整段里的某一帧和单独渲染那一刻（同样的镜头和参数）也一样。
- **视频**：当前只出序列帧，可用生成的逐帧时间信息合成视频。
- **MCP** `bb_render`：参数同命令行；一次最多直接交回 24 张图，更长的序列要给输出目录，交回文件路径和摘要。

### 关系与提醒

场景的探针给它用到的每一份文件记一条 `source` 关系（ADR-109 的 `ProbeResult.relations`），任一份改了都提醒「上游已更新」，缩略图也随之重画：

| 指向 | `role` |
|------|--------|
| 模型文件 | 物体路径 |
| 全局画面和镜头画面引用的 LookDev 文件 | `画面设定` |
| 合成后的设定用到的着色文件、贴图、HDR、调色表 | `画面设定用到的文件` |
| 动作组件或轨道中用 `clipFile` 指定的文件 | `动作 <物体路径>` |

同一文件只记一次。通过配对自动找到的动作文件不记关系，要收到更新提醒，需用 `clipFile` 明确指定。

### 默认预览设定

一个模型、动画或场景用哪份画面设定，各处按同一个顺序取，第一个有的就用：

1. 场景自带的[画面设定](scene-plugin.md#画面-volume)，按当前镜头合成；
2. 按文件夹的预览设定：资产所在文件夹或最近的上级文件夹在设置里配了的那一份；
3. 全库默认（`lookdev` 设置）；
4. 内置的「工作室」。

设置（`bowerbird.model`，随资产库走）：

```jsonc
{
  "lookdev": "assets/3d/lookdev/day.lookdev.json",
  "lookdevByFolder": [
    { "folder": "ui/icons-3d", "lookdev": "assets/3d/lookdev/icon.lookdev.json" },
    { "folder": "art/outdoor", "lookdev": "art/lookdev/outdoor.lookdev.json" }
  ],
  "thumbnails": "preview"
}
```

- `lookdevByFolder`：一行一个文件夹和它的预览设定（设置页里是一张可增删的表），子文件夹继承，最深的那一条生效；同一个文件夹写了两行报错。角色、道具、界面用的 3D 图标这类分别通常就是按文件夹分的。
- `thumbnails`：缩略图怎么画，三选一：
  - `studio`：一律用内置「工作室」（旧设置 `thumbnailLookdev: false`，新资产库的默认）；
  - `preview`：用上面取到的预览设定，不画背景，只做逐像素的后期（旧设置 `thumbnailLookdev: true`）；
  - `full`：用预览设定，和查看器一模一样，画背景、做全部后期。
- 有全局画面设定的场景，缩略图总是按场景画：`defaults.time` 那一刻的镜头（和查看器、`bb render` 一样：正在播的分镜的镜头，否则 `defaults.camera`）、背景和全部后期，宽高比取 `defaults.size`（限在 1:2 到 2:1）。

各处是否一致：

| 在哪看 | 用哪份 | 和查看器不一样的地方（故意的） |
|--------|--------|------------------------------|
| 完整查看器 | 上面的顺序 | —（参照） |
| 空格预览 | 同上 | 界面精简：没有卷帘、斜切、动作条；画面一样 |
| 网格缩略图 | `thumbnails` 决定 | `preview` 不画背景（缩略图叠在卡片上），不做暗角、泛光、锐化，也不做着色文件和插件的后期步骤，因为它们在透明底上会出光晕或吃掉边；要一样就选 `full` |
| 网格悬停 | 同缩略图的那一份（场景自带的按每一刻取值） | 从缩略图那一刻、那个镜头、那个宽高比开始，接着循环播放 `defaults.range`，每一刻和查看器一样；没有镜头时机位固定在缩略图那一个，不像查看器那样框住时间轴扫过的范围；不动又有镜头的场景不播，停在缩略图 |
| 摘要图（2×2 四视图） | 同缩略图的那一份 | 画背景和全部后期；四个固定视图 |
| 对比页 | 两边用同一份：第一个资产的预览设定，顶栏可换 | 对照四视图时模型不画背景，直接叠在图上 |
| `bb render` 不给 `lookdev` | 上面的顺序 | — |

- **低分辨率设定**：预览设定带 `resolution`（例如 `height: 320, filter: "nearest"`）时，空格预览、查看器、缩略图都按它画。缩略图在 `nearest` 时输出尺寸取内部分辨率的整数倍（长边不超过 512，至少 1 倍），像素块大小一致；画面框法和查看器不同，所以一格对应的场景大小也不同。
- **看得出用的是哪份**：查看器「环境」一节和空格预览的标题栏显示当前设定的名字和来源（「场景自带」「文件夹 art/outdoor」「全库默认」「内置」），临时切换时显示「临时」。
- **一键设为默认**：「设为默认 ▾」三项——这个场景（同「存为场景默认」）、这个文件夹（写 `lookdevByFolder`）、全库（写 `lookdev`）。后两项改的是资产库设置，所有人都会变，菜单里写明。临时切换不改任何设置。
- 改了预览设定或它用到的文件，受影响的缩略图按新内容重画（缓存键里有它们的指纹，同 ADR-075 §11）。

### 报错

报错如何定位到物体、组件和字段，见[场景插件的报错示例](scene-plugin.md#报错)。

服务端探针在扫描时检查格式、字段和引用文件，发现的问题列入完整性清单。需要加载模型才能检查的问题（如动作片段缺失、骨骼不符）会在查看器和 `bb render` 里报告。

## 待解决

- 视频输出的确定性：同样的帧和参数，ffmpeg 出的文件是否每次一个字节不差，要实测以后再定能不能承诺。
- 灯光对自定义着色的作用只能经 `from` 一盏一盏接；是否给着色文件一个「全部直射光之和」的通用输入，等有第二个项目要用时再定。
- 几个 `bb render` 同时跑会互相关掉浏览器，和本设计无关，单独修。

## 相关

- version 3（物体挂组件）、场景插件 `bowerbird.scene`、新查看器与时间轴：[`scene-plugin.md`](scene-plugin.md)
- [`builtin-plugins.md`](builtin-plugins.md)「3D 模型」、[`docs/lookdev.md`](../../../docs/lookdev.md)、[`docs/usage.md`](../../../docs/usage.md)「出图」
- [`api-and-agent.md`](api-and-agent.md)（`bb render`、MCP）、[`web-shell.md`](web-shell.md)（详情页、空格预览）、[`plugin-system.md`](plugin-system.md)（`ProbeResult.relations`、`renderInputs`）
- 代码：`plugins/scene/src/shared/scene/format.ts`（version 1、2）、`plugins/scene/src/shared/v3/`、`plugins/scene/src/shared/read.ts`、`plugins/scene/src/web/runtime/`、`plugins/scene/src/web/render.ts`、`plugins/scene/src/web/thumbnail.ts`、`plugins/scene/src/server/scene.ts`、`packages/three-kit/src/web/lookdev/runtime.ts`
- ADR：[ADR-075](../../decisions/ADR-075-library-looks-and-custom-shaders.md)、[ADR-088](../../decisions/ADR-088-animations-pair-with-models-through-uses.md)、[ADR-109](../../decisions/ADR-109-scene-cameras-and-lookdev-primitives.md)、[ADR-113](../../decisions/ADR-113-scene-is-a-complete-shot.md)、[ADR-114](../../decisions/ADR-114-one-preview-look-everywhere.md)
