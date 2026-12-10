---
name: scenes
description: 3D 场景——一份 *.scene.json 装下一整个镜头：成员、镜头、引用 LookDev 再改、时间轴与分镜、打开即所见、出图，及统一的默认预览设定；做场景或改预览时查
metadata:
  type: doc
  status: 已交付
---

# 3D 场景

一份 `*.scene.json` 就是一个能直接打开的镜头，像 Unity 的 Scene：摆哪些模型、用哪套画面、从哪个镜头看、随时间怎么动，都写在这一个文件里。双击就看到它该有的样子，`bb render` 不给参数就按它出图。同一处还定了「默认预览设定」：不管在缩略图、空格预览、查看器、对比页还是 `bb render` 里看一个模型，用的是同一份画面设定，哪里故意不同都写明。

取舍见 [ADR-113](../../decisions/ADR-113-scene-is-a-complete-shot.md)（场景）与 [ADR-114](../../decisions/ADR-114-one-preview-look-everywhere.md)（默认预览）。场景的第一版（成员、命名镜头、按成员匹配着色规则）见 [ADR-109](../../decisions/ADR-109-scene-cameras-and-lookdev-primitives.md) 与 [`builtin-plugins.md`](builtin-plugins.md)「3D 场景」。

## 背景 / 目标

- 第一版的场景只有摆放和镜头。天空、灯光、后期在 LookDev 文件里，用哪份 LookDev、哪个镜头、第几秒只能每次 `--param` 给，或在网页里手选，选了不记。
- 成员只能静止摆放，镜头不能动。要人沿路走，只能把路线烧进动作另存一份模型；要镜头跟拍，只能每帧写一个命名镜头、每帧起一次浏览器。
- 着色规则按资产库里的标签匹配，标签不在场景里，新成员没打标签时画面悄悄变样。
- 阴影图固定 2048、按场景外接球铺，场景一大影子就粗，设定里调不了。

目标：

1. 一个文件说清楚这个镜头：成员、镜头、画面设定（引用一份 LookDev，在场景里只写改了什么）、默认镜头与时刻、时间轴。
2. 打开即所见：网页、空格预览、缩略图、`bb render` 都按文件里写的画。
3. 动起来：成员的位置、朝向、大小、可见，动作的切换，镜头，灯光和 LookDev 参数都能打关键帧；一条时间轴可以切成几段分镜。
4. 一次浏览器会话出完整条时间轴，结果一个字节不差。
5. 只定结构和规范，不管用途（ADR-109）：Bowerbird 像 Unity 的场景一样，规定成员、镜头、灯光、后期、时间轴这些东西怎么写、怎么求值、怎么画；怎么摆、怎么打灯、怎么打关键帧，给模型配什么设定、搭什么样的可复用结构，都是使用它的项目自己的事。画风逻辑留在 LookDev 与项目自己的着色文件里，场景只负责组装。
6. 宁可报错，不要兜底；文件是唯一的真相，人读得懂、diff 友好，Agent 不开网页直接改也行。

## 设计

### 一份场景文件

下面是一段「男孩沿路走到码头、镜头跟着他」的小视频写成一份场景（数值节选）：

