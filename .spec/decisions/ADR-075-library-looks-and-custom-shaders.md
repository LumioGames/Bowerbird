# ADR-075：模型查看器按 LookDev 出画面：内置一套默认 PBR，资产库文件与插件都能自定义

- 状态：生效
- 日期：2026-11-28

## 背景

模型查看器现在只有一种画法：three.js 的 PBR，加四种代码生成的环境（工作室、日落、阴天、夜晚）。

但游戏项目各有自己的出图方式。有的用 PBR，但有自己的 HDR、曝光和调色；有的用风格化的光照，根本不是 PBR。在资产库里看到的模型和游戏里不一样，资产库就没法用来判断「这个模型放进游戏对不对」（builtin-plugins.md「限制」第一条）。

起因是一个内部游戏项目的渲染需求：天光托底、一盏固定的太阳、一个高光，在 gamma 空间算，不做色调映射，后期是 Babylon 7 的默认渲染流程。作者要求游戏、项目自己的模型台、Bowerbird 三处共用一套光照和着色。

本机先做通了一个只服务这个项目的版本（「游戏画面」通道）。同一个模型、同一朝向，它和游戏渲出来的平均色是 (158,128,100) 对 (159,131,102)，差的是整屏的泛光和锐化。

本条不照这一个项目做，而是把「模型怎么画到屏幕上」做成一个通用的组件，叫 **LookDev**，和 Blender、Substance Painter（下称 SP）、UE 里的叫法一样。它分两层：
- 内置一套好用的默认 PBR，参考 Blender、SP、UE；
- 用户可以自定义：写资产库里的文件，或者装插件。

## 决策

### 1. LookDev 是什么

一份 LookDev 说清「这个项目怎么把模型画到屏幕上」，分五部分：光、着色、后期、背景、颜色与坐标。

- **一份 LookDev 就是一套参数预设。** 渲染器只有一个，换预设只是换这五部分的参数，例如「PBR 工作室」「Blender PBR」「白天晴天」。
- **预设能切换，也能调**：
  - 查看器里任何地方都能换预设：详情里的查看器、卷帘和斜切的每一路、对比视图（见 9、10）；
  - 每份预设都能在面板上调参，调过的和原来的可以卷帘对比（见 9）。
- **预设有三种来源，格式相同，都出现在同一个列表里**：
  - 模型插件内置的几份；
  - 资产库里的 `*.lookdev.json` 文件；
  - 本机装的插件带来的：一个插件就是一个预设仓库，可以带一份或很多份预设（连同它们的着色文件），装上就出现在列表里，卸掉就没了（见 8）。
- 内置的那几份也用同一种 JSON 写，用户可以照着它写自己的。
- 名词和参数的含义尽量照 Blender 和 SP。两者不一致的地方，照 Blender。

### 2. 默认 LookDev（内置）

参考 Blender 的 LookDev、SP 的默认环境、UE 的默认光照：

| 项 | 默认 |
|----|------|
| 颜色 | 线性空间算，贴图按 sRGB 解码 |
| 环境光 | 一张 HDR 环境图，可以旋转、调强度 |
| 主光 | 一盏可选的平行光，带阴影 |
| 曝光 | 0 EV，不做自动曝光 |
| 色调映射 | ACES；可选 AgX、中性、无 |
| 后期 | 只开抗锯齿；泛光、暗角、调色都备着，默认关 |
| 背景 | 环境图，可以调不透明度、模糊；可选纯色、透明 |

- 内置六份，每份一张 Poly Haven 的 CC0 HDR（1K）：工作室（默认）、室内、室外晴天、阴天、日落、夜晚。见 [ADR-078](ADR-078-bundled-cc0-hdri.md)。
- 现在的四种代码生成的环境去掉。资产库设置里存过的 `defaultEnvironment` 按名字对到同名的内置 LookDev：工作室、日落、阴天、夜晚都有同名的一份。

### 3. 文件格式

