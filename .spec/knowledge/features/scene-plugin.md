---
name: scene-plugin
description: 场景插件——场景改成引擎式的物体树挂组件（version 3），单独成内置插件 bowerbird.scene，组件扩展点，层级、检查器与停靠的时间轴；改场景结构、写组件插件或做时间轴时查
metadata:
  type: doc
  status: 已交付
---

# 场景插件：物体挂组件与时间轴

作者看了第一期的场景以后提了三条：

1. 底部时间条太抽象：全是白条，轨道没有名字，不能放大，看不出哪段在放什么动作，还压在画面上。
2. 场景要像引擎：一个个物体，物体上挂组件，镜头、灯、画面设定也是物体。现在的几张平铺的表、靠路径字符串改值，太难用。
3. 场景应该是一个单独的插件，默认就装，在插件页里能看到、能配置。

这份文档把三条合成一个设计。场景的「装下一整个镜头」、打开即所见、`bb render` 的行为（[`scenes.md`](scenes.md)）都不变，变的是**文件的结构**、**代码归哪个插件**、**查看器的样子**。定稿实现以后并回 `scenes.md`，本文删除。

## 背景 / 目标

- **一个心智模型**：Unity 的 GameObject + Component、UE 的 Actor + Component、glTF 的节点树、three.js 的 Object3D 是同一个形状。场景照这个形状写：物体有名字和变换，能嵌套；功能都是组件。会用引擎的人不用再学一套。
- **轨道绑在「物体 → 组件 → 属性」上**（Unity Timeline 的绑定、UE Sequencer 的物体绑定），时间轴左边的轨道头就是这棵树。
- **还是 Agent 写得动的 JSON**，还是不绑定画风：画风留在 LookDev 里，场景只引用、只记改动。
- **旧文件照常能读**，有升级的办法，已有资产库不用手工迁移。
- **场景是一个插件**：在插件页里看得到版本、提供的格式和组件、自己的设置；别的插件可以往场景里加组件类型。

不做：网页里编辑关键帧和片段（第二期，但时间轴按能编辑的样子设计）、预制体和场景套场景、动作之间的过渡混合、组件插件往画面里加自己的三维对象（它给的辅助形状由场景插件代画，见「组件扩展点」）。

## 设计

### 场景文件 `version: 3`

```json
{
  "bowerbird": "scene",
  "version": 3,
  "coordinates": "gltf",
  "defaults": { "camera": "镜头/wide", "time": 0, "size": [1944, 1104] },
  "objects": [
    { "name": "画面", "components": { "volume": { "lookdev": "sample-hd2.lookdev.json", "set": { "resolution.height": 368 } } } },
    { "name": "boy", "position": [-3.05, 0.046, -3.44], "rotation": [0, -54.32, 0], "scale": 0.9509,
      "components": { "model": { "file": "../models/boy.glb" }, "animator": {} } },
    { "name": "镜头", "children": [
      { "name": "follow", "position": [-2.25, 6.48, 8.27],
        "components": {
          "camera": { "projection": "ortho", "height": 2.76, "target": [-2.25, 0.48, -2.12] },
          "volume": { "set": { "resolution.height": 276 } } } }
    ] }
  ],
  "timeline": {
    "duration": 18.533, "fps": 60,
    "tracks": [
      { "object": "boy", "property": "position", "keys": [{ "t": 0, "value": [-3.05, 0.046, -3.44] }] },
      { "object": "boy", "component": "animator", "clips": [{ "clip": "walk", "from": 0, "to": 18.533, "sample": 12 }] },
      { "object": "镜头/follow", "component": "camera", "property": "target", "interp": "step", "keys": [] }
    ],
    "shots": [{ "name": "跟拍", "camera": "镜头/follow", "from": 4.5, "to": 12 }]
  }
}
```

顶层只剩 `bowerbird`、`version`、`name`、`coordinates`、`defaults`、`objects`、`timeline`。`coordinates`、`defaults`（`camera` 改写物体路径）、时间轴的 `duration`、`fps` 和关键帧的写法（`t`、`value`、`interp`）、动作片段的字段，都和 version 2 一样。

