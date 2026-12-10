# ADR-113：场景文件装下一整个镜头——引用 LookDev 再改、默认视图、时间轴与分镜，`version: 2`

- 状态：生效
- 日期：2026-12-09

## 背景

ADR-109 的场景只有摆放和命名镜头。澄湖日记用它做像素化 3D 的样片和分享视频时碰到（证据在那个仓库的 `.spec/knowledge/references/bowerbird-agent-friction.md`）：

- 一个镜头散在三处：摆放和镜头在场景里，天空、灯光、后期在 LookDev 里，用哪份 LookDev、哪个镜头、第几秒每次 `--param` 给，网页里手选了不记（第 16 条）。
- 成员不能动：为了让男孩沿路走，把路线烧进动作另存一份模型（第 18 条）。
- 镜头不能动：跟拍 445 帧写了 445 个命名镜头，每帧起一次浏览器，十几分钟；一次渲染只能一个镜头、一组参数（第 19、5 条）。
- 着色规则按资产库里的标签匹配，新成员没打标签画面悄悄变样（第 4 条）。
- 阴影图固定 2048，场景一大影子就粗，设定里调不了（「分享视频的影子边闪」）。
- 想给某个场景加一盏灯或换个太阳方向，只能复制一整份 LookDev。

作者要的是 Unity Scene 那样能直接打开的场景：资产与摆放、镜头、天空灯光、后期、时间轴，并能自由组装。约束：在已有的场景、LookDev、命名镜头、`time`/`frames`、ADR-088 的动作配对、`TransformControls` 摆放、`source` 关系上长；守住 ADR-109「不绑定画风」；宁可报错不兜底；文件是唯一的真相。

## 决策

设计全文见 [`scenes.md`](../knowledge/features/scenes.md)。要点：

1. **画面设定 = 引用一份 LookDev + 场景里的改动**。场景的 `lookdev` 写 `base`，再写 `lights`（按 `id` 改底子里的光或加新光）和 `set`（按路径改底子里的某个值）。不内嵌整份 LookDev，也不加着色规则；成员要套已有的规则就在场景里给它写 `tags`（只用于匹配，不写进 `.bmeta`）。
2. **默认视图 `defaults`**：`camera`、`time`、`range`、`size`。网页打开、空格预览、缩略图、不给参数的 `bb render` 都按它。
3. **时间轴 `timeline`**：`duration`、`fps`、`tracks`、`shots`。轨道分两种：关键帧轨道（成员的 `position`/`rotation`/`scale`/`visible`，镜头的 `position`/`target`/`fov`/`height`，画面设定里按路径指到的值）和动作轨道（片段一段一段排，`offset`、`speed`、`loop`、`sample`、`inPlace`）。插值只有 `step`、`linear`、`smooth`（逐分量单调三次）。分镜按时间切换命名镜头，可带只在这一段生效的 `set`。
4. **`version: 2`**：用到任何新字段就写 2；1 照常读，含义不变，不需要迁移命令；1 里出现新字段时报错并说改成 2。
5. **`bb render <场景>` 不给参数就按场景**；`lookdev` 参数整份换掉画面设定，不套场景的改动；`range`、`shot` 出序列，一次浏览器会话、逐帧交回写盘，附 `<名字>.frames.json` 和摘要。这一期只出序列帧，视频放到后面。
6. **阴影**：LookDev 光的 `shadow` 可写 `{ size, extent, center }`；场景的阴影范围整条时间轴固定，不随播放移动。
7. **关系**：场景对底子 LookDev、它用到的着色文件/贴图/HDR/调色表、写明的动作文件都记 `source` 关系。
8. **网址**：查看器把临时的镜头、时刻、设定、分镜写进网址；插件开发包给查看器一个读写这几个参数的能力，插件不直接碰路由。

Bowerbird 只定结构和规范：成员、镜头、灯光、后期、时间轴怎么写、怎么求值、怎么画；怎么摆、怎么打灯、怎么打关键帧、搭什么可复用的结构，是使用它的项目自己的事（作者 2026-12-10 评审时重申）。所以不内置任何画风专属的处理：像素对齐镜头、按像素格取整位置这类做法由项目自己算好写成关键帧（`step`）。`sample`（每秒几个姿势）和 `inPlace`（原地做动作）是动画工具通用的概念，按通用定义实现。

