# LookDev：让资产库里的模型和游戏里一样

模型查看器的画面由一份 **LookDev 预设**画出来：光、着色、后期、背景、颜色与坐标五部分。渲染器只有一个，换预设只是换这五部分的参数。

预设有三种来源，都出现在「查看选项」面板「环境」一节的同一个列表里：

- **内置**：六份默认 PBR 预设——工作室、室内、室外晴天、阴天、日落、夜晚，各用一张 Poly Haven 的 CC0 HDR（ADR-078）。
- **资产库**：资产库里任何一个 `*.lookdev.json` 文件。
- **插件**：装上的插件带来的预设，名字是 `插件标识:名字`。

设计见 [ADR-075](../.spec/decisions/ADR-075-library-looks-and-custom-shaders.md)，实现细则见 [ADR-079](../.spec/decisions/ADR-079-lookdev-implementation-details.md)。格式的 JSON Schema 是 [`plugins/model/lookdev.schema.json`](../plugins/model/lookdev.schema.json)。

## 在查看器里用

- **切换**：点「环境」一节里的预设，或在「资产库」菜单里选资产库、插件的预设。资产库里的 `.hdr` 也列在这个菜单里，选中等于给当前预设换上这张环境图。
- **调参**：面板按当前预设的内容列出它的参数——每盏光、着色文件的参数、每个后期步骤、背景。加减后期步骤、改顺序、换着色文件要改文件。
- **改之前、改之后**：一调参，列表里就多出「<预设名>（已修改）」，原来那份还在。卷帘和多通道斜切的每一路，点它的通道标签，在「完整渲染」下面选用哪份预设，就能把原版和修改版、或者自己的预设和默认 PBR 放在两边对照。
- **保存**：资产库里的预设，「保存」写回它的文件；内置和插件的预设不能改原文件，「存到资产库」另存成 `lookdev/<名字>.lookdev.json`。「还原」丢掉改动。
- **改了就刷新**：LookDev 文件、它用到的着色文件、贴图、HDR、调色表在磁盘上改了，开着的查看器马上重读、重画。改出错时保留上一次能用的画面，同时说出错在哪个文件、哪个字段或哪一行。
- **对比页**：模型与模型对比、模型对照四视图，顶栏都有「LookDev」菜单。对照四视图时模型不带背景，直接叠在图上。

## 给资产库配默认 LookDev

在设置页的插件分区，「3D 模型」随资产库走的设置（一个资产用哪份：场景自己的 `lookdev`、按文件夹的、全库默认、内置「工作室」，第一个有的就用）：

| 设置 | 作用 |
|------|------|
| 默认 LookDev（`lookdev`） | `builtin:studio` 这样的内置名、资产库里 `*.lookdev.json` 的路径，或 `插件标识:名字`。查看器、空格预览、对比页和 `bb render` 在没有更具体的设定时用它。以前存过的「默认环境」（工作室、日落、阴天、夜晚）按同名的内置预设处理 |
| 按文件夹的 LookDev（`lookdevByFolder`） | 一行一个文件夹和它的 LookDev（设置页里是一张可增删的表）。资产所在文件夹或最近的上级文件夹配了的那一份优先于默认 LookDev，最深的一条生效；同一个文件夹写了两行报错 |
| 缩略图（`thumbnails`） | `studio`（默认）一律用内置「工作室」；`preview` 用上面取到的那份，不画背景，只做着色和逐像素的后期（曝光、色调映射、调色、调色表），不做暗角、泛光、锐化；`full` 和查看器一样，画背景、做全部后期。旧设置「缩略图用默认 LookDev」（`thumbnailLookdev: true`）按 `preview` 读。改了预设或它用到的文件，缩略图会按新内容重新渲染 |

也可以直接写资产库的 `library.json`：

```jsonc
{ "settings": { "plugins": { "bowerbird.model": { "lookdev": "art/lookdev/day.lookdev.json", "thumbnails": "preview" } } } }
```

## 文件格式

