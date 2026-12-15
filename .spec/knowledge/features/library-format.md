---
name: library-format
description: 资产库磁盘格式——目录布局、.bmeta 元数据文件结构、文件夹设置、包式资产、.bowerbird 库级数据、本机数据目录与忽略规则；读写磁盘格式时查
metadata:
  type: doc
  status: 已交付
---

# 资产库格式

一个资产库就是一个根文件夹：正常的目录树、原始文件名。有人给一个文件记下过信息，它旁边才有一份同名的元数据文件（ADR-067）。这份格式是公开的，人和 Agent 不经过 Bowerbird 也能读懂。

## 背景 / 目标

- 资产库要能放在任何本地可见的位置：本地盘、NAS 挂载、云盘同步目录、Docker 卷。
- 目录结构要对人和 Agent 都有意义，离开 Bowerbird 仍然可用。
- 多台机器同步同一个文件夹时，冲突范围要尽量小。
- 可重建的数据不能污染真值。

## 设计

### 目录布局

```text
MyLibrary/
├── .bowerbird/                       库级数据
│   ├── library.json                  库标识、格式版本、启用的插件、库设置
│   ├── tags.json                     标签定义
│   ├── views/                        智能文件夹（保存的查询）
│   ├── thumbs/                       手动指定的缩略图
│   ├── trash/                        回收站
│   ├── versions/                     版本快照插件保存的历史内容
│   │   ├── history/<前两位>/<键>.json  每个资产一份版本历史
│   │   └── objects/<前两位>/<SHA-256>         每种内容一份文件，文件名为 64 位小写十六进制指纹
│   └── cache/                        缩略图、预览文件与摘要文字，可重新生成，随资产库同步
├── .bbignore                         忽略规则，可选
├── props/
│   ├── _folder.bmeta                 文件夹设置，可选
│   └── chest/
│       ├── chest.md                  设计对象“宝箱”的说明文档
│       ├── chest.md.bmeta
│       ├── chest_concept.png             没人记过信息的文件：没有元数据文件
│       ├── chest.glb
│       └── chest.glb.bmeta
└── ui/
    ├── shop_prototype/               包式资产：一个网页原型
    │   ├── index.html
    │   └── assets/…
    └── shop_prototype.bmeta
```

**规则**

- 资产库里的文件夹就是用户看到的文件夹，没有另一套虚拟层级。一个资产只在一个文件夹里；跨文件夹的归类用标签和智能文件夹。
- 元数据文件名是“资产文件名加 `.bmeta`”，与资产放在同一目录。不使用 `.meta` 后缀，避免与 Unity 的同名文件冲突。
- 资产库根目录由 `.bowerbird/library.json` 的存在来识别。
- 初始化资产库只写 `.bowerbird/`，不在任何文件旁边写东西（ADR-067）。

### 元数据文件

关于一个文件的信息分两种（ADR-067）：

- **能从文件算出来的**：文件名、大小、格式、技术信息、内容指纹、缩略图。只进索引。
- **算不出来、只能由人或 Agent 告诉的**：标签、描述、阶段、关系、出处、校验结论、版本记录、手动缩略图、四视图的格子、自定义字段、AI 产出。只有这一种写进元数据文件。

**何时存在**

- 扫描器看见一个文件时，只把它放进索引，不写元数据文件。这样的文件称为「只被看见的文件」。它照样能浏览、搜索、预览、生成缩略图、被关系指向。
- 第一次有算不出来的信息要记下时，才写元数据文件。GUID 沿用索引里给它的那个（ADR-074）。
- 一个文件被别的资产的关系指向时，也写它的元数据文件：这时它的 GUID 有了意义。
- 算不出来的信息全部去掉之后，元数据文件留着，不删。
- 「登记」只指有人给文件记下了信息。扫描器看见文件不叫登记。

元数据文件是 UTF-8 编码的 JSON，键按固定顺序输出、两空格缩进，便于比对和纳入版本控制。

