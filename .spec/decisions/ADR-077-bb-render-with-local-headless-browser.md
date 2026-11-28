# ADR-077：`bb render` 用这台电脑上的无界面浏览器出图

状态：Accepted
日期：2026-11-28

## 背景

[ADR-025](ADR-025-lazy-thumbnails-no-headless-render.md) 定了「服务器不渲染，不做后台浏览器，也不做无人值守的渲染命令」。当时考虑的是缩略图：服务器上不一定有浏览器，没有显卡时渲染很慢，为了缩略图早一点出来不值得。

现在有了新需要：Agent 要自己把模型按项目的 LookDev（[ADR-075](ADR-075-library-looks-and-custom-shaders.md)）渲出一张图，和原画、四视图对照，不必每次请人打开页面看。这是 Agent 主动要的一张图，不是后台批量的缩略图：
- 用的人就在这台电脑上，通常有浏览器；
- 一张图慢几秒可以接受。

## 决策

- 新增能力 `render`，命令行与 MCP 都有（ADR-071）。它取代 ADR-025 里「也不做无人值守的渲染命令」这一句。
- **ADR-025 其余不变**：服务器不渲染，缩略图仍是有人打开页面时懒渲染，不用这条路。
- **参数**：
  - 内核只定通用的几项：`ref`（资产）、`size`（宽×高，默认 1024×1024）、`out`（只有命令行，写到哪个文件，PNG）、`params`（交给格式插件）。
  - 模型插件认这些 `params`：
    - `lookdev`：内置名（如 `builtin:studio`）或资产库里 `*.lookdev.json` 的路径，不写用资产库默认；
    - `view`：`front`、`three-quarter`、`side`、`back`、`top`，默认 `three-quarter`；
    - `projection`：`ortho` 或 `persp`，默认四个正视方向用正交、3/4 用透视；
    - `clip`：动作片段名；`time`：秒，默认 0；
    - `channel`：通道，默认完整渲染（用上面的 LookDev 画）；
    - `background`：`lookdev`（用 LookDev 里的背景，默认）或 `transparent`。
- **MCP** 用图片内容类型把图交回去；命令行写到 `out`，没给就写到当前目录的 `<资产名>-<view>.png`，并打印路径。
- **怎么渲**：
  1. 命令照 ADR-069 连到资产库：找到服务就用；找不到就自己打开资产库，起一个只供这条命令用的服务。
  2. 在这台电脑上找浏览器，顺序是：`BOWERBIRD_BROWSER` 给出的路径；装着的 Chrome、Edge、Chromium；Playwright 下载过的 Chromium。
  3. 用无界面方式打开外壳的出图页。出图页调用格式插件网页部分的新函数 `render(asset, source, options) → Blob`。它和查看器、缩略图是同一套代码，所以出图与预览一致（ADR-008）。
  4. 等模型、贴图、LookDev 用到的文件都读完、着色文件都编译完再截图。像素比固定为 1：同样的参数在同一台电脑上得到同样的图。
- **找不到浏览器时**：报 `unavailable: 这台电脑上没找到浏览器，装 Chrome，或用 BOWERBIRD_BROWSER 指定`。没有构建好的外壳时也报 `unavailable`，说明原因。不悄悄换成别的渲染方式。
- **新依赖**：命令行包加 `playwright-core`，用来启动和控制浏览器。它不带浏览器，只用这台电脑上已有的。
- `render` 只读不写：不登记资产、不改缩略图。要存成图片资产，再用 `bb add` 登记，并给出出处。
- LookDev 读不出、着色文件编译不过时，和查看器报同样的错（哪个文件、哪个字段或哪一行），退出码 1，不出图。

## 替代方案与否决理由

- **请一个开着的页面代渲（照缩略图的渲染工作者）**：不加依赖，但没人开页面时就出不了图，正是 Agent 自己检查时的常见情况。
- **在 Node 里用另一套渲染（headless-gl 之类）**：和查看器不是同一套代码，出图与预览会不一致，ADR-008 已经否决过；而且它要编译原生模块。
- **随包带一个浏览器**：体积大（ADR-008 否决过）；大多数电脑已经有 Chrome。
- **缩略图也改成用这条路**：会在后台常驻一个浏览器、一次渲染很多，又回到 ADR-025 担心的情况。缩略图照旧懒渲染。

## 兼容影响

- ADR-025 的状态改为「Accepted（『不做无人值守的渲染命令』一句被 ADR-077 取代）」，正文不改。
- knowledge/features/api-and-agent.md：能力表加 `render`，环境变量加 `BOWERBIRD_BROWSER`。
- knowledge/features/plugin-system.md：网页格式接口加 `render`。
- knowledge/features/pipeline-and-cache.md：「也没有无人值守的渲染命令」改成说明 `bb render` 只按需出一张图，不做缩略图。
- knowledge/features/engineering.md：命令行包的依赖。
- 能力表里的 MCP 工具从十四个变成十五个。