```jsonc
{
  "bowerbird": "scene",
  "version": 2,
  "name": "分享视频 · 码头一角",
  "coordinates": "gltf",

  // 画面设定：引用一份 LookDev，只写这个场景改了什么
  "lookdev": {
    "base": "share-3x.lookdev.json",
    "lights": [
      { "id": "sun", "shadow": { "size": 8192 } },
      { "id": "lantern", "type": "point", "color": "#FFC680", "power": 40, "position": [0.4, 0.9, 0.6], "radius": 0.05, "shadow": false }
    ],
    "set": { "shading.default.params.pxSteps": 4 }
  },

  // 打开时、不给参数出图时用什么
  "defaults": { "camera": "dock", "time": 0, "size": [1920, 1080] },

  "items": [
    { "name": "shore", "file": "models/shore-hd2.glb" },
    { "name": "dock", "file": "models/dock.glb", "position": [-0.33, 0, 0.6], "rotation": [0, -28.5, 0] },
    { "name": "boy", "file": "../models/boy.glb", "scale": 0.9509, "tags": ["角色"] }
  ],

  "cameras": {
    "wide":   { "projection": "ortho", "position": [-2.75, 6, 7.49], "target": [-2.75, 0, -2.9], "height": 3.64 },
    "follow": { "projection": "ortho", "position": [-2.6, 6.45, 8.1], "target": [-2.6, 0.45, -2.29], "height": 2.73 },
    "dock":   { "projection": "ortho", "position": [0.25, 6, 10.69], "target": [0.25, 0, 0.3], "height": 3.64 }
  },

  "timeline": {
    "duration": 18.53,
    "fps": 60,
    "tracks": [
      { "item": "boy", "property": "position", "interp": "smooth", "keys": [
        { "t": 0, "value": [-3.05, 0.035, -3.45] },
        { "t": 2.8, "value": [-2.55, 0.035, -2.75] },
        { "t": 17.6, "value": [0.02, 0.27, 0.79] }
      ] },
      { "item": "boy", "property": "rotation", "keys": [
        { "t": 0, "value": [0, 35, 0] },
        { "t": 17.6, "value": [0, 62, 0] }
      ] },
      { "item": "boy", "actions": [
        { "clip": "walk", "from": 0, "to": 17.6, "loop": true, "inPlace": true, "sample": 12 }
      ] },
      { "camera": "follow", "property": "position", "interp": "step", "keys": [
        { "t": 4.5, "value": [-2.6, 6.45, 8.1] },
        { "t": 4.5167, "value": [-2.59, 6.45, 8.11] }
      ] },
      { "lookdev": "lights.sun.direction", "keys": [
        { "t": 0, "value": [0.55, -1, 0.2] },
        { "t": 18.53, "value": [0.45, -1, 0.3] }
      ] }
    ],
    "shots": [
      { "name": "开场", "camera": "wide", "from": 0, "to": 4.5 },
      { "name": "跟拍", "camera": "follow", "from": 4.5, "to": 12, "set": { "resolution.height": 274 } },
      { "name": "码头", "camera": "dock", "from": 12, "to": 18.53 }
    ]
  }
}
```

### 版本

- 用到下面任何一个新字段（`lookdev`、`defaults`、`timeline`、成员的 `tags`、`clipFile`）的文件写 `"version": 2`。
- `version: 1` 的文件照常读，含义不变，不需要迁移；里面出现新字段时报错，并说「这是 version 2 的字段，把 version 改成 2」。
- 网页保存时：原来是 1、这次没加新字段，仍写 1；加了新字段就写 2。
- 没升级的 Bowerbird 读到 2 会报「不支持的版本」，不会读一半。
- JSON Schema：version 3 是 `plugins/scene/scene.schema.json`，version 1、2 是 `plugins/scene/scene.v2.schema.json`。version 3（物体挂组件）见 [`scene-plugin.md`](scene-plugin.md)；1、2 照读，读进来先转成 version 3。

### 画面设定 `lookdev`

场景引用一份 LookDev 当底子，只写这个场景改了什么。可以只写底子：`"lookdev": "sample-hd2.lookdev.json"` 等于 `{ "base": "sample-hd2.lookdev.json" }`。

- **`base`**：内置名（`builtin:studio`）、资产库里的 `*.lookdev.json`（相对这份场景，或以 `/`、`lib:` 从资产库根算）、或 `插件标识:名字`。服务端和网页按同一个规则读。不写 `lookdev` 时用默认预览设定（见下文「默认预览设定」）。
- **`lights`**：一组光，按 `id` 对上底子里的光：
  - `id` 对得上：只改写出来的字段，例如 `{ "id": "sun", "direction": [-0.3, -1, 0.2] }`；`{ "id": "sun", "enabled": false }` 关掉它，底子里关着的光写 `"enabled": true` 打开。不能改 `type`。
  - `id` 对不上：是新加的一盏，要写全（`type` 和那种光要的字段），按 LookDev 的规则检查。
- **`set`**：改底子里的某个值。键是这个值在 LookDev 里的路径，值的类型和形状要和原来一样：
  - 路径用 `.` 分隔；光按 `id`（`lights.sun.direction`）；`post.steps`、`shading.rules` 按序号（`post.steps[1].params.pxEdgeDark`），后期步骤写了可选的 `id` 时也可以按 `id`（`post.steps.edge.params.pxEdgeDark`）。
  - 能改的是数、数组、`#RRGGBB` 颜色和布尔。路径在底子里不存在、或类型不对，报错。