#### 物体

| 字段 | 含义 |
|------|------|
| `name` | 必填，不能含 `/`；同一层里不能重名 |
| `position`、`rotation`（度，XYZ 顺序同 version 2）、`scale`（数或三个数） | 变换，相对父物体；不写是 0、0、1 |
| `visible` | 默认 `true`；`false` 时它和它下面的都不画 |
| `tags` | 只在这个场景里给它加的标签，用来匹配 LookDev 的着色规则（同 version 2 成员的 `tags`），子物体继承 |
| `components` | 组件，键是组件类型，值是这个组件的字段；一个物体上同一种组件只能挂一个 |
| `children` | 子物体，跟着父物体动 |

- 没有组件的物体就是分组（像 Unity 的空 GameObject、UE 的大纲文件夹）。
- **路径**：从根起按名字用 `/` 连起来，例如 `镜头/follow`。轨道、分镜、`defaults.camera`、`bb render` 的 `camera` 参数都写路径；整个场景里只有一个物体叫这个名字时，可以只写名字（`follow`），有两个以上时报错并列出它们的路径。

#### 组件

场景插件自带的组件（类型名不带前缀）。别的插件加的组件写成 `插件标识:类型`，见「组件扩展点」。

| 组件 | 字段 | 说明 |
|------|------|------|
| `model` 模型 | `file`（必填） | 资产库里的模型文件，相对场景文件读（同 version 2 成员的 `file`） |
| `animator` 动作 | `clip`、`clipFile`、`speed`、`sample`、`inPlace` | 物体上必须同时有 `model`。不受时间轴控制时按 `clip` 循环播（同 version 2 成员的 `clip`）；有动作轨道时听轨道的。`inPlace` 的算法见 `scenes.md`「动作轨道」 |
| `camera` 镜头 | `projection`、`fov` 或 `height`、`near`、`far`、`target` | 位置是物体的位置。写了 `target` 就看向它（场景坐标），不写就按物体的朝向看（物体的 -Z，同 glTF） |
| `light` 灯 | 同 LookDev 的光，去掉 `id` 和 `position` | 灯的 `id` 就是物体名，点光、聚光的位置是物体的位置；太阳、聚光的 `direction` 仍写在组件里（一个方向比一组欧拉角好写） |
| `volume` 画面 | `lookdev`、`set` | 画面设定，见下 |

#### 画面 `volume`

照 Unity 的 Volume、UE 的 PostProcessVolume：画面设定（LookDev 的光、着色、后期、背景、分辨率）是一个组件。

- **挂在不是镜头的物体上**：全局画面，整个场景只能有一个。`lookdev` 写底子（规则同 version 2 的 `lookdev.base`），`set` 按路径改底子里的值（同 version 2 的 `lookdev.set`）。没有全局画面的场景用默认预览设定（`scenes.md`「默认预览设定」，不变）。
- **挂在镜头上**：只在从这个镜头出画面时生效，例如跟拍时换小一档的内部分辨率。不写 `lookdev` 时以全局画面为底；写了就整份换掉。
- **底子里的灯是全局画面物体的子物体**：在层级里显示为「来自画面设定」。文件里写一个同名的子物体（带 `light` 组件）就是改这盏灯，只写改了的字段；`visible: false` 关掉它。场景里别处的灯是新加的，要写全字段。所有灯的名字在场景里唯一，自定义着色经 `from` 按这个名字接光（同 LookDev）。
- 同一个值几处都改时：时间轴的关键帧 → 镜头上的画面 → 全局画面的 `set` 和灯物体 → 底子。

`set` 里的路径（`post.steps[1].params.pxEdgeDark`）保留：它记的是「对一份外部文件的改动」，Unity 的预制体改动也是这样按属性路径记的。不同的是，人在检查器里看到的是字段，不用读、也不用写路径。

#### 时间轴