```jsonc
{
  "bowerbird": "lookdev",          // 固定值
  "version": 1,
  "name": "我的预设",
  "space": "linear",               // linear（默认）| gamma
  "coordinates": "blender",        // blender（默认）| gltf | unity | babylon | unreal
  "resolution": { "scale": 1.0, "filter": "linear" }, // 可选：内部渲染目标分辨率（height 或 scale 二选一）
  "lights": [ … ],
  "shading": { "default": { … }, "rules": [ … ] },
  "post": { "steps": [ … ] },      // 或 { "preset": "babylon" | "three", "values": { … } }
  "background": { … }
}
```

读的时候逐项检查。不对就报错，说出是哪个字段、为什么，例如「art/day.lookdev.json 的 shading.rules[0].params.cwDiffuse：要写 number[3]」。看不懂的字段也报错，不回退到别的预设。

### 颜色空间与坐标

- `space`：整份预设在哪个空间算。
  - `linear`：贴图解码到线性再算，最后色调映射、编码成 sRGB（Blender、SP 的做法）。
  - `gamma`：贴图按 sRGB 原值算，不做色调映射（Babylon 不开 HDR、Unity 的 Gamma 模式）。`gamma` 里不能用内置 PBR，色调映射只能是 `none`。
- 贴图：底色、自发光按 sRGB 读；法线、粗糙度、金属度、遮蔽按原值读。用户不用设。
- `coordinates`：预设里写的方向、位置按哪个工具的写法读，插件换算成 three.js 的世界坐标（Y 朝上、右手、米）。

| 写法 | 朝上 | 手性 | 长度 |
|------|------|------|------|
| `blender` | Z | 右手 | 米 |
| `gltf`（与 three.js 相同） | Y | 右手 | 米 |
| `unity`、`babylon` | Y | 左手 | 米 |
| `unreal` | Z | 左手 | 厘米 |

强度照 Blender 的单位：平行光的 `strength` 就是 Blender Sun 的 Strength；点光、聚光的 `power` 是瓦。

### 渲染分辨率 `resolution`（可选）

省略时直接按视口 / `bb render --size` 的输出尺寸渲染。需要模拟目标设备分辨率、移动端降分、超采样，或配合自定义后期做低分辨率渲染管线时，可配置顶层 `resolution`：

```json
"resolution": { "scale": 0.5, "filter": "linear" }
```

或按固定高度指定：

```json
"resolution": { "height": 720, "filter": "linear" }
```

```json
"resolution": { "height": 216, "filter": "nearest" }
```

- `height`（整数 `1..4096`）与 `scale`（数字 `0.1..2`）**二选一**，不能同时填写也不能都省略：
  - `height`：固定内部渲染缓冲高度，宽度按输出画幅等比取整 `max(1, round(height * outW / outH))`；
  - `scale`：按输出宽高的比例计算内部缓冲尺寸（例如 `0.5` 半分辨率、`2` 超采样）。
- `filter`（`"linear"` 默认 | `"nearest"`）：内部缓冲最终合成到输出尺寸时的采样方式。`"linear"` 使用双线性滤波；`"nearest"` 使用最近邻（`texelFetch`）硬边采样直接铺满输出尺寸（非整数倍不留黑边，整数倍如 `384×216` → `1920×1080` 严格对应整齐的 `5×5` 块）。
- `enabled`（布尔，默认 `true`）：可在面板里临时开关。
- **作用范围**：3D 场景、背景、阴影、G-buffer（`depth`/`normal`）与所有后期步骤都在该内部缓冲尺寸上运行（自定义后期里的 `resolution` 给的是该内部缓冲尺寸）。`antialias` 的 MSAA 仅作用于内部缓冲，不会模糊 `filter: "nearest"` 的最终合成。
- **缩略图**：`thumbnails` 是 `preview` 或 `full` 时缩略图与摘要图沿用这份设定的 `resolution`（`filter: "nearest"` 时输出取内部分辨率的整数倍，长边不超过 512，至少 1 倍）；`studio` 用内置「工作室」，不启用。

### 光 `lights`

每盏光有 `id`、`type`，可选 `enabled`（默认 true）和 `follow`（`world` 固定在世界里，默认；`camera` 跟着视角转，方向按镜头在正面时写）。