```jsonc
{
  "bowerbird": "lookdev",              // 固定值，认出这是 LookDev
  "version": 1,
  "name": "白天晴天",
  "space": "gamma",                    // linear（默认）| gamma，见 7
  "coordinates": "gltf",               // blender（默认）| gltf | unity | babylon | unreal，见 7

  "lights": [                          // 见 4
    { "id": "sky", "type": "hemisphere", "sky": "#FFFBF2", "ground": "#BCC79E", "strength": 0.74 },
    { "id": "sun", "type": "sun", "color": "#FFEFD2", "strength": 1.15, "direction": [0.42, -1, -0.3] }
  ],

  "shading": {                         // 见 5
    "default": {
      "shader": { "file": "project-look.glsl", "entry": "projectShade", "inputs": ["baseColor", "normal", "viewDir"], "space": "gamma" },
      "params": {
        "projectHemiSky": { "from": "sky.sky" }, "projectHemiGround": { "from": "sky.ground" }, "projectHemiI": { "from": "sky.strength" },
        "projectSunColor": { "from": "sun.color" }, "projectSunI": { "from": "sun.strength" }, "projectSunDir": { "from": "sun.direction" },
        "projectDiffuse": [0.92, 0.92, 0.948], "projectEmissive": 0.18, "projectSpecular": 0.08, "projectSpecPower": 24
      }
    },
    "rules": [
      { "match": { "file": "boat*" }, "params": { "projectDiffuse": [1, 1, 1.03], "projectEmissive": 0.22 } }
    ]
  },

  "post": {                            // 见 6
    "preset": "babylon",
    "values": {
      "samples": 4,
      "bloomEnabled": true, "bloomThreshold": 0.99, "bloomWeight": 0.32, "bloomKernel": 64, "bloomScale": 0.5,
      "exposure": 1.1, "contrast": 1.04, "toneMappingEnabled": false,
      "vignetteEnabled": true, "vignetteWeight": 0.7, "vignetteStretch": 0.5, "vignetteColor": "#0D383D", "vignetteCameraFov": 0.6,
      "globalSaturation": 10,
      "sharpenEnabled": true, "edgeAmount": 0.18
    }
  },

  "background": {                      // 见 6.5
    "shader": { "file": "project-sky.glsl", "entry": "projectSky", "inputs": ["viewDir"], "space": "gamma" }
  }
}
```

- **校验**：
  - 读的时候逐项查，不对就报错，写清是哪个字段、为什么，例如 `shading.rules[0].params.projectDiffuse：着色文件里是 vec3，要三个数`；
  - 看不懂的字段也报错，不忽略；
  - 不回退到默认 LookDev。
- 格式写成 JSON Schema，放在模型插件里，用户文档链到它。

### 4. 光

光只在 LookDev 里写一处。内置 PBR 直接用它；自定义着色把自己的 uniform 接到它上面（见 5）。

| `type` | 参数 | 对应 |
|--------|------|------|
| `environment` | `hdr`（资产库路径，或内置名如 `builtin:studio`）、`strength`、`rotation` | Blender 的 World / HDRI，SP 的环境图 |
| `hemisphere` | `sky`、`ground`、`strength`：朝上的面受天色，朝下受地色，中间按法线混合 | Babylon、three.js 的半球光 |
| `sun` | `color`、`strength`、`direction`、`shadow` | Blender 的 Sun |
| `point` | `color`、`power`（瓦）、`position`、`radius` | Blender 的 Point |
| `spot` | 同 `point`，加 `direction`、`angle`、`blend` | Blender 的 Spot |

- 每盏光有 `id`，可以不止一盏。
- `follow`：`world`（默认，固定在世界里，和 UE、SP 一样）或 `camera`（跟着视角转，同 Blender LookDev 的「World Space Lighting」关掉时）。
- 阴影：插件为开了 `shadow` 的平行光算好阴影图。内置 PBR 直接用；自定义着色通过 `shadow` 字段拿到（见 5）。

### 5. 着色

**着色方式**

- 内置：`pbr`（和默认 LookDev 一样，three.js 的标准材质），`unlit`（只显示底色）。
- 资产库里的 GLSL 文件。
- 本机插件登记的，按 `插件标识:名字` 选（见 8）。