- **关键帧轨道**：`object`（物体路径）、`component`（不写就是变换）、`property`，加上 `interp`、`keys`（写法同 version 2）。同一个物体的同一个组件的同一个属性只能有一条轨道。
- **动作轨道**：`{ "object": "boy", "component": "animator", "clips": [...] }`，片段的字段同 version 2 的 `actions`。
- **能打关键帧的属性**由组件类型声明：
  - 变换：`position`、`rotation`、`scale`、`visible`；
  - 镜头：`target`、`fov`、`height`；
  - 灯：`color`、`strength`、`direction`（以及那种灯其余的数、颜色字段）；
  - 画面：`property` 写路径，同 `set` 的键；
  - 模型：没有。
- **值的形状**：同一条轨道的值要同一种形状；画面和灯的路径的轨道只有每一段都是 `step` 时可以不同（不插值），每个值在它那一刻按画面设定检查。
- **交回画面设定**：画面和灯的属性轨道里，`step` 关键帧的值可以写 `null`，意思是「从这一刻起时间轴不管这个值」，用镜头上的画面、全局画面和底子的值。只有 `step` 能写 `null`；变换、镜头、动作和别的组件的属性不能。
- **分镜** `shots`：`name`、`camera`（路径，物体上要有 `camera` 组件）、`from`、`to`。分镜不再带 `set`：只在一段时间里换的画面写成画面上的 `step` 关键帧（开始时写值、结束时写 `null`）；只在某个镜头出画面时换的，挂到这个镜头的 `volume` 上。
- **镜头上的画面按镜头生效**：从哪个镜头出画面就叠哪个镜头的 `volume`。`bb render --param camera=X` 用 X 的；给 `view` 时不用任何镜头上的画面；分镜以外的时刻用 `defaults.camera` 的。

#### 报错

规则同 version 2，version 3 的文件报的位置改成物体路径和组件；version 1、2 的文件照旧说文件自己的字段：`lookdev.base`、`lookdev.set["路径"]`、`lookdev.lights[i]` 和 `lookdev.lights[i].字段`（i 是在文件 `lookdev.lights` 里的位置）、`timeline.tracks[i]`（version 2 的 lookdev 轨道）、`timeline.shots[i].set["路径"]`（这一刻在播的分镜）、只有 version 1 才有的问题说 `lookdev`；只由轨道或分镜的 `set` 点到的灯，说那条轨道或那个分镜。服务端检查、`bb check`、出图、查看器、缩略图、悬停说法一样。version 3 的例子：

- 「share.scene.json 的 镜头/follow 上的 volume.set["resolution.height"]：底子 sample-hd2.lookdev.json 里没有这个值」；
- 「轨道 boy · animator：物体 boy 上没有 model 组件」；
- 「名字 tree 对应 2 个物体：环境/tree、码头/tree，写路径」；
- 「组件 community.audio:emitter 来自没启用的插件 community.audio」（提醒，不是错误：文件照常打开，这个组件不起作用，保存时原样保留）。

### 旧版本与升级

**version 1、2 照常读，不用迁移。** 读进来时在内存里按下表变成物体树，查看器、出图、缩略图、校验都只认一种结构；含义一处不变：默认出图、指定 `camera` 或 `view` 出图、缩略图、悬停、对比页，任何时刻的画面都和 version 2 一样（对比页照旧按文件里写的位置摆，不按时间轴）。技术信息里的物体数把转换出来的「画面」「镜头」也算上。