- 场景里写的方向和位置（光的 `direction`、`position`、阴影的 `center`，不论写在 `lights`、`set` 还是关键帧里）一律按场景的 `coordinates` 读，由插件换算。
- 场景自己写的文件（例如新加的环境光的 `hdr`）和成员的 `file` 一样相对场景文件读；底子里原有的文件仍相对底子。
- 先套 `lights`，再套 `set`，合成以后的整份设定再按 LookDev 的规则检查一遍，出错时报场景文件里的字段，例如「share.scene.json 的 lookdev.set["post.steps[1].params.pxEdgeDark"]：底子 share-3x.lookdev.json 的 post.steps[1] 没有这个参数」。
- 灯光要影响自定义着色，着色文件得通过 `params` 的 `{ "from": "光的id.参数" }` 接到光上；用内置 `pbr` 时三维引擎的光直接生效。底子把太阳方向写死在着色参数里时，场景改太阳方向只会改阴影的方向，要么底子改成 `from`，要么场景用 `set` 一起改那个参数。
- 场景不加着色规则，也不内嵌整份 LookDev：画风留在 LookDev 里。要让某个成员套上已有的规则，给它写 `tags`（见下文「成员」）。

### 默认视图 `defaults`

| 字段 | 含义 |
|------|------|
| `camera` | 打开时用哪个命名镜头；不写时是自由镜头（自动框满） |
| `time` | 打开时停在第几秒，播放从这里开始；`bb render` 出单张时就是这一刻。默认 0 |
| `range` | `[从, 到]` 秒：查看器循环播放的范围，也是 `bb render --param range=default` 的范围。默认整条时间轴 |
| `size` | `[宽, 高]` 像素：`bb render` 默认的输出尺寸；查看器按这个宽高比显示画框外留黑边 |

`camera` 不在 `cameras` 里、`range` 倒过来或超出时间轴、`time` 不在 `range` 里，都报错。没有时间轴的场景不能写 `range`，`time` 只要不小于 0（成员的 `clip` 照第一版按这个时刻循环）。

### 成员 `items`

沿用第一版的 `file`、`name`、`position`、`rotation`（度）、`scale`、`clip`、`visible`，新增：

- **`tags`**：这个场景里给成员加的标签，只用于匹配 LookDev 的着色规则（和成员在资产库里的标签合起来匹配），不写进成员的 `.bmeta`。
- **`clipFile`**：`clip` 所在的动作文件（配对的单独动作文件，ADR-088）。不写时先找模型自己的片段，再找配对给它的动作文件；在两份以上的文件里都找到同名片段时报错，列出这几份文件，让人写明 `clipFile`。
- **名字唯一**：时间轴和分镜按 `name` 找成员。被引用的名字对应两个以上的成员（例如两棵都叫 `tree` 的树）时报错，指出是哪几项。

成员仍然只能是模型（含动画文件），不能嵌套场景。空节点、分组和父子关系不在这一期（见「分期」）。

### 镜头 `cameras`

沿用第一版的命名镜头（`projection`、`position`、`target`、`fov` 或 `height`、`near`、`far`，场景坐标）。镜头可以在时间轴上打关键帧，分镜按名字切换镜头。

### 时间轴 `timeline`

照 Unity Timeline 的「轨道 + 片段」做最小能用的一套：

- **`duration`**（秒，必填）与 **`fps`**（默认 30）：时间轴多长，出序列帧时每秒几帧。查看器按真实时间播放，逐帧步进按 `fps`。
- **`tracks`**：一组轨道。每条轨道指向一个东西，二选一地写 `keys`（关键帧）或 `actions`（动作片段）。同一个东西的同一项只能有一条轨道。
- **`shots`**：分镜。

#### 关键帧轨道

| 指向 | 写法 | 能打关键帧的 `property` |
|------|------|------------------------|
| 成员 | `"item": "boy"` | `position`、`rotation`（度）、`scale`（数或三个数）、`visible` |
| 镜头 | `"camera": "follow"` | `position`、`target`、`fov`（透视）、`height`（正交） |
| 画面设定 | `"lookdev": "<路径>"` | 不写 `property`，路径同 `set`，例如 `lights.sun.direction`、`shading.default.params.pxSunDir`、`background.params.cwTop` |