```jsonc
{
  "bb": 1,                                        // 元数据格式版本
  "id": "0192f3a7-5c1e-7b3a-9d2f-4a6c8e0b1d23",   // GUID
  "hash": "sha256:9c1e…",                         // 当前内容指纹
  "stage": "runtime",                             // reference / production / runtime
  "tags": ["宝箱", "道具"],
  "description": "一级宝箱，木质，金属包边",
  "fields": {                                     // 自定义字段，按插件标识分命名空间
    "studio.prop-template": { "rarity": "common" }
  },
  "auto": {                                       // AI 产出，与人工信息分开
    "tags": ["木质", "金属包边"],
    "description": "一个带金属包边的卡通木箱",
    "by": "bowerbird.enrich-vision@1.2.0",
    "hash": "sha256:9c1e…"                        // 产出时对应的内容指纹
  },
  "relations": [
    { "type": "source",  "to": "<四视图 GUID>", "toHash": "sha256:…", "role": "四视图" },
    { "type": "reference", "to": "<原型截图 GUID>", "toHash": "sha256:…", "role": "参考图" },
    { "type": "uses",    "to": "<贴图 GUID>", "slot": "chest_basecolor.png" },   // slot：模型文件里写的位置名
    { "type": "belongs", "to": "<chest.md GUID>" }
  ],
  "review": {                                     // 只保存最近一次的校验结论
    "status": "approved",                         // pending / approved / rejected / exempt
    "hash": "sha256:9c1e…",                       // 校验时的内容指纹
    "by": "user:cui",
    "at": "2026-11-25T08:30:00Z",
    "note": ""
  },
  "discarded": { "by": "user:cui", "at": "2026-11-26T09:00:00Z", "note": "改用另一稿" },
  "versions": [
    { "hash": "sha256:41ab…", "size": 1834201, "at": "2026-11-20T03:12:00Z", "by": "agent:modeler", "note": "初版" },
    { "hash": "sha256:9c1e…", "size": 1902877, "at": "2026-11-24T10:05:00Z", "by": "user:cui", "note": "修正包边比例" }
  ],                                              // 恢复旧版本产生的一条另有 "restoredFrom": N
  "auxiliary": false,                             // 是否为附属文件
  "bundle": false,                                // 是否为包式资产
  "thumbnail": null,                              // 手动缩略图的文件名，位于 .bowerbird/thumbs/
  "provenance": {                                 // 出处：它是怎么做出来的（ADR-070），没有时省略
    "method": "ai-generate",
    "tool": "gpt-image-1",
    "plugin": "studio.imagegen@1.0.0",            // 插件产出时由内核填写
    "prompt": "卡通木质宝箱，金属包边",
    "params": { "model": "gpt-image-1", "seed": 42 },
    "batch": "bat_0192…",                         // 同一次产出的资产共用一个批次号
    "by": "agent:modeler",
    "at": "2026-11-20T03:12:00Z",
    "note": ""
  },
  "created":  { "at": "2026-11-20T03:12:00Z", "by": "agent:modeler" },
  "modified": { "at": "2026-11-25T08:30:00Z", "by": "user:cui" }
}
```

**字段约定**

- 必填：`bb`、`id`、`hash`、`stage`、`created`。其余缺省时按空值处理。
- 顶层字段按这个顺序写出：`bb`、`id`、`hash`、`stage`、`tags`、`description`、`fields`、`auto`、`relations`、`review`、`discarded`、`versions`、`auxiliary`、`bundle`、`thumbnail`、`views`、`provenance`、`created`、`modified`，不认识的字段跟在后面。
- [废弃](discard.md)标记含 `by` 和 `at`，可省略 `note`。未废弃时整个键省略。给只被看见的文件标废弃会写下 `.bmeta`，取消时只删掉这个键。磁盘格式仍为 1，旧版按未知键保留它。索引结构由 2 升至 3，第一次打开时重建索引。
- `versions` 的每条版本记录可在 `note` 后附 `noteI18n`，用 `source` 保存版本说明原文，`translations` 按语言保存译文。它与出处中的同名字段各自独立。
- `provenance` 里的键按 `method`、`tool`、`plugin`、`prompt`、`params`、`batch`、`by`、`at`、`note`、`noteI18n` 写出。备注有译文时，`noteI18n` 保存原文 `source` 和按语言标识排列的译文 `translations`。
- `provenance` 的输入不写在出处里：用了哪些资产，由来源关系与参考关系表达，关系上带 `role` 和对方当时的指纹（ADR-070）。
- `created` 记第一次写元数据文件的时间与执行者。只被看见的文件不记创建者，创建时间用文件自己的时间。
- `bb` 不是 1 的元数据文件按解析不了处理，登记「元数据冲突」。
- `fields` 按插件标识分命名空间。内置插件的标识以 `bowerbird.` 开头，正好落在留给内核的范围里，用不了自己的标识：模型插件用 `bowerbird-model`（片段的显示名，ADR-089），建模插件用 `bowerbird-modeling`（ID 图上的部件清单 `parts`，ADR-124）。
- `fields` 里以 `bowerbird.` 开头的命名空间留给内核（ADR-051）：
  - `bowerbird.identity`：重复身份待确认，`{ copiedFrom, at, confirmed, reason, originalPath, copyPath }`；
  - `bowerbird.bundle`：包式资产的入口，`{ entry }`。