| version 2 | version 3 |
|-----------|-----------|
| `lookdev`（字符串或 `{base, set, lights}`） | 物体「画面」，挂 `volume { lookdev: base, set }`；`lights` 每一项成为「画面」下的子物体，`id` 是名字，`position` 是物体位置，其余是 `light` 组件 |
| `items[]` | 一个物体：变换、`visible`、`tags` 在物体上，`file` 是 `model` 组件；写了 `clip` 或有动作轨道的再挂 `animator` |
| `cameras.<名字>` | 分组「镜头」下的物体：`position` 是物体位置，其余是 `camera` 组件 |
| 轨道 `item` / `camera` / `lookdev` | `object` + `component` + `property`；`lookdev: "lights.sun.direction"` 成为 `画面/sun` 的 `light.direction`，其余路径成为「画面」的 `volume` 属性 |
| 分镜的 `set` | 全局画面上的 `step` 关键帧（`lights.<id>.<字段>` 落到那盏灯的物体上）：分镜开始时写这个值，结束时写 `null` 交回画面设定；前后相邻的分镜在交界处合并；几个分镜用不同写法改同一个值（`post.steps[1].ev`、`post.steps[01].ev`）合成一条轨道，用第一种写法；同一个值另有 version 2 的 `lookdev` 轨道时，轨道一直在管它，分镜的 `set` 不写（version 2 里也是轨道优先）。不挂到镜头上：分镜的 `set` 按时间生效，镜头上的画面按镜头生效，指定镜头或视角出图时两者不同 |
| `defaults.camera: "wide"` | `"镜头/wide"` |

升级起的名字「画面」「镜头」已被成员用掉时，在后面加数字。

- **升级动作** `bowerbird.scene:upgrade`：网页里选中场景（可以多选）在「⋯」里点，`bb action bowerbird.scene:upgrade`、MCP 同一个动作。先列出每个文件会怎么变（参数 `showJson` 为真时附上升级后的完整内容），`confirm` 为真才写；写由内核做（动作交回新内容，见 ADR-118），和网页里替换内容一样留执行者、记版本、发改动事件，GUID 不变。动作把读到的内容的哈希一起交回，文件在预览和写回之间被改过，那个文件不写，说明重新运行。已经是 version 3 的跳过并说明。
- **网页里保存旧版本的场景**：改的东西旧版本写得下（拖动物体、镜头、存为场景默认）就照原版本写，version 1 改默认镜头或画面设定写成 version 2；写不下（拖动「画面」「镜头」分组、加了子物体、挂了新组件）才升到 version 3，并提示一次（ADR-113 第 4 条）。转换写不下的东西报错、不写。
- **网页里保存镜头**：镜头的位置按它父物体此刻的变换换算成相对父物体的值再写；父物体这一刻被轨道控制时不让存，说明原因。
- 生成场景的脚本（例如澄湖日记的 `look-share.mjs`）继续写 version 2 不受影响，什么时候改写 version 3 由项目自己定。

### 插件怎么分

现状：场景的格式、查看器、时间条、出图、缩略图都在 `bowerbird.model` 里，和模型、动作共用一套三维代码，查看器的一个文件里对场景分支了十几处。插件之间现在**不能互相依赖、不能定义自己的扩展点、不共用 three.js**（每个插件各打包一份，ADR-030），ADR-086 当初就因此没把动作拆成单独的插件。

**采用「甲：场景插件 + 共用三维底座」**：

| 放在哪 | 管什么 |
|--------|--------|
| `@bowerbird/three-kit`（新包，不是插件，构建时打进用它的插件，同 `@bowerbird/pipeline-kit`） | 读 glb、glTF、FBX，配对动作和原地走，舞台，LookDev 的解析和运行，预览设定的取法，出图的分帧 |
| `bowerbird.scene`（新的内置插件，常开） | 格式 `scene`（`*.scene.json`）、场景查看器（层级、检查器、时间轴）、场景的出图、缩略图和悬停播放、升级动作；自带组件：模型、动作、镜头、灯、画面；定义「组件」扩展点 |
| `bowerbird.model` | 模型和动作文件：识别、信息、缩略图、单个模型的查看器、LookDev 目录、预览设定（`lookdev`、`lookdevByFolder`、`thumbnails`） |

- 模型、动作组件是场景插件自带的，和 Unity 的 MeshRenderer、Animator 是引擎自带一个道理；它们用 three-kit 里同一份读模型的代码，所以场景里的模型和单独打开时一样。
- 场景没有全局画面时要用 `bowerbird.model` 的预览设定，缩略图档位也跟它走。场景插件在清单里**声明读** `bowerbird.model` 的设置（只读），不搬设置。
- 两个插件都从 three-kit 打包，页面里会有两份三维代码，和现在每个插件各带一份一样。