- 关键帧是 `{ "t": 秒, "value": 值 }`，可选 `"interp"`。按 `t` 从小到大排，不能有两个相同的 `t`，`t` 在 `0` 到 `duration` 之间。
- 插值：轨道上的 `interp` 是默认值，关键帧上的 `interp` 管从它到下一个关键帧这一段。
  - `step`：停在这一帧的值，到下一帧才变。
  - `linear`：逐分量直线（默认）。
  - `smooth`：逐分量的单调三次插值，曲线经过每个关键帧，不会冲过相邻两帧的值。
- 第一个关键帧之前取第一个值，最后一个之后取最后一个值。有轨道的那一项，文件里写的静态值不再起作用。
- 朝向按每个轴的度数插值：从 350 到 10 会倒着转 340 度；要顺着转 20 度就写 370。
- 颜色按 sRGB 的数值逐通道插值。`visible` 只能 `step`（不写就是 `step`）。
- `fov` 和 `height` 的范围同命名镜头；画面设定里的值按 LookDev 的范围检查。

#### 动作轨道

```json
{ "item": "boy", "actions": [
  { "clip": "walk", "from": 0, "to": 15.2, "loop": true, "inPlace": true, "sample": 12 },
  { "clip": "wave", "clipFile": "../models/boy@wave.glb", "from": 15.2, "to": 18.5, "offset": 0.4, "speed": 0.8 }
] }
```

- 每段一个动作片段：`clip`（片段名、显示名或序号，查找规则同成员的 `clip`）、可选 `clipFile`、`from`、`to`（`from` 小于 `to`，都在 0 到 `duration` 之间）。
- 片段里的时间 = `offset` + (时刻 − `from`) × `speed`；`loop: true`（默认）循环，`false` 停在片段两头。
- `sample`：每秒换几次姿势（例如 12），两次之间姿势不变。不写时每帧都换。
- `inPlace: true`：原地做。去掉片段里最靠近根、带位移轨道的那根骨头的水平漂移（片段开头到结尾的位移里、在模型里是水平的那部分（模型 y 朝上），按时间均匀扣掉；量在模型里量，扣在它父节点的空间里扣，所以父节点转过或缩放过——比如 Tripo 绑的骨骼里胯骨挂在转过的 BoneRoot 下——也扣得干净），上下起伏和左右晃动保留。这样走路片段可以配上成员的 `position` 关键帧走路线，不会走双份。片段里没有带位移的骨头，或最靠近根的有两根，报错。
- 各段不能重叠（这一期不做过渡混合）。两段之间、第一段之前、最后一段之后，成员摆静止姿态。
- 一个成员有动作轨道时不能再写 `clip`，二选一。

#### 分镜 `shots`

- 每段 `name`、`camera`、`from`、`to`，可选 `set`（只在这一段生效的画面设定改动，写法同 `lookdev.set`，例如拉近一档时换一个更小的内部分辨率）。
- 按时间排好，不能重叠。不在任何一段里的时刻用 `defaults.camera`。
- 同一个值同时被几处改时，时间轴上的关键帧优先，其次分镜的 `set`，再次 `lookdev.set`，最后是底子。
- 没写 `lookdev` 的场景，分镜的 `set` 和画面设定的关键帧改在它的默认预览设定上（底子就是那一份，场景自己没有改动）。查看器、`bb render` 和缩略图（`preview`、`full`）每一刻都这样合成，同一刻的值一样；`studio` 的缩略图仍是内置「工作室」原样。来源标签仍是那份预览设定自己的来源，不是「场景自带」。
- 有分镜时，查看器播放到哪一段就用哪一段的镜头；手动换了镜头以后不再跟着切，直到点「回到场景默认」。

### 阴影

LookDev 里太阳（以及点光、聚光）的 `shadow` 除了 `true` / `false`，还可以写一组设置。这是 LookDev 的扩展，场景用 `lookdev.lights` 改它：

```json
{ "id": "sun", "type": "sun", "direction": [0.55, -1, 0.2], "shadow": { "size": 4096, "extent": 6, "center": [0, 0, 0] } }
```

