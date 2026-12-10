# ADR-115：场景文件 `version: 3`——一棵物体树，物体上挂组件，轨道绑「物体 → 组件 → 属性」

- 状态：生效（提议，待作者挑定方案图）
- 日期：2026-12-10

## 背景

ADR-113 的场景（`version: 2`）是几张平铺的表：`items`、`cameras`、`lookdev.lights` / `set`、`timeline.tracks`，各管各的。轨道按 `item`、`camera` 或 `lookdev` 路径三种写法找对象；镜头和灯不算场景里的物体；画面设定靠路径字符串改值（`resolution.height`、`lights.sun.direction`），分镜还能再带一份 `set`。

作者看过以后说这些像凑出来的，很难用，要像 Unity 的 GameObject + Component、UE 的 Actor + Component 那样：场景是物体，镜头、灯、画面都挂在物体上。成员也不能分组、不能有父子关系（ADR-113 留到第三期）。

## 决策

设计全文见 [`scene-plugin.md`](../knowledge/features/scene-plugin.md)「场景文件 `version: 3`」「旧版本与升级」。要点：

1. **物体**：`objects` 是一棵树，每个物体有 `name`、变换（`position`、`rotation`、`scale`，相对父物体）、`visible`、`tags`、`components`、`children`。没有组件的物体就是分组。同一层不能重名。
2. **组件按类型做键**：`"components": { "model": {...}, "animator": {...} }`，一个物体上同一种组件只挂一个。场景插件自带 `model`、`animator`、`camera`、`light`、`volume`；别的插件的组件写 `插件标识:类型`。
3. **画面是 `volume` 组件**：挂在普通物体上是全局画面（只能一个），挂在镜头上只在这个镜头出画面时生效。底子里的灯是全局画面物体的子物体，写同名子物体就是改它。分镜不再带 `set`。
4. **轨道统一写 `object`（路径）+ `component`（不写是变换）+ `property`**；动作轨道是 `animator` 组件上的 `clips`。能打关键帧的属性由组件类型声明。
5. **路径**按名字用 `/` 连；全场景唯一的名字可以只写名字。
6. **version 1、2 照常读**，读进来时在内存里按固定的对照表变成物体树，含义不变；升级动作 `bowerbird.scene:upgrade` 先列出改动、确认后改写文件，GUID 和 `.bmeta` 不变。网页里保存旧文件时，旧版本写得下就照原版本写，写不下才升级（同 ADR-113 第 4 条）。
7. `coordinates`、`defaults`、关键帧与插值、动作片段字段、出图参数、报错风格都沿用 version 2。

## 替代方案与否决理由

- **直接用 glTF 或 USD 当场景文件**：glTF 的节点、镜头、`KHR_lights_punctual` 正是这个形状，但它是给引擎读的二进制友好格式，Agent 难手写，也没有地方放「引用一份 LookDev 再改几处」和时间轴的轨道、分镜；USD 要引入一整套运行库。照它们的概念设计（节点树、组件即 schema），文件仍是我们的 JSON。
- **组件写成数组 `[{ "type": "model", ... }]`**：能挂两个同类组件（Unity 允许），但轨道和检查器要再用序号区分，Agent 也更难写对；一个物体挂两个模型时拆成两个子物体就行。
- **灯只在 `volume` 里、不当物体**：少一个概念，但作者点名要「灯上挂组件」，Unity、UE 的灯也都是物体；底子的灯显示为子物体以后，改它和改别的物体是同一个动作。
- **分镜继续带 `set`**：保留就有两处都能改同一个值；挂在镜头上更像引擎（UE 的 CineCamera 自带后期设置），升级时一个镜头被几段不同 `set` 的分镜共用就换成关键帧，画面逐帧相同。
- **不提供升级，只读旧文件**：旧文件永远是两种结构，Agent 照旧文件学到的还是旧写法；提供升级但不强制，生成旧文件的脚本照样能用。

## 影响

- 场景读写、合成、时间轴求值、校验改成物体树一种结构；version 1、2 多一层转换，转换有逐字段的测试，用澄湖日记 `share.scene.json` 验收升级前后逐帧一致。
- 场景的 JSON Schema 分成 version 1、2、3 三份，Agent 摘要和 `docs/` 的写法示例改成 version 3。
- 第三期里的「空节点与父子关系」随本决定提前做完。