为此插件开发包和内核加两样通用的能力，内核仍然不认识场景，也不引用哪个插件：

1. **插件自己定义扩展点**：清单里写 `extensionPoints`，别的插件在 `contributes` 里用 `定义者标识:扩展点` 往里加。定义的插件没启用时，这些贡献不生效，也不报错；不需要声明依赖。
2. **声明读别的插件的设置**：清单里写 `reads: { "settings": ["bowerbird.model"] }`，服务端 `ctx.settingsOf(id)`、网页 `shell.settingsOf(lib, id)` 只读；插件页列出它读了谁的设置。

没采用的：

- **乙：场景插件当三维宿主，模型插件挂在它下面**。三维引擎、LookDev、预览设定都归场景插件，打开一个 glb 等于打开「只有一个物体的场景」，模型插件只认文件、往场景里加模型和动作组件。最像引擎，组件插件第一天就能画东西；但要做插件依赖（启用顺序、不能单独停用被依赖的、版本检查）和插件之间共用 three.js（推翻 ADR-030），预览设定要从 `bowerbird.model` 搬到 `bowerbird.scene`（读的时候兼容旧位置，保存时改写）。甲的文件格式、组件扩展点和界面都不用改就能走到乙，所以先做甲，等有第三方组件真要画三维的东西时再评估。
- **丙：不拆，模型插件的设置页分成「模型」「场景」两块**。最省事，但插件页上还是一个插件，组件也没法由别的插件加，不满足作者的第三条。

### 组件扩展点

场景插件定义扩展点 `bowerbird.scene:components`。

清单里（服务端据此校验场景文件，`bb` 和 MCP 不开浏览器也能查错）：

```json
"contributes": {
  "bowerbird.scene:components": [
    {
      "id": "emitter",
      "displayName": "音效点",
      "icon": "volume",
      "fields": "./components/emitter.schema.json",
      "animatable": ["volume", "pitch"],
      "requires": []
    }
  ]
}
```

- 场景文件里写成 `"community.audio:emitter": { ... }`，字段按 `fields`（JSON Schema）检查。`fields` 写文件路径时相对组件插件自己的文件夹读（服务端的贡献带着贡献方插件的文件夹 `root`），不能出这个文件夹；网页里只用直接写在清单里的 `fields`，写成路径的按原样显示字段。
- `animatable`：时间轴上能绑哪些字段；只能是数、数组、`#RRGGBB` 颜色、布尔。
- `requires`：同一个物体上必须还有的组件（例如要有 `model`）。

网页模块里（可选）：

- `Inspector`：检查器里这个组件的面板（React）。不给就按 `fields` 自动生成：数字框、三个数一组、颜色、开关、下拉。
- `gizmo(fields)`：返回要在画面里画的辅助形状（点、线、框、球、箭头、文字），由场景插件用自己的 three.js 画，选中时高亮。组件插件这一期**不能**往画面里加自己的三维对象（要共用 three.js，见「乙」）。

自带的五种组件也按同一套声明，所以检查器、时间轴、校验只有一条路。

### 场景插件的设置

| 设置 | 范围 | 取值 |
|------|------|------|
| 时间显示 `timeDisplay` | 本机 | `seconds`（10.07 s · 第 604 帧，默认）、`timecode`（00:00:10:04）、`frames`（604） |
| 滚轮 `wheel` | 本机 | `scroll`（滚轮左右移、⌘/Ctrl＋滚轮缩放，默认，同 UE、剪辑软件）、`zoom`（滚轮缩放、Shift＋滚轮左右移，同 Unity Timeline） |
| 时间轴默认 `timelinePanel` | 本机 | `open`（默认）、`folded` |

场景查看器不改模型插件的设置：没有全局画面时用的默认预览设定，在「3D 模型」的插件设置里改，查看器里给一个链接过去（ADR-116）。

预览设定和缩略图档位留在 `bowerbird.model`：它们管的是「这个库的 3D 东西默认长什么样」，模型和场景一起用。写了全局画面的场景，缩略图总是按场景画（ADR-114 第 3 条，不变）。