| `type` | 参数 |
|--------|------|
| `environment` | `hdr`（`builtin:studio` 这样的内置名，或资产库路径）、`strength`、`rotation`（度） |
| `hemisphere` | `sky`、`ground`（`#RRGGBB`）、`strength`：朝上的面受天色，朝下受地色，中间按法线混合 |
| `sun` | `color`、`strength`、`direction`（光照过去的方向）、`shadow` |
| `point` | `color`、`power`（瓦）、`position`、`radius`、`shadow` |
| `spot` | 同 `point`，加 `direction`、`angle`（整个光锥的角度）、`blend` |

文件里的路径相对这份文件；以 `/` 开头的从资产库根目录算。

**阴影 `shadow`**：太阳、点光、聚光的 `shadow` 写 `true` / `false`（默认 `false`），也可以写一组设置，写了设置就是开着阴影：

```json
{ "id": "sun", "type": "sun", "direction": [0.55, -1, 0.2], "shadow": { "size": 4096, "extent": 6, "center": [0, 0, 0] } }
```

- `size`：阴影图边长，只能是 512、1024、2048、4096、8192，默认 2048。场景一大影子就粗时调大。
- `extent`：阴影铺多大（半宽，按这份文件坐标的长度单位，大于 0）；`center`：铺在哪（三个数，这份文件的坐标）。不写时自动算：单个模型跟着画面上的模型走；3D 场景按整条时间轴算一次，播放时不动。这两项只对太阳有用：点光和聚光的阴影从灯的位置照出去，只看 `size`，写了 `extent`、`center` 也不起作用。
- 3D 场景可以用 `lookdev.lights` 改它，例如 `{ "id": "sun", "shadow": { "size": 8192 } }`（见 [使用说明](usage.md)「3D 场景文件」）。

### 着色 `shading`

- `shading.default`：默认的着色方式 `shader` 和参数 `params`。
- `shading.rules`：从上往下找，第一条 `match` 对得上的生效。规则可以换 `shader`，也可以只改几个参数，没写的照 `default`。`match` 的条件都满足才算对上：`file`（文件名）、`path`（资产库路径；不带 `*` 的路径当文件夹）、`tag`（资产带这个标签）、`material`（材质名）。`file`、`path`、`material` 用 glob，只认 `*`、`?`，不分大小写。

`shader` 可以是：

- `"pbr"`：内置 PBR，用模型自己的材质。
- `"unlit"`：只显示底色。
- 资产库里的 GLSL 文件：`{ "file": "toon.glsl", "entry": "toonShade", "inputs": ["baseColor", "normal", "viewDir", "shadow"], "space": "linear" }`。
- 插件部件：`{ "part": "插件标识:名字" }`。

**着色文件怎么写**：文件只管「这一点是什么颜色」。骨骼、变形动画、透明裁剪、正反面、法线贴图、阴影都由插件做好，再按 `inputs` 的顺序把下面这些字段交给 `entry` 函数。函数返回 `vec3`，或 `vec4`（第四个分量当透明度）。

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
| `roughness`、`metalness`、`occlusion` | float | 模型材质里的值 |
| `emissive` | vec3 | 模型材质里的自发光 |
| `shadow` | float | 第一盏开了阴影的平行光，0 全挡住、1 没挡住 |
| `time` | float | 经过的秒数（查看器持续运行、可暂停和归零；`bb render` 由 `--param time=<秒>` 指定，默认 0） |

- 文件的 `space` 说函数在哪个空间算：`gamma` 拿到的颜色是 sRGB 原值，`linear` 拿到线性值。插件按它换好输入、换回输出。
- 文件自己声明 `uniform`，`params` 给每个 uniform 一个值：数、数组、`#RRGGBB` 颜色、`{ "texture": "路径" }`（按原值读）、或 `{ "from": "光的id.参数" }` 接到某盏光上（方向已换成 three.js 坐标并归一化，颜色按文件的空间给，强度原样给）。文件里声明了却没给值、或给了值文件里没有，都报错。
- 编译不过时，报文件名、行号（插件拼进去的行不算）和浏览器给的那句错误。
- 文件里不出现任何 Bowerbird 的名字，游戏引擎可以原样拿去用。

### 后期 `post`

二选一：