- 时间一律为 UTC 的 ISO 8601 字符串。
- 不认识的顶层字段原样保留，不丢弃。这样旧版本的 Bowerbird 不会破坏新版本写入的数据。
- 写入采用“先写临时文件再改名”，保证不会出现写了一半的文件。

**位置名**：资产文件里写着的引用名（例如模型文件里的贴图文件名）只表示“这里有一个位置”。
- 位置对应哪个资产，由带 `slot` 的关系记在元数据文件里，并以它为准。Bowerbird 不往资产文件里写任何东西。
- 位置名只能是资产库内的相对路径：不以 `/` 或盘符开头，不含 `..` 段，分隔符为 `/`（ADR-048）。

**四视图的格子信息**：四视图图片的元数据文件另有顶层字段 `views`，记下图按几行几列排布、每一格是哪个视图：

```jsonc
{
  "views": {
    "rows": 2,
    "cols": 2,
    "cells": ["front", "side", "back", "top"]     // 从左到右、从上到下；取值 front / side / back / top
  }
}
```

格子信息由生成四视图的一方在登记时写入，从图片里算不出来，所以它是真值。

字段的含义见 [`data-model.md`](data-model.md)。

### 文件夹设置

文件夹可以放一份 `_folder.bmeta`，保存这个文件夹在界面上的显示设置，并为其中新入库的资产提供默认值：

```jsonc
{
  "bb": 1,
  "label": "道具",                // 显示名
  "icon": "box",                  // 图标名
  "description": "道具类运行时资产", // 备注
  "defaults": {
    "stage": "runtime",
    "review": "pending",        // 设为 exempt 表示该文件夹免审
    "tags": ["道具"]
  }
}
```

- `label` 是界面上显示的名称，不改变磁盘上的目录名；缺省时显示目录名。
- `icon` 是界面上显示的图标，取自外壳提供的图标集；缺省时显示普通文件夹图标。
- `description` 是备注，显示在检查器的文件夹信息里。
- 这三项只作用于该文件夹本身，不向下继承；在检查器的文件夹形态里编辑。
- 默认值逐项向上继承：某一项在当前文件夹没有设置，就取最近的上级文件夹的设置。
- 默认值在第一次看见文件时算进它在索引里的信息；写元数据文件时随之写入（ADR-074）。之后改文件夹设置不会回头修改已有资产。
- 要让已有的资产也改成默认值，得明确要求套用：网页检查器里的「套用到已有文件」，或命令行与 MCP 的 `folder` 加 `applyToExisting`，都可以先试运行（ADR-091）。规则见 [`api-and-agent.md`](api-and-agent.md)「让 Agent 知道资产库的规范」。
- 默认值不是强制规则：资产的阶段可以和所在文件夹的默认值不同，写入从不因此被拒绝（ADR-090）。

### 包式资产

一个文件夹作为一个资产时：

- 元数据文件放在该文件夹的**旁边**，名为“文件夹名加 `.bmeta`”，其中 `bundle` 为 `true`。
- 扫描器遇到带这种元数据文件的文件夹时，把它当成一个整体，不再进入内部逐个看。
- 内容指纹是目录指纹：包内每个文件写成「相对路径 空格 文件指纹」一行，排序后连起来再算指纹。内置忽略规则在包内照样生效，`.bbignore` 不进包内。
- 包式资产只能通过界面或接口显式创建，扫描器不会自动把普通文件夹判定为包。创建时（ADR-041、ADR-051）：
  - 里面各资产的元数据文件与包文件夹自己的 `_folder.bmeta` 移入回收站；
  - 包的标签取里面资产人工标签的并集；
  - 里面资产指向外面的关系移到包上，外面指向里面的关系改指向包、`slot` 记包内相对路径；
  - 包里不能再套包。
- 入口文件：创建时给了就记在 `fields['bowerbird.bundle'].entry`；没给时依次取 `index.html`、顶层的 HTML 文件、任一 HTML 文件、第一个文件。