插件页里场景插件一行显示版本、「内置」、格式 `JSON（*.scene.json）`、自带的五种组件、别的插件加的组件、「读取：3D model 的设置」；点「插件设置」到上表。和其余内置插件一样常开，不能停用（见「待解决」）。

### 查看器：层级、检查器、时间轴

版式用 W2（UE 式）：画面最大，右边一栏上「大纲」下「细节」，时间轴停靠在画面下面（ADR-117）。

- **选中联动**：在画面里点物体、在层级里点、在时间轴的轨道头点，三处同时选中同一个物体，检查器跟着换。
- **画面上的图标**：镜头和灯的图标只给选中的物体和大纲里指着的那一行显示，什么都没选就不显示；图标是它那类的符号（镜头或灯）。
- **工具栏**：一行放不下时按量出的宽度一级一级收，收到放得下为止，按钮上的字不折行、不截：转台和尺寸收进「⋯」→ 对比方式收进「⋯」→ 出图只剩图标 → 透视与正交收进「⋯」→ 拖动方式收进「⋯」→ 镜头只剩图标 → 通道只剩图标。只剩图标的按钮名字在提示里；「⋯」里收起的选项照样能用，选了就关菜单。放得下时（1440 宽、信息栏开着）一样不收。
- **临时提示**：放在视图坐标轴旁边，一行放得下就一行，放不下折成几行；不论一行还是几行，都不能盖住画面的五分之一以上，盖得多就收成一个图标（文字在提示里，两个按钮变成图标按钮），放在画面左上角、坐标轴旁边，那里也放不下就放到坐标轴下面靠左。同时有别的提示（场景打不开、成员缺失、顶点色）时，图标放到坐标轴下面，和它们一起居中。不截在半句。
- **大纲**：物体树，每行右边是它挂的组件的小图标，有轨道的带一个关键帧标记；底子来的灯标「来自画面设定」；能搜索、能折叠。
- **细节**：顶上是勾选框（`visible`）、名字、路径、标签；下面一个组件一节：变换在最前，其余按文件里的顺序；每节标出是哪个插件的组件，能折叠，「⋯」里有「复制值」，画面和底子灯的改动有「还原到底子」。
  - 三个数一组（位置、旋转、缩放、看向）：三个数整个放得进名字右边就放在右边；放不进就挪到名字下面，占满整行，还是三个一排；再放不进就一个数一行。数永远显示全，不加省略号。
  - 正被时间轴控制的值是蓝底，旁边的菱形实心表示这一刻正好有关键帧。
  - 画面里的值显示底子的值，改过的左边一道蓝线并注明底子是多少。
  - 第一期能改的同现在：拖动和数值编辑物体、镜头的变换（没有轨道控制时），保存写回文件；其余只读，第二期全部可改（加组件、打关键帧、拖片段）。
- **时间轴**：停靠在画面下面，不压画面；能收成只剩一行播放条。默认按行数定高，最多占查看器一半，画面只让出场景画幅外的黑边时可以再高，画面至少留 160 像素；拖动分隔条改高度，按浏览器记住，双击分隔条回到默认高度。
  - 播放条窄的时候依次不显示：帧率、分镜的镜头、缩放滑块、总帧数、缩放按钮；当前时刻、当前帧和当前分镜一直显示全，再窄就把读数单独放一行。
  - 时间轴和细节说同一个字段用同一套名字：画面设定的路径说成「画面 · 分辨率 · 高」「画面 · 灯 · sun · 强度」，不认识的路径照原样写。轨道名一栏放不下时先去掉值、条数，再从前往后去掉轨道名的前一段，不截半个词，全文在提示里。
  - 第一行固定是「镜头切换」：每段分镜一个色块，写分镜名、镜头路径和时长，当前这段描边；块窄时先去掉时长，再去掉镜头，分镜名最后去掉，全文在提示里；双击一段把时间轴放大到这一段。
  - 下面按物体分组：物体 → 组件 → 属性，能折叠；物体那一行把它所有轨道的关键帧并在一起。轨道头写名字和播放头所在时刻的值。
  - 动作片段是一个有名字的块：「walk 循环 7.9 圈 · 每秒 12 个姿势 · 原地走 关」，每圈一条细分隔线。
  - 关键帧：在屏幕上离得比 7 像素近的并成一组；一组宽不到 16 像素画一个菱形，再宽画成一段斜纹，写「逐帧 N 个」；放大到分得开时一个个画。
  - 缩放：⌘/Ctrl＋滚轮或双指捏合（以鼠标处为中心）、右上的滑条、「适合」按钮；底下的范围条拖两头缩放、拖中间平移；滚轮或触控板左右移。最大放到一帧 10 像素。
  - 刻度按缩放自动换（秒、半秒、帧）；播放头是一条贯穿各轨道的线，头上写「10.07 s · 604」，拖动它擦洗，点刻度跳过去；←、→ 一帧一帧走。
  - `defaults.range` 以外的时间画成浅灰。
  - 轨道区用 canvas 画，轨道头用 DOM；一份场景一万个关键帧时拖动、缩放保持每秒 60 帧。