**按规则挑**

- `shading.default` 是默认的着色方式和参数。
- `shading.rules` 从上往下找，第一条对得上的生效。规则可以换着色方式（`shader`），也可以只改几个参数，没写的照 `default`。
- `match` 的条件都满足才算对上：
  - `file`：文件名；
  - `path`：资产库里的路径，可以按文件夹配；
  - `tag`：资产带这个标签；
  - `material`：模型里的材质名。
- `file`、`path`、`material` 用 glob，只认 `*` 和 `?`，不分大小写。匹配按模型里的每个材质分别做。

**自定义着色文件**

着色文件只管「这一点是什么颜色」。插件做好其余的：骨骼蒙皮、变形动画、分屏的区域裁剪、透明裁剪、正反面、阴影。

插件能交给着色函数的字段：

| 字段 | 类型 | 是什么 |
|------|------|--------|
| `baseColor` | vec3 | 底色贴图 × 底色系数 |
| `alpha` | float | 透明度 |
| `normal` | vec3 | 世界空间法线，已算上法线贴图，背面已翻过来 |
| `geometryNormal` | vec3 | 同上，不带法线贴图 |
| `viewDir` | vec3 | 从表面指向镜头 |
| `position` | vec3 | 世界坐标 |
| `uv`、`uv1` | vec2 | 第一、二套 UV |
| `vertexColor` | vec4 | 第一组顶点色，没有时为 1 |
| `roughness`、`metalness`、`occlusion` | float | 模型材质里的值，没有遮蔽时为 1 |
| `emissive` | vec3 | 模型材质里的自发光 |
| `shadow` | float | 第一盏开了阴影的平行光，0 是全挡住，1 是没挡住；没有时为 1 |

- **接法**：`shader.entry` 是函数名，`shader.inputs` 是按顺序要的字段。函数返回 `vec3` 颜色，或 `vec4`（第四个分量当透明度）。
  - 着色文件里不出现 Bowerbird 的名字，游戏引擎可以原样拿去用。
- **参数**：着色文件自己声明 uniform。
  - 参数类型看文件里的声明，LookDev 里只给值：数、数组、`#RRGGBB` 颜色，`{ "texture": "资产库路径" }` 贴图，或 `{ "from": "光的id.参数" }` 接到某盏光上。
  - 文件里声明了却没给值，或者给了值文件里却没有，都报错，写清是哪个名字。
  - 接到光上的参数，面板上拖主光方向时一起变。
- **颜色空间**：`shader.space` 说着色函数在哪个空间算，插件按它换好输入、换回输出（见 7）。
  - `#RRGGBB` 颜色在 gamma 着色里按原值给，在线性着色里先解码再给。
- **编译失败**：报着色文件的文件名和行号（插件拼进去的行不算），附上浏览器给的那句错误。

### 6. 后期

后期是一串排好顺序的步骤，从上往下做。各引擎的顺序不同，同样的数值换个顺序结果就不同，所以顺序也写进 LookDev。

**内置的步骤**（每一步的算法写进用户文档）：

| 步骤 | 参数 |
|------|------|
| `antialias` | 多重采样倍数，或 FXAA |
| `bloom` | 阈值、强度、模糊范围、缩小倍数：亮度超过阈值的像素提出来，缩小、模糊，按强度加回去 |
| `exposure` | EV |
| `tonemap` | ACES、AgX、中性、Reinhard、无 |
| `color` | 对比度、饱和度、曲线 |
| `lut` | 资产库里的 `.cube` 调色表 |
| `vignette` | 强度、范围、颜色 |
| `sharpen` | 边缘强度：原色减去「上下左右四个邻像素之和 − 4 × 原色」的若干倍 |

**自定义的步骤**

- 资产库里的 GLSL 文件：函数拿到上一步的整张画面、这一点的屏幕坐标和画面大小，返回新颜色。参数的写法同着色文件。
- 本机插件登记的，按名字选（见 8），例如景深、描边。

**写法有两种**