### 附属文件

单独没有意义、只被其他资产引用的文件（例如 glTF 的 `.bin`）仍然是资产，有自己的 GUID，由格式插件在提取信息时把 `auxiliary` 置为 `true`。引用它的资产以带 `slot` 的引用关系指向它。附属文件在网格里默认隐藏，可以切换显示。

### 库级数据 `.bowerbird/`

| 路径 | 内容 | 是否真值 |
|------|------|----------|
| `library.json` | 库的 GUID、名称、格式版本、需要的插件及版本范围、库设置 | 是 |
| `tags.json` | 标签定义：分组、颜色、别名 | 是 |
| `views/<名称>.json` | 智能文件夹，即保存的查询条件 | 是 |
| `thumbs/<GUID>.webp` | 手动指定的缩略图 | 是 |
| `trash/<回收标识>/` | 被删除的资产文件、其元数据文件、说明 `info.json` | 是 |
| `versions/` | 版本快照按资产保存的历史文件与按指纹共用的内容，随资产库同步 | 是 |
| `cache/` | 缩略图、预览文件、Agent 摘要文字 | 否，可删除重建；随资产库同步 |

**版本快照**（ADR-135）。每个资产有一份 UTF-8 JSON 历史文件 `versions/history/<键前两位>/<键>.json`。键用资产 GUID，缺少标识时用相对路径的 SHA-256 十六进制值。文件包含 `version: 1`、相对路径 `path`、可选的 `assetId` 和从新到旧的 `points`。每个版本点有提交标识 `id`、时间 `at`、执行者 `actor`、说明 `message` 和内容指纹 `hash`。同一批提交的文件共用提交标识。GUID 用来识别改名、移动和回收后重用原路径的资产。

`hash` 与版本记录一样写作 `sha256:<十六进制指纹>`。去掉前缀后存入 `versions/objects/<前两位>/<完整指纹>`。不同路径和版本可以共用同一份内容。插件先写内容，再写历史，两者都对临时文件执行 `fsync` 后改名。损坏的历史加随机标识与 `.corrupt` 后缀留档。后台回收把留档中能辨认的 64 位十六进制指纹也视为引用，留档读不出来时本轮不删内容。预存进度只保存在内存中。快照不保存元数据文件的历史。关掉插件或改用其他版本插件时，目录原样保留。

多台机器通过同步工具共用一个资产库时，`versions/` 和资产文件、`.bmeta` 可以分批到达。本机尚未同步到的资产保留全部历史，手动清理也会跳过。只有 Bowerbird 从回收站彻底删除资产、清空回收站或清理到期项时，版本快照才按内核通知的资产 GUID 删除历史文件。在 Bowerbird 之外直接删掉资产文件和 `.bmeta` 会一直留下历史。

本机插件数据目录中的 `released.log` 只在本机使用，不随库同步。每行是 Unix 毫秒时间、一个空格和 `sha256:<64 位小写十六进制指纹>`，以换行结束。裁剪或删除历史前追加，回收时跳过空行、坏行和末尾半行，按指纹保留最晚时间并整理重写。日志不可读时告警，本轮不删内容。自动回收和手动清理只删除本机已记录超过一天、且全库历史均未引用的内容。详见 [版本管理](versioning.md)。

**回收说明 `info.json`**：

```jsonc
{
  "bb": 1,
  "id": "<回收标识>",
  "assetId": "<GUID>",
  "name": "chest.glb",
  "originalPath": "props/chest/chest.glb",
  "deletedAt": "2026-11-25T08:30:00Z",
  "deletedBy": "user:cui",
  "bundle": false,
  "batch": "<批次>",        // 一次删除文件夹移入的项共用一个批次
  "recordOnly": false,      // true：只有元数据文件（缺失资产、被替下的元数据文件）
  "seen": false,            // true：只被看见的文件，恢复时只回来文件，不生出元数据文件
  "kind": "sidecar"         // 单独的元数据文件（被替下的、移出资产库的）为 sidecar，文件夹设置为 folder-meta；资产省略
}
```

**旧资产库的生产记录**：出处写在各个资产自己的元数据文件里（ADR-070），库级数据里没有单独的生产记录。带 `.bowerbird/records/` 的旧资产库在第一次全库扫描之后自动转换一次（ADR-074）：