时间轴用 A（序列器式），加上 E 的「双击分镜放大到这一段」，缩放画法照 F。

### 已有资产库怎么迁移

- **`library.json` 不用动**：常开的内置插件不用声明也会启用，`bowerbird.model` 的设置原地不动，场景插件自己的设置都是本机的、有默认值。
- **已登记的场景资产**：格式还是 `scene`，改由 `bowerbird.scene` 认领。`bowerbird.model` 升一个版本，内核据此对场景重新识别一次，缩略图因插件标识变了各重画一次；GUID、`.bmeta`、关系不变。
- **场景文件不动**：直到有人跑升级动作或在网页里做了旧版本写不下的改动。

## 待解决

- 镜头名很长时，没收起的镜头按钮仍然截在按钮的最大宽度，全名在下拉里。
- 插件页改了场景插件的设置（时间显示、滚轮、时间轴展开），已经打开的查看器不跟着变，下一个打开的才用新设置：外壳还没有「插件设置改了」的通知。
- 组件的 `fields` 写成文件路径时，网页读不到这个文件，细节里按原样显示字段，只在服务端检查。

- 场景插件要不要能停用。内置插件现在要么常开、要么可选（默认关，ADR-104）；「默认开、能关」要加第三种状态，关掉以后 `*.scene.json` 会变回普通 JSON 文档。先不做。
- 组件插件什么时候能画自己的三维对象：要先定插件之间怎么共用 three.js（乙）。

## 相关

- [`scenes.md`](scenes.md)（version 1、2 的写法、打开即所见、出图、默认预览设定）、[`plugin-system.md`](plugin-system.md)（扩展点、清单）、[`builtin-plugins.md`](builtin-plugins.md)「3D 模型」、[`engineering.md`](engineering.md)（包的依赖方向）
- ADR：[ADR-115](../../decisions/ADR-115-scene-objects-with-components.md)、[ADR-116](../../decisions/ADR-116-scene-plugin-and-component-extension-point.md)、[ADR-117](../../decisions/ADR-117-scene-viewer-hierarchy-inspector-timeline.md)；先前的 [ADR-030](../../decisions/ADR-030-plugin-web-shared-runtime.md)、[ADR-086](../../decisions/ADR-086-animation-format-in-the-model-plugin.md)、[ADR-113](../../decisions/ADR-113-scene-is-a-complete-shot.md)、[ADR-114](../../decisions/ADR-114-one-preview-look-everywhere.md)
- 代码：`plugins/scene/src/shared/v3/`（格式、转换、回写、合成画面的输入、按时刻求值）、`plugins/scene/src/shared/read.ts`、`plugins/scene/src/web/runtime/`、`plugins/scene/src/web/viewer/`、`plugins/scene/src/web/workspace/`（大纲、细节、时间轴）、`plugins/scene/src/server/`（读、校验、组件扩展点、升级动作）、`packages/three-kit/`