- `post.steps`：自己排一串步骤，每步写类型和参数。
- `post.preset` 加 `post.values`：选一个引擎预设，填上数值。
  - 预设就是那个引擎默认渲染流程排好的一串步骤。
  - 参数用那个引擎自己的属性名和含义，数值可以直接从引擎代码里抄。

**第一期带两个预设**

- `babylon`：Babylon 7 的 DefaultRenderingPipeline（不开 HDR）。
- `three`：three.js 的 EffectComposer 默认组合。
- 两者都对照源码逐步核实：Babylon 对 7.54.3，three.js 对插件用的版本，做到同样的数值出同样的图。
- 实现时先对照 Babylon 源码定出步骤顺序，写进用户文档。现在知道的是：泛光在图像处理（曝光、暗角、对比度、饱和度）之前，锐化在之后。
- Unity URP 和 UE 的后期内部细节多，留到有项目要用时再加。在那之前，用 `post.steps` 自己排来近似。

**分屏对照**：每一路 LookDev 各自把后期完整做一遍，再按区域拼起来。泛光和暗角按整张画面算。

**颜色空间**：每一步在规定的空间里做，插件在步骤之间转换。例如泛光在色调映射之前，在线性空间里做。

### 6.5 背景

照 Blender 和 SP，内置只有三种：

| `type` | 参数 |
|--------|------|
| `environment` | `opacity`、`blur`、`strength`；旋转跟着环境光，不单独设 |
| `color` | `color`；环境图不透明度调低时，露出来的也是它 |
| `transparent` | — |

- 背景只是画出来看的，不参与打光。
- 其余背景走自定义：`background.shader` 指向资产库里的 GLSL 文件，插件给它视线方向等字段，它返回那个方向的颜色。也可以用插件登记的背景。
- 背景默认也过后期，和两个工具一样；`background.post: false` 时不过。
- 接阴影的地面、网格、尺寸线、包围盒是查看器的辅助显示，不属于 LookDev，画在后期之后。

### 7. 颜色与坐标

**工作空间**：整份 LookDev 写一次 `space`。

- `linear`（默认，同 Blender、SP）：贴图解码到线性再算，最后由色调映射转成屏幕颜色。缓冲用半浮点。
- `gamma`：给老式游戏渲染用（Babylon 不开 HDR、Unity 的 Gamma 模式）。贴图按 sRGB 原值算，不做色调映射，缓冲用 8 位。
- 着色文件、后期步骤、背景各自声明自己的 `space`，和整份不一致时插件在边界上转换。

**贴图**：照 glTF 和 SP 的约定，用户不用设。

- 底色、自发光按 sRGB 读。
- 法线、粗糙度、金属度、遮蔽按原值读。

**输出**：只出 sRGB。

**坐标与单位**：LookDev 里的方向、位置、强度，按 `coordinates` 的写法读，插件换算。

| 写法 | 朝上 | 手性 | 长度 |
|------|------|------|------|
| `blender`（默认） | Z | 右手 | 米 |
| `gltf`（与 three.js 相同） | Y | 右手 | 米 |
| `unity`、`babylon` | Y | 左手 | 米 |
| `unreal` | Z | 左手 | 厘米 |

- 强度照 Blender 的单位：平行光的 `strength` 和 Blender Sun 的 Strength 是同一个数，点光、聚光的 `power` 是瓦。
- 模型文件本身照旧按它的格式读，只换算 LookDev 里写的数。
- 交给自定义着色的方向一律换成 three.js 的世界坐标（Y 朝上、右手），和法线、视线方向在同一个坐标里。强度原样给，不换算。

### 8. 插件带来的 LookDev 与部件

- 插件开发包的网页接口加一项，网页插件可以登记两样东西：
  - **预设**：一份或很多份，格式同资产库文件，着色文件随插件包走。装上插件就出现在查看器的列表里，和别的预设一样能切换、能调参。适合一个团队、一个引擎或一类画风的一组预设，装一次每个资产库都能用。
  - **部件**：着色方式、后期步骤、背景三类，每个有名字、参数说明和实现。LookDev 文件里写 `插件标识:名字` 选用。