- `size`：阴影图边长，512 到 8192 之间的 2 的幂，默认 2048。
- `extent`：阴影铺多大（半宽，米，按 LookDev 坐标的长度单位）；`center`：铺在哪。不写时自动算。
- 自动算的范围：单个模型同现在，跟着画面上的模型走；场景是整条时间轴固定的一块，按成员在 `defaults.time` 的位置加上它们位置关键帧到过的地方算一次，播放和出序列时不动，影子边不会因为范围变了而闪。
- 按镜头看得见的范围铺不在这一期。

### 打开即所见（网页）

- **打开**：双击场景、在空格预览里看，都按场景写的画面设定、`defaults.camera`、`defaults.time` 显示；有时间轴或带动作的成员就从 `defaults.time` 开始循环播放 `defaults.range`。刷新后还是这样。
- **底部时间条**：显示时间轴、分镜（色块，点一段只循环这一段）、各轨道的关键帧位置（只读，编辑在「网页里编辑」）。
- **临时切换不改文件**：换画面设定、换镜头、转到自由镜头、拖时间，都只是这一次看。面板顶上显示「临时：…（场景默认：…）」，旁边两个按钮：
  - 「回到场景默认」；
  - 「存为场景默认」：把当前的画面设定写进 `lookdev.base`、当前镜头写进 `defaults.camera`、停住时的时刻写进 `defaults.time`，只写变了的项。自由镜头要先存成命名镜头。换了底子以后场景的 `lights`、`set` 在新底子上对不上时，不保存，列出对不上的项。
- **网址带上状态**：查看器把临时的选择写进网址（`?camera=main&t=3.2&look=lib:explore/look/sample/sample-hd2.lookdev.json&shot=跟拍`），刷新、发链接都打开同一个画面；场景默认就是不带这些参数的网址。单个模型也认 `camera`、`look`、`t`。插件经外壳读写这几个参数（插件开发包新增的能力），不直接碰路由。
- **画框**：写了 `defaults.size` 时，画面按它的宽高比显示，外面留黑边，和出的图构图一致；可以在「查看选项」里关掉。
- **出错不回退**：场景或它引用的设定、成员、动作出错时，显示错在哪个文件、哪个字段或哪个成员，不画默认画面。打开以后改文件改出错时，保留上一次能用的画面并显示错误（同 LookDev）。

### 网页里编辑

沿用查看器已有的选中成员、`TransformControls`、侧栏数值编辑，保存写回文件，只改动到的字段：

- **成员**：从资产库挑模型加进来（默认放在画面中心的地面上）、删掉、改名、写标签、选动作。
- **灯光**：「场景」分区列出合成后的光，标出哪些是底子的、哪些被场景改过、哪些是场景加的；可以加点光、聚光、太阳，拖动位置和方向，「还原成底子的」去掉场景对这一盏的改动。
- **关键帧**：在时间条上选一条轨道，「在这一刻打关键帧」记下选中成员、镜头或灯的当前值；关键帧可以拖动时间、删除、改插值。不做曲线编辑器。
- **分镜**：在时间条上拖出一段、选镜头、改起止。

### 出图 `bb render`

- **不给参数就按场景**：画面设定、镜头、时刻、尺寸都取场景的（`defaults`；有分镜时取那一刻所在分镜的镜头）。参数只用来临时改：
  - `lookdev`：整份换成这一份，场景的 `lookdev` 改动不套用（摘要里会说）。
  - `camera`：所有帧都用这个镜头，不跟着分镜切；仍不能和 `view`、`projection` 同时给。
  - `time`、`--size`：同现在。
- **出序列**：以下任一给出时出一组连续帧，按 `fps`（默认时间轴的 `fps`，没有时间轴时 12）取时刻，镜头和所有关键帧逐帧变化：
  - `range`：`all`（整条时间轴）、`default`（`defaults.range`，没写时同 `all`）或 `<从>..<到>` 秒；
  - `shot`：分镜名，一个或几个（几个用 `--params '{"shot":["开场","跟拍"]}'`），按给的顺序接起来；
  - `frames`：从 `time` 起多少帧（同现在），不能和 `range`、`shot` 同时给。