**自己排步骤** `{ "steps": [ … ] }`，从上往下做。每步有 `type`，可选 `enabled`，可选 `id`（一个名字，同一份文件里不能重复；3D 场景改这一步的参数时可以按名字写 `post.steps.edge.params.pxEdgeDark`，不用数序号）：

| `type` | 参数 | 做什么 |
|--------|------|--------|
| `antialias` | `samples`（0、2、4、8）、`fxaa` | 多重采样；FXAA 在它排的位置做 |
| `bloom` | `threshold`、`strength`、`radius`（输出像素）、`scale` | 亮度（0.2126, 0.7152, 0.0722）不低于阈值的像素提出来，缩到 `scale` 倍，横竖各做一次高斯模糊（σ 为核宽的 1/6），乘 `strength` 加回去 |
| `exposure` | `ev` | 在线性空间里乘 2^ev |
| `tonemap` | `mode`：`aces`、`agx`、`neutral`、`reinhard`、`none` | three.js 的同名曲线，再编码成 sRGB |
| `color` | `contrast`、`saturation` | 在显示值上：(c − 0.5) × 对比度 + 0.5，再按亮度把颜色往外推 |
| `lut` | `file`（`.cube`）、`strength` | 三维调色表 |
| `vignette` | `strength`、`radius`、`color` | 从中心算起，`radius` 之外渐渐混向 `color` |
| `sharpen` | `edge` | 原色 − edge × （上下左右四个邻像素之和 − 4 × 原色），不小于 0 |
| `shader` | `shader`（GLSL 文件，字段 `source`、`depth`、`normal`、`uv`、`resolution`、`color`、`time`）、`params` | 自定义的一步 |
| `part` | `part`、`params` | 插件的一步 |

在色调映射之前，画面是线性值；之后是显示值。每一步在规定的空间里做，插件在步骤之间转换。

#### 自定义后期里的 `depth`、`normal` 与 `time`

`type: "shader"` 后期步骤的 `inputs` 支持下面 7 个字段（均通过 `entry` 函数参数传入，着色文件里不出现任何 Bowerbird 名称）：

| 字段 | 类型 | 含义 |
|------|------|------|
| `source` | sampler2D | 上一步的画面（已按本步 `space` 转换好） |
| `depth` | sampler2D | 视图空间线性深度贴图（米，`.rgb` 为到镜头的距离 `-mvPosition.z`，几何像素 `.a = 1.0`；空背景为 `65000.0`，`.a = 0.0`） |
| `normal` | sampler2D | 视图空间单位法线贴图（`+X` 右、`+Y` 上、`+Z` 朝向镜头，有符号 `[-1, 1]` 存在 `.rgb`，几何像素 `.a = 1.0`；空背景为 `(0, 0, 0, 0)`） |
| `uv` | vec2 | 当前像素 UV（`0..1`） |
| `resolution` | vec2 | 当前后期缓冲的像素宽高（配置了顶层 `resolution` 时为内部缓冲尺寸） |
| `color` | vec3 | `source` 在 `uv` 处的 RGB 颜色 |
| `time` | float | 经过的秒数（与动画片段共用同一个钟） |

- **按需绘制**：只有存在启用中的后期步骤申请 `depth` 或 `normal` 时，才会额外渲染这遍 MRT G-buffer；未申请的 LookDev 零额外开销。
- **覆盖范围**：骨骼蒙皮、变形动画、透明裁剪（`alphaTest`）、法线贴图、`flatShading` 与双面材质在深度和法线里与画面轮廓一致；半透明混合材质（`transparent: true`）**不写入**深度与法线缓冲。
- **执行顺序**：G-buffer 通道在主颜色通道之前以与主渲染相同的分辨率执行，为后续透明/水体着色读取不透明深度预留结构口子。

一个最小自定义后期示例（基于深度与法线差异画边缘线，`outline.glsl`）：