- 插件带的预设名字是 `插件标识:名字`，资产库设置也可以把它设成默认。
- 实现用 GLSL 片段，加一段描述「画几遍、每遍读什么写什么」的声明，不交出 three.js 对象。理由：插件之间不共用 three.js 实例（ADR-030 只共用 React 和开发包）。
  - 描边这类要多画一遍的，在声明里写「再画一遍、只画背面、顶点沿法线外推」。
- 内置的着色方式和后期步骤也经这个接口登记，和第三方插件走同一条路（ADR-003）。
- 选了一个没装的插件的 LookDev 或部件时，按读不出处理：报「缺少插件 `插件标识`」。

### 9. 查看器

- **切换**：「查看选项」面板「环境」一节里，原来选环境的那一排换成选 LookDev 预设，列出三种来源的全部预设，按来源分组：内置、资产库、各个插件。选中就换。
  - 资产库里的 HDR 文件照旧列在这里，选中等于用当前预设换上这张 HDR。
- **调参**：面板按当前预设的内容列出它的参数，每份预设都能调，不分来源：
  - 光：每盏光的颜色、强度、方向（平行光用现在的方向圆盘）、阴影开关，环境图的旋转和强度；
  - 着色：着色文件的参数，数用滑块，颜色用取色，贴图用资产选择器；
  - 后期：每一步的开关和参数；
  - 背景：类型和参数。
  - 加减后期步骤、改顺序、换着色文件，在配置文件里改。
- **调过的预设**：一调参，列表里就多出一项「<预设名>（已修改）」，原来那份还在。
  - 两份可以分别放在卷帘或斜切的两边，看改之前、改之后，例如只改了泛光的阈值。
  - 「保存」：资产库里的预设写回它的文件；内置和插件的预设不能改原文件，保存时另存成资产库里的一份新预设。
  - 「还原」：丢掉改动。
  - 没保存的改动只在这台电脑的这个页面里，关掉就没了；关之前会提示。
- **资产库默认**：资产库设置 `lookdev`（随资产库走）取代 `defaultEnvironment`，值是内置名、资产库路径或 `插件标识:名字`，默认 `builtin:studio`。
- **通道**：
  - 「完整渲染」就是用当前 LookDev 预设画；
  - 基础色、法线等调试通道照旧绕过 LookDev，直接看材质的值；
  - 不另设「游戏画面」通道。
- **对照**：卷帘和多通道斜切的每一路，除了选通道，还能任意选用哪份预设，包括调过还没保存的。所以能把自定义的和默认 PBR 对照，也能把改之前和改之后对照。
- **读不出时**：显示报错的那一句（哪个文件、哪个字段或哪一行），不回退到默认 LookDev。
- **改了就刷新**：LookDev 文件、它用到的着色文件、贴图、HDR、调色表在磁盘上改了，开着的查看器重新读、重新编译、重画。
  - 插件开发包的网页接口加一个资产变更的订阅，转发外壳已有的事件流。
  - 改出错时保留上一次能用的画面，同时显示错误；改对了自动恢复。

### 10. 对比视图

- 模型对照四视图、模型与模型对比，顶栏多一个「LookDev」下拉，列表同查看器（含调过还没保存的），默认用资产库设置的那份。
- 对照四视图时，镜头本来就是正交的正、侧、背、顶，LookDev 照用。

### 11. 缩略图

- 资产库设置 `thumbnailLookdev`（随资产库走，默认关）：
  - 关着时，缩略图和摘要图用内置的「工作室」，和现在一样中性；
  - 开着时，用资产库默认的那份 LookDev。
- 缩略图仍是透明底：只做着色和逐像素的步骤（曝光、色调映射、调色、调色表），不画背景，不做泛光、暗角、锐化——这几项要有背景才对。摘要图不透明，背景和后期照做。
- 缓存键多一行「渲染输入」：这次渲染读到的 LookDev 相关文件的指纹，加这两个设置的值。
  - 其中任何一个变了，缩略图按新键重新懒渲染（ADR-025）。
  - 服务端的格式接口加一个可选函数，格式插件用它报出渲染输入；内核记下哪些资产依赖哪些文件，这些文件一变，就重算那些资产的键。