- **一次浏览器会话**：整段在同一个页面里画完，每画好一帧就交回、写盘，不在内存里攒。一次最多 10000 帧；等待上限按帧算（加载另算），`BOWERBIRD_RENDER_TIMEOUT` 仍可改。
- **文件名**：`<名字>-<序号>.png`，整段连续编号，序号位数取 3 位和总帧数位数中大的那个；同时写一份 `<名字>.frames.json`，逐帧列出文件、时刻、分镜、镜头，拼视频和配音乐时对时间用。
- **摘要**：成功时打印一两行（用了哪份设定及场景改了几处、尺寸、几段分镜几帧、用时）；`--json` 给完整摘要：设定的来源与改动、每段分镜的镜头、每个成员的文件与内容指纹、动作片段、套上的着色规则，以及提醒（例如「成员 boy 有动作 walk、idle，但场景没让它动」）。
- **一个字节不差**：同一条命令跑两次，每一帧都一样；整段里的某一帧和单独渲染那一刻（同样的镜头和参数）也一样。
- **视频**：这一期只出序列帧，视频见「分期」。
- **MCP** `bb_render`：参数同命令行；一次最多直接交回 24 张图，更长的序列要给输出目录，交回文件路径和摘要。

### 关系与提醒

场景的探针给它用到的每一份文件记一条 `source` 关系（ADR-109 的 `ProbeResult.relations`），任一份改了都提醒「上游已更新」，缩略图也随之重画：

| 指向 | `role` |
|------|--------|
| 每个成员模型 | 成员名 |
| `lookdev.base`（资产库里的 LookDev 文件） | `画面设定` |
| 合成后的设定用到的着色文件、贴图、HDR、调色表 | `画面设定用到的文件` |
| `clipFile` 与动作轨道里写明的动作文件 | `动作 <成员名>` |

没写 `clipFile`、从配对的动作文件里找到的片段不记关系；查看器在「场景」分区提示「动作 walk 来自 boy@walk.glb，写明以后它更新时会提醒」，点一下写进 `clipFile`。

### 默认预览设定

一个模型、动画或场景用哪份画面设定，各处按同一个顺序取，第一个有的就用：

1. 场景自己的 `lookdev`（只有场景有）；
2. 按文件夹的预览设定：资产所在文件夹或最近的上级文件夹在设置里配了的那一份；
3. 全库默认（`lookdev` 设置）；
4. 内置的「工作室」。

设置（`bowerbird.model`，随资产库走）：

```jsonc
{
  "lookdev": "assets/3d/lookdev/clearwater-day.lookdev.json",
  "lookdevByFolder": [
    { "folder": "ui/icons-3d", "lookdev": "assets/3d/lookdev/icon.lookdev.json" },
    { "folder": "explore/look/sample", "lookdev": "explore/look/sample/sample-hd2.lookdev.json" }
  ],
  "thumbnails": "preview"
}
```

- `lookdevByFolder`：一行一个文件夹和它的预览设定（设置页里是一张可增删的表），子文件夹继承，最深的那一条生效；同一个文件夹写了两行报错。角色、道具、界面用的 3D 图标这类分别通常就是按文件夹分的。
- `thumbnails`：缩略图怎么画，三选一：
  - `studio`：一律用内置「工作室」（旧设置 `thumbnailLookdev: false`，新资产库的默认）；
  - `preview`：用上面取到的预览设定，不画背景，只做逐像素的后期（旧设置 `thumbnailLookdev: true`）；
  - `full`：用预览设定，和查看器一模一样，画背景、做全部后期。
- 写了自己 `lookdev` 的场景，缩略图总是按场景画：`defaults.time` 那一刻的镜头（和查看器、`bb render` 一样：正在播的分镜的镜头，否则 `defaults.camera`）、背景和全部后期，宽高比取 `defaults.size`（限在 1:2 到 2:1）。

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
- **看得出用的是哪份**：查看器「环境」一节和空格预览的标题栏显示当前设定的名字和来源（「场景自带」「文件夹 explore/look/sample」「全库默认」「内置」），临时切换时显示「临时」。
- **一键设为默认**：「设为默认 ▾」三项——这个场景（写进场景的 `lookdev.base`，同「存为场景默认」）、这个文件夹（写 `lookdevByFolder`）、全库（写 `lookdev`）。后两项改的是资产库设置，所有人都会变，菜单里写明。临时切换不改任何设置。
- 改了预览设定或它用到的文件，受影响的缩略图按新内容重画（缓存键里有它们的指纹，同 ADR-075 §11）。