- 每条记录的内容写进它的各个产出的 `provenance`；
- 记录的输入变成产出的来源关系，带上原来的 `role`；
- 多个产出共用一条记录时，记录号变成它们共同的批次号；
- 切图按产出分开的区域，拆给各自的产出，写成 `params.rect`；
- 追加的备注合并进 `note`；
- 元数据文件里的 `origin` 与关系上的 `record` 去掉；
- `.bowerbird/records/` 改名为 `records-converted-<日期>`，不删。

`library.json` 示例：

```jsonc
{
  "bb": 1,
  "id": "0192f000-…",
  "name": "MyLibrary",
  "created": "2026-11-25T00:00:00Z",
  "plugins": {
    "bowerbird.image": "^0.1.0",
    "bowerbird.model": "^0.1.0",
    "community.spine": "^1.4.0"
  },
  "pluginFormats": {                // 非内置插件认领的后缀（ADR-044）
    ".skel": "community.spine"
  },
  "settings": {
    "defaultStage": "production",
    "agentSearchScope": "all",      // all：返回全部并标明状态；approved：默认只返回已通过
    "trashDays": 7,                 // 回收站保留天数，1 到 3650
    "plugins": {                    // 插件随资产库走的设置
      "bowerbird.version-snapshot": { "keep": 10 },  // 每个文件保留的版本数，含当前版
      "bowerbird.model": { "lookdev": "art/lookdev/day.lookdev.json", "thumbnails": "preview" }  // 旧的 "thumbnailLookdev": true 按 preview 读
    },
    "ignoredIssues": []             // 被忽略的问题标识
  }
}
```

- 新建资产库时，`plugins` 写入常开的内置插件，版本范围为 `^<当前版本>`。
- 版本快照默认启用，无须在 `plugins` 中声明。`library.json` 顶层可选数组 `disabledDefaultPlugins` 存放使用者明确停用的默认插件标识，如 `["bowerbird.version-snapshot"]`。重新启用时移出名单，空名单可省略。其他版本插件生效时自动让位，不写入关闭标记。
- 启用一个非内置插件时，内核把它清单里声明的后缀写进 `pluginFormats`；停用不删。

**资产库不携带可执行代码**。`plugins` 只声明这个库需要哪些插件，插件本身安装在本机；插件放在资产库里时拒绝安装、不加载（ADR-012、ADR-052）。打开一个缺少插件的库时，对应格式按未知格式显示，按 `pluginFormats` 在资产上标出缺少哪个插件（ADR-044）。

资产库里可以放 LookDev 预设（`*.lookdev.json`）和它用到的 GLSL 着色文件、HDR、调色表、贴图，都是普通文件。着色文件只在查看器的 WebGL 里运行，不算上面说的可执行代码（ADR-075、ADR-076）。

资产库里也可以有模型源（`*.model.ts`，可选内置的建模插件认领）。它是程序代码，但只在浏览器的沙箱里运行，读不到文件、网络和页面，也调不到接口；服务进程只把它当文本读，不运行（ADR-122）。所以打开别人的资产库，服务进程里不会运行来自该资产库的程序代码。见 [`modeling-plugin.md`](modeling-plugin.md)。

- 源对它引用的文件（`import` 的别的源、导入的底模、用到的贴图）有来源关系（`source`），角色是「引用的源」或「数据文件」，按路径配（ADR-128）。
- 源生成的成品 `<名字>.glb` 在源旁边，是另一个资产。它的元数据里有一条指向源的来源关系（角色 `model-source`），记着生成时源的内容指纹；和源相同的归属关系；出处 `method` 为 `bowerbird.modeling/build`（ADR-121、ADR-123）。

### 本机数据目录

可重建且不适合同步的数据，以及临时文件，放在本机，默认位置 `~/.bowerbird/`，可用环境变量 `BOWERBIRD_HOME` 修改：

| 路径 | 内容 |
|------|------|
| `config.json` | 服务设置：监听地址与端口；`libraries`，已登记的资产库，每项含标识与根文件夹；各库的缓存目录覆盖（`cacheDirs`）；扫描间隔（`scanIntervalMinutes`）；并发数；允许的来源（`allowedOrigins`）；各插件只在本机的设置（`scope` 为 `machine` 的设置项，访问凭据属于这一类）；按路径安装的插件（`installed`） |
| `plugins/` | 本机按包名安装的第三方插件 |
| `libraries/<库 GUID>/index.sqlite` | 索引数据库与任务队列，每个资产库一份 |
| `libraries/<库 GUID>/plugins/<插件标识>/` | 插件数据目录，例如关键词搜索的全文索引（ADR-028） |
| `tmp/<插件标识>/` | 插件临时目录，例如创建插件没挑中的候选产出；不进资产库，可随时清理 |
| `logs/` | 运行日志 |