### 12. 该内部游戏项目的旧文件怎么迁

`project-look` 第 1 版改写成本格式，插件里不兼容读旧格式：
- 那是一个项目自己定的格式，读它的代码不该进通用插件；
- 要迁的只有一份文件。

用户文档写逐字段的对照，并附上迁好的完整文件：
- `space: "gltf"` → `coordinates: "gltf"`；另加 `space: "gamma"`。
- `lights.hemi`、`lights.sun` → `lights` 里的 `hemisphere`、`sun` 两盏；`intensity` 改名 `strength`。
- `shader` 与 `materials.default` → `shading.default`：`entry: "projectShade"`、`inputs: ["baseColor","normal","viewDir"]`，`project*` uniform 接到光上或直接给值。
- `materials.<名>` 带 `match` 的 → `shading.rules` 的一条，`match` 写成 `{ "file": … }`。
- `post` → `post.preset: "babylon"`，数值按 Babylon 的属性名写进 `values`。
- `sky` → 一个背景着色文件：按视线的高低角在天顶、中段、地平线、雾色之间渐变，跟着镜头转，和游戏里的天空一样。
- `project-look.glsl` 不用改。里面的 `projectPost` Bowerbird 不再调用，后期由预设做。

项目的模型台和游戏读的是同一份文件，要跟着改成读新格式。那是项目仓库的事，本条只给迁移说明。

### 13. 不做的

- **按文件夹换一整份 LookDev**：同一份里的 `match.path`、`match.tag` 已经能给不同文件夹、标签配不同的着色和参数。时段、天气这类整份换的，由人在面板上选。
- **广色域输出、OCIO 配置**：只出 sRGB，以后要再加。
- **Unity URP、UE 预设**：见 6。

## 替代方案与否决理由

- **只照该内部游戏项目做（本机版）**：后期顺序定死成 Babylon，坐标只认 glTF，光只是着色文件里的几个参数。换个引擎、换个画风的项目就用不上。
- **定死一组函数名和 uniform 名（如 `bbShade`、`bbSunDir`）**：同一个着色文件就不能原样拿到游戏引擎里用，每个项目都要多维护一份适配。
- **插件替着色文件声明 uniform**：文件里就少了声明，拿到别的引擎编不过。
- **逐像素后期写在着色文件里（本机版的 `projectPost`）**：泛光在图像处理之前，逐像素后期必须放在整屏后期里、泛光之后，才对得上 Babylon。
- **内置天空渐变、屏幕渐变、图片背景**：Blender 和 SP 都没有；需要的走自定义背景。
- **只做资产库文件，不做插件部件**：描边、景深这类 GLSL 一个函数做不到的效果就没有出路。
- **插件部件直接交出 three.js 对象**：插件之间不共用 three.js 实例，交出来的对象用不了。
- **兼容读 `project-look`**：理由见 12。

## 兼容影响

- knowledge/features/builtin-plugins.md：3D 模型一节的渲染、通道、分屏、环境、灯光、对比视图、缩略图、设置、限制第一条。
- knowledge/features/plugin-system.md：网页接口加 LookDev 部件登记和资产变更订阅；服务端格式接口加报出渲染输入的可选函数。
- knowledge/features/pipeline-and-cache.md：缓存键多一行渲染输入。
- docs/usage.md：怎么给资产库配 LookDev、格式与各步骤的算法、迁移说明。
- docs/plugin-development.md：怎么写 LookDev 部件。
- ADR-056「环境」「缩略图与摘要图」「色调映射」三段由本条与 ADR-078 取代。
- 着色文件的安全边界见 [ADR-076](ADR-076-shader-files-run-in-webgl.md)；命令行出图见 [ADR-077](ADR-077-bb-render-with-local-headless-browser.md)。
- 本机 main 上没提交的「游戏画面」版本，在新版本覆盖它之后丢掉。