```glsl
uniform vec3 lineColor;
uniform float depthThreshold;
uniform float normalThreshold;

vec4 outlinePass(sampler2D src, sampler2D depthTex, sampler2D normTex, vec2 uv, vec2 res) {
  vec4 base = texture2D(src, uv);
  vec2 px = 1.0 / max(res, vec2(1.0));
  vec4 dC = texture2D(depthTex, uv);
  vec4 nC = texture2D(normTex, uv);
  if (dC.a < 0.5) return base;
  float edge = 0.0;
  vec2 offs[4];
  offs[0] = vec2(px.x, 0.0);  offs[1] = vec2(-px.x, 0.0);
  offs[2] = vec2(0.0, px.y);  offs[3] = vec2(0.0, -px.y);
  for (int i = 0; i < 4; i++) {
    vec4 dN = texture2D(depthTex, uv + offs[i]);
    vec4 nN = texture2D(normTex, uv + offs[i]);
    if (dN.a < 0.5 || abs(dN.r - dC.r) > depthThreshold) edge = 1.0;
    else if (dot(normalize(nC.xyz), normalize(nN.xyz)) < normalThreshold) edge = 1.0;
  }
  return vec4(mix(base.rgb, lineColor, edge), base.a);
}
```

在 LookDev 文件里引用：

```json
"post": {
  "steps": [
    {
      "type": "shader",
      "shader": {
        "file": "outline.glsl",
        "entry": "outlinePass",
        "inputs": ["source", "depth", "normal", "uv", "resolution"],
        "space": "gamma"
      },
      "params": { "lineColor": "#1C2430", "depthThreshold": 0.35, "normalThreshold": 0.7 }
    }
  ]
}
```

**引擎预设** `{ "preset": …, "values": { … } }`：参数用那个引擎自己的属性名和含义，数值可以直接从游戏代码里抄。

- `babylon`：Babylon 7 的 DefaultRenderingPipeline，不开 HDR（`new DefaultRenderingPipeline(name, false, …)`），对照 7.54.3 的源码实现：
  1. **图像处理**（`imageProcessingEnabled`）：不开 HDR 时 Babylon 在材质里逐像素做，所以排在泛光之前。gamma 颜色先 2.2 次方转线性，乘 `exposure`，乘暗角（`vignetteWeight`、`vignetteStretch`、`vignetteColor`、`vignetteCameraFov`、`vignetteCenterX/Y`、`vignetteBlendMode`），可选色调映射（`toneMappingEnabled`、`toneMappingType`），回到 gamma 夹到 0–1，对比度 `contrast`（大于 1 时向 c²(3−2c) 混），色彩曲线（`colorCurvesEnabled`，`global/highlights/midtones/shadows` 的 `Hue`、`Density`、`Saturation`、`Exposure`）。
  2. **泛光**（`bloomEnabled`）：全尺寸提亮——乘 `exposure` 后亮度不低于 `bloomThreshold` 的 1/2.2 次方的像素；在 `bloomScale` 倍大小上横竖模糊，核宽 `bloomKernel × bloomScale` 取最近的「好核」，σ 为 1/3 的归一化高斯；按 `bloomWeight` 加回原图。合并的结果也在 `bloomScale` 倍大小上，后面的步骤再放大——和 Babylon 一样。
  3. **锐化**（`sharpenEnabled`）：`edgeAmount`、`colorAmount`。
  4. **FXAA**（`fxaaEnabled`）。
  整条后期是 8 位的，和不开 HDR 的 Babylon 一样会在每一步夹到 0–1。`samples` 是多重采样。
- `three`：three.js EffectComposer 的默认组合：`samples`；可选 UnrealBloomPass（`bloomEnabled`、`bloomStrength`、`bloomRadius`、`bloomThreshold`）；OutputPass（`toneMapping`、`toneMappingExposure`，再编码成 sRGB）。

Unity URP、UE 的预设还没有，可以先用 `steps` 自己排来近似。

### 背景 `background`

| `type` | 参数 |
|--------|------|
| `environment` | `opacity`、`blur`、`strength`、`color`：环境图，不透明度调低时露出 `color`；旋转跟着环境光 |
| `color` | `color` |
| `transparent` | — |
| `shader` | `shader`（GLSL 文件，字段 `viewDir`、`uv`、`resolution`、`time`）、`params`：自定义背景，例如按视线高低画的天空或随时间流动的云影 |

背景只是画出来看的，不参与打光。默认也过后期；`"post": false` 时不过。