**多个资产库与多个工作副本**：一个 Bowerbird 可以登记多个资产库，在界面上切换。已登记的资产库列在 `config.json` 的 `libraries` 里，索引按库分开存放。同一个资产库在同一台机器上存在多份检出（如 `git worktree` 或复制出的工作副本，共享同一个 `library.json` GUID）时，首次登记的副本沿用库 GUID，其余副本按规范路径派生确定性副本标识 `<库 GUID>~<规范路径哈希前8位>`，各自拥有独立的 `index.sqlite`、`writer.lock` 与插件数据目录（ADR-101）；命令行在未显式登记的工作副本里运行时，以不写入 `config.json` 的方式复用该副本的持久化索引。

索引数据库不放进资产库，因为数据库文件位于 NAS 或云盘同步目录时容易损坏或产生冲突副本。索引丢失后可以从资产库完整重建。

缩略图、预览文件与 Agent 摘要保存在资产库内的 `.bowerbird/cache/`，随资产库一起同步与做版本管理：一个人生成过，其他人同步下来就有，不必重新生成。缓存文件以缓存键命名，写入后不再修改，所以同步时只会新增、不会冲突。缓存目录可以在本机配置里改到别处，改了之后这台机器的缓存不再随资产库同步。

### 忽略规则

以下内容不进资产库：

- 内置忽略：`.bowerbird/`、`*.bmeta`、`_folder.bmeta`、`.bbignore`、以点开头的文件和目录、`Thumbs.db`、`desktop.ini`、`~$*`、`*.tmp`、`*.part`、`*.crdownload`。
- 资产库根目录的 `.bbignore`，语法与 `.gitignore` 相同。

忽略规则改了之后（ADR-067）：

- 只被看见的文件被规则命中：直接从索引里消失。
- 有元数据文件的资产被规则命中：自动移出资产库。文件不动，元数据文件移入回收站。引用它的资产显示断链，与删除资产时一致。规则仍命中时不让恢复，提示先改 `.bbignore`（ADR-074）。
- 命令 `bb untrack` 与接口 `POST /assets/{id}/untrack` 手动做同样的事：移出资产库、不动文件。移出后文件仍在，下一次扫描把它当成只被看见的文件。

### 格式版本与迁移

- `bb` 字段是格式版本号，当前为 `1`。
- 只增加可选字段不升版本号。改变已有字段含义才升版本号，并随版本提供一次性迁移命令。
- `provenance` 是新增的可选字段，版本号不升：旧版本读到不认识的字段会原样保留（ADR-074）。
- `library.json` 的版本号高于自己支持的版本时，Bowerbird 以只读方式打开该资产库并提示升级；写操作返回 `read_only`。

### 云盘冲突副本的命名

两台机器同时改了同一份元数据文件时，云盘留下的冲突副本按下面的命名识别（ADR-051）：

| 云盘 | `chest.glb.bmeta` 的冲突副本 |
|------|------|
| Dropbox | `chest.glb (某人's conflicted copy 2026-11-25).bmeta`，也认 `conflict`、`冲突` 的本地化写法 |
| Google Drive | `chest.glb (1).bmeta` |
| iCloud | `chest.glb 2.bmeta` |
| OneDrive | `chest.glb-<机器名>.bmeta` |

读得出的副本不看名字，按里面的 GUID 找到正本；读不出的才按命名找。

## 待解决

（暂无）

## 相关

- 字段语义：[`data-model.md`](data-model.md)。
- 外部改动如何被收进来：[`sync-and-integrity.md`](sync-and-integrity.md)。
- 缓存的生成与失效：[`pipeline-and-cache.md`](pipeline-and-cache.md)。
- 决策：ADR-008、ADR-012、ADR-016、ADR-017、ADR-018、ADR-019、ADR-022、ADR-025、ADR-026、ADR-028、ADR-041、ADR-044、ADR-048、ADR-051、ADR-052、ADR-067、ADR-070、ADR-073、ADR-074、ADR-090、ADR-091、ADR-101、ADR-121、ADR-122、ADR-124、ADR-128。
- 已有答案的原待解决项：云盘冲突副本的命名见上文与 ADR-051。