## 替代方案与否决理由

- **场景内嵌整份 LookDev**：等于又复制一份画风，改画风要改每个场景，违背 ADR-109「场景负责组装」。
- **用 JSON Merge Patch（RFC 7386）覆盖 LookDev**：数组整个替换，「加一盏灯」要把所有光抄一遍；路径写法 `set` 只改一个值，报错能指到那一个值。光按 `id` 合并，因为光本来就有 `id`。
- **场景里加着色规则（含按成员名匹配）**：LookDev 的规则是「第一条对上的生效」，场景规则排在前面会把底子里该套的规则挡掉（例如角色不接影子的那条），画面悄悄变样，正是要解决的问题。给成员写场景内标签，让它套上底子里已有的规则，画风仍只在 LookDev 里。
- **继续用 `version: 1`、新字段全可选（ADR-109 对 LookDev 的做法）**：零迁移，但旧版 Bowerbird 读到新文件只会报「不认识的字段 lookdev」，看不出要升级；场景的含义也从「一组摆放」变成「一整个镜头」。改成 2 以后旧版报「不支持的版本」，新版两种都读，同样不需要迁移。
- **时间轴放在单独的 `*.timeline.json`**：一个镜头又散成两份文件，「打开即所见」要再加一层引用；Unity 的 Timeline 是单独资产，是因为它要被多个场景复用，这里没有这个需要。
- **每条轨道都用 Unity 式的片段（包括位置、镜头）**：关键帧对位置和镜头更直接，diff 时一行一帧；只有动作需要「片段 + 偏移 + 速度 + 循环」，所以只有动作轨道用片段。
- **`smooth` 用 Catmull-Rom 或贝塞尔**：会冲过关键帧的值（例如 `fov` 冲出范围、镜头冲过目标），单调三次插值经过每个关键帧且不越界，结果可预测。
- **`--param lookdev` 只换底子、保留场景改动**：场景的 `set` 是按底子写的路径，换一份底子大多对不上，换风格对比时会处处报错。整份换掉最好预测，摘要里说明没套场景改动。
- **镜头跟随成员、朝前进方向转、空节点与父子关系放进第一期**：会把编辑和求值复杂度翻倍，而第一期的验收（分享视频）用关键帧就能写出来。放到第三期。
- **第一期就出视频**：要么依赖本机 ffmpeg，要么在浏览器里用 WebCodecs 编码；两条路都还没核实能否保住「一个字节不差」。先出序列帧加 `frames.json`。
- **把逐帧镜头改成并行渲染**：一次会话出整段已经省掉每帧起浏览器的开销，并行另作稳健性修复。

## 兼容影响

- `@bowerbird/plugin-model`：`scene.schema.json`（版本 2）、`shared/scene/format.ts`（解析、合成画面设定、时间轴求值）、`lookdev.schema.json` 与 `shared/lookdev/format.ts`（光的 `shadow` 对象、后期步骤可选 `id`）、`web/three/scene-load.ts`、`web/lookdev/runtime.ts`（阴影设置与固定范围、合成后的设定）、`web/render.ts`（默认值、`range`/`shot`、逐帧交回、摘要）、查看器与 `server/scene.ts`（关系、`renderInputs`）。
- `@bowerbird/plugin-sdk`：查看器读写网址参数的能力；`FormatView.renderSequence` 改为逐帧交回。
- `@bowerbird/cli`、`@bowerbird/mcp`、`@bowerbird/web`：出图页逐帧协议、`frames.json`、摘要、MCP 交回张数上限与输出目录。
- 文档：[`scenes.md`](../knowledge/features/scenes.md)（本 ADR）、`builtin-plugins.md`「3D 模型」、`api-and-agent.md`（`bb render`）、`web-shell.md`（详情页网址参数）、`docs/lookdev.md`、`docs/usage.md`，回指本 ADR。