### 报错

所有错误都说出文件、字段和原因，不回退到默认画面。例子：

- 「share.scene.json 的 lookdev.base：资产库里没有 share-3x.lookdev.json」
- 「share.scene.json 的 lookdev.lights[1]：底子里没有叫 lantern 的光；新加一盏要写 type」
- 「share.scene.json 的 timeline.tracks[0].keys[2].t：要比上一个关键帧（2.8）大」
- 「share.scene.json 的 timeline.tracks[2].actions[0]：动作 walk 在 boy@walk.glb 和 boy@walk-old.glb 里都有，用 clipFile 写明是哪一份」
- 「share.scene.json 的 timeline.shots[1]：和 shots[0] 重叠（4.2–4.5 秒）」
- 「share.scene.json 的 defaults.camera：没有叫 main 的镜头，有 wide、follow、dock」
- 「shore.scene.json 的 items[3]：这是 version 2 的字段 tags，把 version 改成 2」

服务端探针能查的（格式、字段、引用的文件在不在资产库里）在扫描时就报进完整性问题；要加载模型才知道的（片段在不在、骨头对不对）在查看器和 `bb render` 里报。

### 分期

1. **第一期：文件说了算**。格式（`version: 2` 全部字段）、合成画面设定、时间轴求值、阴影设置；查看器按场景打开、播放、临时切换、存为场景默认、网址参数、画框；`bb render` 的默认值、序列、分镜、逐帧交回、摘要；关系；默认预览设定。交付后 Agent 直接写 JSON 就能做完「分享视频」。
2. **第二期：网页里编辑**。加删成员、编辑灯光、打关键帧、编辑分镜。
3. **第三期**：视频输出（用本机的 ffmpeg，有就能出）、按镜头范围铺阴影、空节点与父子关系、场景引用场景（像预制体一样复用一组摆好的东西）、镜头跟随成员、成员朝着前进方向转、库外的试验场景与临时替换成员。

## 待解决

- 视频输出的确定性：同样的帧和参数，ffmpeg 出的文件是否每次一个字节不差，要实测以后再定能不能承诺。
- 灯光对自定义着色的作用只能经 `from` 一盏一盏接；是否给着色文件一个「全部直射光之和」的通用输入，等有第二个项目要用时再定。
- 几个 `bb render` 同时跑会互相关掉浏览器，和本设计无关，单独修。

## 相关

- version 3（物体挂组件）、场景插件 `bowerbird.scene`、新查看器与时间轴：[`scene-plugin.md`](scene-plugin.md)
- [`builtin-plugins.md`](builtin-plugins.md)「3D 场景」「3D 模型」、[`docs/lookdev.md`](../../../docs/lookdev.md)、[`docs/usage.md`](../../../docs/usage.md)「出图」
- [`api-and-agent.md`](api-and-agent.md)（`bb render`、MCP）、[`web-shell.md`](web-shell.md)（详情页、空格预览）、[`plugin-system.md`](plugin-system.md)（`ProbeResult.relations`、`renderInputs`）
- 代码：`plugins/scene/src/shared/scene/format.ts`（version 1、2）、`plugins/scene/src/shared/v3/`、`plugins/scene/src/shared/read.ts`、`plugins/scene/src/web/runtime/`、`plugins/scene/src/web/render.ts`、`plugins/scene/src/web/thumbnail.ts`、`plugins/scene/src/server/scene.ts`、`packages/three-kit/src/web/lookdev/runtime.ts`
- ADR：[ADR-075](../../decisions/ADR-075-library-looks-and-custom-shaders.md)、[ADR-088](../../decisions/ADR-088-animations-pair-with-models-through-uses.md)、[ADR-109](../../decisions/ADR-109-scene-cameras-and-lookdev-primitives.md)、[ADR-113](../../decisions/ADR-113-scene-is-a-complete-shot.md)、[ADR-114](../../decisions/ADR-114-one-preview-look-everywhere.md)