### 时间 `time`

着色（`shading`）、自定义后期（`post` 的 `type: "shader"`）和自定义背景（`background` 的 `type: "shader"`）都可以在 `inputs` 里声明 `time`（类型 `float`，单位秒）：

- **查看器**：任一着色器用到 `time`（或场景有带动作片段的成员）时，时间自动持续前进，底部条提供暂停/继续和回到 0 秒按钮；有动画片段时与动画时间轴共用同一个钟。
- **`bb render`**：通过 `--param time=<秒>` 固定在某一刻（默认 `0`），对无动画片段的静态模型和场景同样生效；可用 `--param frames=24 --param fps=12` 一次导出连续帧。

最小示例（随时间变化的水面着色片段 `water.glsl`）：

```glsl
vec3 waterShade(vec3 baseColor, vec2 uv, float t) {
  float wave = 0.5 + 0.5 * sin(uv.x * 12.0 + t * 2.5);
  return baseColor * (0.85 + 0.15 * wave);
}
```

在 LookDev 中声明 `"inputs": ["baseColor", "uv", "time"]` 即可传入时间，无需任何全局内置名。

## 用插件带来预设和部件

插件的网页部分可以带一组预设（装上就出现在列表里），也可以带着色方式、后期步骤、背景三类部件，在 LookDev 文件里按 `插件标识:名字` 选用。写法见 [插件开发](plugin-development.md#lookdev-预设与部件)。

## 命令行出图

Agent 或脚本可以用 `bb render` 按某份 LookDev 无界面出一张图，和原画、四视图对照：

```bash
bb render art/chars/boy.glb --param lookdev=art/lookdev/day.lookdev.json --param view=front --size 768x1024 --out boy-front.png
bb render art/scenes/lakeside.scene.json --param lookdev=art/lookdev/day.lookdev.json --param camera=lakeside --size 1920x1080 --out lakeside.png
bb render art/scenes/lakeside.scene.json --param lookdev=art/lookdev/day.lookdev.json --param camera=lakeside --param frames=24 --param fps=12 --size 1920x1080 --out lakeside.png
```

`view` 是 `front`、`three-quarter`、`side`、`back`、`top`；`projection` 是 `ortho` 或 `persp`（默认正视方向正交、3/4 透视）；`camera` 使用已保存的命名镜头（不可与 `view`/`projection` 同时指定）；`clip` 和 `time` 控制动作片段与着色器时间；`frames` / `fps` 连续导出多帧；`channel` 选通道；`background=transparent` 出透明底。需要这台电脑上装着 Chrome、Edge 或 Chromium（ADR-077），详见 [使用说明](usage.md#出图bb-render)。

## 从 `clearwater-look` 迁移

澄湖日记的 `*.look.json`（`"format": "clearwater-look"`）按下表改写成 LookDev，插件不读旧格式（ADR-075 §12）。着色文件 `cw-look.glsl` 不用改；里面的 `cwPost` Bowerbird 不调用（后期由 `babylon` 预设做），但它声明的 uniform 要在 `params` 里给值，给它原来的数就行。

| 旧字段 | 新写法 |
|--------|--------|
| `"format": "clearwater-look"` | `"bowerbird": "lookdev"`、`"version": 1` |
| `space: "gltf"` | `coordinates: "gltf"`，另加 `space: "gamma"` |
| `shader` | `shading.default.shader.file`，加 `entry: "cwShade"`、`inputs: ["baseColor","normal","viewDir"]`、`space: "gamma"` |
| `lights.hemi` | 一盏 `hemisphere`，`intensity` 改名 `strength` |
| `lights.sun` | 一盏 `sun`，`intensity` 改名 `strength` |
| `materials.default` | `shading.default.params` 里的 `cwDiffuse`、`cwEmissive`、`cwSpecular`、`cwSpecPower` |
| `materials.<名>`（带 `match`） | `shading.rules` 的一条，`match` 写成 `{ "file": … }` |
| `post.exposure`、`contrast`、`saturation`、`vignette`、`bloom`、`sharpen` | `post.preset: "babylon"` 的 `values`：`exposure`、`contrast`、`colorCurvesEnabled` + `globalSaturation`、`vignette*`、`bloom*`（`kernel` → `bloomKernel`，`scale` → `bloomScale`）、`sharpenEnabled` + `edgeAmount`；另加 `samples: 4` |
| `sky` | 背景着色文件（下例 `cw-sky.glsl`），四个颜色作参数 |

迁好的白天预设：

```json
{
  "bowerbird": "lookdev",
  "version": 1,
  "name": "澄湖 · 白天晴天",
  "space": "gamma",
  "coordinates": "gltf",
  "lights": [
    { "id": "sky", "type": "hemisphere", "sky": "#FFFBF2", "ground": "#E0E2D6", "strength": 0.9 },
    { "id": "sun", "type": "sun", "color": "#FFEFD2", "strength": 1.15, "direction": [0.42, -1, -0.3] }
  ],
  "shading": {
    "default": {
      "shader": { "file": "cw-look.glsl", "entry": "cwShade", "inputs": ["baseColor", "normal", "viewDir"], "space": "gamma" },
      "params": {
        "cwHemiSky": { "from": "sky.sky" }, "cwHemiGround": { "from": "sky.ground" }, "cwHemiI": { "from": "sky.strength" },
        "cwSunColor": { "from": "sun.color" }, "cwSunI": { "from": "sun.strength" }, "cwSunDir": { "from": "sun.direction" },
        "cwDiffuse": [0.92, 0.92, 0.948], "cwEmissive": 0.23, "cwSpecular": 0.08, "cwSpecPower": 24,
        "cwExposure": 1.1, "cwContrast": 1.0, "cwSaturation": 0,
        "cwVigWeight": 0.7, "cwVigStretch": 0.5, "cwVigFov": 0.6, "cwVigColor": "#0D383D"
      }
    },
    "rules": [
      { "match": { "file": "boat*" }, "params": { "cwDiffuse": [1.0, 1.0, 1.03], "cwEmissive": 0.22, "cwSpecular": 0.08, "cwSpecPower": 24 } }
    ]
  },
  "post": {
    "preset": "babylon",
    "values": {
      "samples": 4, "imageProcessingEnabled": true, "exposure": 1.1, "contrast": 1.0, "toneMappingEnabled": false,
      "colorCurvesEnabled": true, "globalSaturation": 0,
      "vignetteEnabled": true, "vignetteWeight": 0.7, "vignetteStretch": 0.5, "vignetteColor": "#0D383D", "vignetteCameraFov": 0.6,
      "bloomEnabled": true, "bloomThreshold": 1.0, "bloomWeight": 0.15, "bloomKernel": 64, "bloomScale": 0.5,
      "sharpenEnabled": true, "edgeAmount": 0.18
    }
  },
  "background": {
    "type": "shader",
    "shader": { "file": "cw-sky.glsl", "entry": "cwSky", "inputs": ["viewDir"], "space": "gamma" },
    "params": { "cwTop": "#7CCBEE", "cwMid": "#BFF0E8", "cwHorizon": "#E4F6F0", "cwFog": "#D2EBD2" }
  }
}
```

天空的着色文件 `cw-sky.glsl`：

```glsl
// 澄湖天空（背景，不参与打光）：按视线的高低在天顶、中段、地平线之间渐变，地平线以下是雾色。gamma 空间。
uniform vec3 cwTop;
uniform vec3 cwMid;
uniform vec3 cwHorizon;
uniform vec3 cwFog;

vec3 cwSky(vec3 dir) {
  float e = dir.y;
  if (e < 0.0) return cwFog;
  vec3 c = mix(cwHorizon, cwMid, smoothstep(0.0, 0.25, e));
  return mix(c, cwTop, smoothstep(0.25, 0.8, e));
}
```

和本机版的对照：同一个模型、同一镜头、同一组数值，把泛光和锐化关掉时（本机版没有这两步），boy.glb 模型部分的平均色是 (248.7, 212.2, 145.2) 对本机版 (248.7, 212.2, 145.1)，boat-lv4.glb 是 (217.0, 125.8, 59.1) 对 (217.0, 125.8, 59.2)。泛光的阈值要高过天空的亮度，不然天的光会漫到模型上。
