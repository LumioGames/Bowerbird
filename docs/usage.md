# Bowerbird 使用说明

Bowerbird 是一个网页版的游戏资产管理器，源码公开：把图片、视频、音频、3D 模型、文档等资产放进一个磁盘文件夹统一管理，人用浏览器浏览、预览、校验、追溯，Agent 用命令行或 MCP 检索、登记、取用。

本文说明怎么安装、启动、在局域网里共用、用命令行与 MCP，以及用 Docker 部署。

## 安装

需要 Node.js 22.12 或更新版本。

```bash
# 全局安装，之后可以直接用 bb 命令（bb 与 bowerbird 是同一个命令）
npm install -g bowerbird
bb serve ~/Art/星落

# 或者不安装，直接运行（第一次要下载依赖，稍等）
npx bowerbird serve ~/Art/星落
```

`bowerbird` 是自包含的单包发布：里面带着内核、服务、命令行、MCP、网页外壳和十一个内置插件（图片、视频、音频、3D 模型、3D 场景、文档、关键词搜索七个常开；版本快照默认启用，可按库关闭；生图与贴图、Tripo3D 生成模型、建模三个试验插件按资产库启用），不依赖额外的 `@bowerbird/*` 作用域包。安装只包含运行要用的东西：网页外壳与插件的网页部分都已构建好，不带构建工具，也不装 React。写插件才需要构建工具 `@bowerbird/plugin-build`，见 [插件开发](plugin-development.md)。

### 安装本地构建的包

还没发布时，从源码打出单个 `bowerbird` 安装包，装进任意文件夹即可：

```bash
# 在源码目录
pnpm install
pnpm build
mkdir -p .tmp/pack
pnpm --filter bowerbird pack --pack-destination .tmp/pack

# 装到任意文件夹
mkdir -p ~/bowerbird-local && cd ~/bowerbird-local
npm init -y
npm install <源码目录>/.tmp/pack/bowerbird-*.tgz
npx bb serve ~/Art/星落
```

打 `bowerbird` 包时会自动把运行时包、构建好的十一个内置插件与网页外壳打包并复制进去，所以先要 `pnpm build`。

### 从源码直接运行

```bash
pnpm install
pnpm build
node packages/cli/dist/index.js serve ~/Art/星落
```

## 启动

```bash
bb serve ~/Art/星落
```

- 给出的文件夹会登记为资产库，并作为这次打开的库。文件夹不存在时会新建一个空文件夹。
- 启动后在浏览器打开命令打印的地址，默认是 `http://127.0.0.1:7420`。
- 文件夹里已经有文件、但还不是资产库时，网页上会先说明首次打开会做什么（只读取文件，不改动它们，也不在旁边写东西；哪些格式还没有插件能读），确认后才开始读取；读取可以停止，下次接着做。
- 给一个文件记下标签、描述、关系、出处等信息之后，它旁边才会多一个同名的 `.bmeta` 元数据文件。没人动过的文件旁边什么都不写。
- 第一次在一个浏览器里打开有资产的库时，浏览页会走一个五步的导览；其他页面第一次打开时，一个小手指指着那页最主要的按钮说一句话；网格里第一次出现某类文件时，也会指着它说这种文件能做什么。左栏左下角的「?」里可以重新看导览，或者关掉这些提示。
- 只想把文件夹初始化为资产库、不启动服务时用 `bb init <目录>`。它只写 `.bowerbird/` 文件夹。
- 服务是用来看和加速的。不开服务，命令也能读写资产库，见下文「命令行」。
- 不带目录的 `bb serve` 打开之前登记过的资产库。
- **更新后重启**：`npm i -g bowerbird` 升级或源码目录重新 `pnpm build` 后，仍在运行的旧服务会自动检测到程序变化，并在网页左下角提示重启服务后生效。
- **Git LFS 指针检查**：若资产库位于 Git LFS 仓库而本机尚未安装 `git-lfs` 或未拉取 LFS 文件，扫描器会自动识别 LFS 指针文件，保持原 `.bmeta` 不变并在 `bb health` 与网页完整性页提示先装 `git-lfs` 再执行 `git lfs pull`。

**启动参数与环境变量**（优先级高于本机配置）：

| 参数 / 变量 | 作用 | 默认 |
|-------------|------|------|
| `--host <地址>` | 监听地址 | `127.0.0.1` |
| `--port <端口>` | 端口 | `7420` |
| `BOWERBIRD_HOME` | 本机数据目录：本机配置、索引、日志、安装的插件、临时文件 | `~/.bowerbird` |

**数据放在哪**：

- 资产库文件夹是唯一真值：资产文件、记过信息的文件旁边的 `.bmeta`（标签、关系、出处等都在里面）、`.bowerbird/` 下的库级数据（库设置、标签定义、智能文件夹、缩略图缓存）。整个文件夹可以用任何同步工具同步。
- 之前版本的资产库里有 `.bowerbird/records/`（生产记录）。第一次打开时，记录的内容自动写进各个产出的 `.bmeta`，这个文件夹改名为 `records-converted-<日期>` 留着，不删。
- 本机数据目录（`BOWERBIRD_HOME`）里的索引都能从资产库重建，删掉后重新启动会重建。

## 多个资产库

一个资产库就是一个根文件夹，一个 Bowerbird 可以登记多个：

- 每次 `bb serve <目录>` 都会把目录登记进本机配置；也可以在网页的资产库菜单里「添加资产库…」。
- 在网页上切换资产库只影响自己的浏览器，不影响别人正在看的页面。
- 接口地址里带着库的标识：`/api/v1/libraries/{库标识}/…`。命令行用 `--library <库标识或名称>` 指定；不指定时用工作目录所在的资产库，不在资产库文件夹里时用默认库。
- 各库的索引分开存放在本机数据目录。
- **同一仓库的多个工作副本（如 `git worktree`）**：并行开发检出多份同一资产库时，无需临时改 `BOWERBIRD_HOME`。额外工作副本按规范路径自动隔离索引与写锁，在 worktree 内直接运行 `bb` 或 MCP 会操作当前副本、不会误写主副本，也不会污染本机配置列表；若需要在网页里同时打开该副本，直接 `bb serve <副本目录>` 即可复用同一份索引。
- **标签管理与整理**：在网页检查器输入标签时会自动联想已有标签和别名；打入近似标签（「3D 设定图」vs「3D设定图」）时可一键改用已有标签；打入「待验收」「定稿」「运行时」等状态/阶段词时会温和提示改用「校验状态」或「物料阶段」。在 `/tags` 页面可以分组、改名、处理「疑似重复的标签」并通过搜索弹窗合并到任意目标标签。

## 启用生成功能

1. 打开「设置 → 插件」，为当前资产库启用「生图与贴图」或「Tripo3D MCP」。两者都是试验功能，行为与数据格式可能调整。
2. 生图时，在插件的本机设置里选择网关，填写地址和密钥并保存。点「测试连通」，通过后点「拉取模型清单」，再选要用的模型。测试通过后仍需确认清单中有可用的模型。
3. 生成模型时，在 Tripo3D MCP 的设置里选择本机命令、远程 MCP 地址或 Tripo REST，按连接方式填写地址与凭据，保存后点「立即检测」。生图网关和 REST 地址不能带查询串。远程 MCP 地址可以带查询串，密钥请放在请求头里。
4. 点左栏「画布 → 新建画布」，或从顶栏「新建」选创建方式。添加节点、连线传入素材，在右侧设置参数。生图默认出四张候选，选一张定稿。再次定稿可为本节点创建的资产保存新版本。草稿只保存在本机。

## 废弃标记

选中一个或多个资产，在菜单里点「标为废弃」。文件留在原处，默认浏览和搜索会隐藏它们。打开左栏「废弃」或搜索 `is:discarded`，可以「取消废弃」，也可以清理选中项或全部废弃资产。

清理会把文件移入回收站，把下游的来源关系接到上游，去掉指向废弃稿的参考。仍有引用或无法安全改接的项目默认跳过。从回收站恢复后仍带废弃标记，已经改接的关系不会自动改回。命令行用 `bb rm --discarded <路径>` 清理指定项，或用 `bb rm --discarded --all` 清理全部。

## 模型的画面：LookDev

模型查看器的光照、着色、后期和背景由一份 LookDev 预设决定：内置六份默认 PBR，也可以在资产库里放 `*.lookdev.json` 和着色文件，让查看器、对比页、缩略图和 `bb render` 按游戏自己的画面渲染。怎么配、文件格式、各步骤的算法和迁移说明见 [LookDev](lookdev.md)。

## 模型和它的动作

只有骨骼和关键帧、没有网格的 GLB / glTF / FBX 是「动画」，和 3D 模型分开列，角标是片段数与总时长；`format:animation` 单独搜它们。

- **配对**：把动作文件和模型放在同一个文件夹，文件名以模型的名字开头（`hero.glb` 配 `hero@walk.glb`、`hero_run.glb`；FBX 配 FBX），骨骼名对得上，登记时就自动配好——动画用引用关系指向模型。模型要先在文件夹里（或和动作文件一起放进来）；后放进来的不会自动配。模型的查看器里能看到自带的片段和这些动作文件的片段，打开动作文件时借模型的网格来播。没配上的画骨骼；在查看器里「配一个模型…」可以手工指定，或者用 `bb apply` 给动画的 `relations.add` 加一条 `{"type": "uses", "to": "<模型的 GUID 或路径>", "slot": "hero.glb"}`（`slot` 写模型的文件名，以后重新提取时这条关系就原样保留）。
- **播放**：空格播放，`←` `→` 逐帧（按住 Shift 一次十帧），面板「动作」里调速、看帧数与是否循环、预览两段片段之间的过渡。
- **显示名**：片段可以起一个显示名（例如中文名），在列表里点铅笔改；也可以用 `bb apply` 写：

  ```bash
  echo '{"path": "characters/hero@walk.glb", "fields": {"bowerbird-model": {"clips": {"walk": {"title": "行走", "loop": true}}}}}' | bb apply -
  ```

  键是文件里的片段名；显示名记在片段所在的那个文件上。
- **出图**：`bb render hero.glb --param clip=walk --param time=0.5` 摆到那一帧再拍，取景按那一帧；`clip` 认片段名、显示名或序号。

## 局域网与安全

Bowerbird 没有登录功能。请先读完这一节再打开局域网访问。

- **默认只有这台电脑能访问**：服务只监听 `127.0.0.1`。
- **打开局域网访问**：`bb serve <目录> --host 0.0.0.0`，或在网页设置里改监听地址后重启。启动时会打印警告。
- **打开之后，局域网里任何能访问这个地址的人，都能读写整个资产库，也能在这台电脑上安装插件，也就是运行任何程序。** 其他电脑上能用的功能与本机相同，包括修改设置。只在可信的局域网里这样做。
- **不得直接暴露到公网。** 确实需要从外网访问时，在前面放一个带鉴权的反向代理（例如带登录的 Nginx、Caddy、Traefik，或公司的单点登录网关），只让通过鉴权的人到达 Bowerbird。
- **执行者只是留痕**：写操作记下执行者（`user:<名字>` 或 `agent:<名字>`），在网页设置里填自己的名字；没填时记为「未署名」。它不是身份认证，谁都可以填任何名字。
- **请求来源校验**：服务检查请求的主机头与来源头，拒绝陌生网页借你的浏览器访问本机服务（包括 DNS 重绑定）。默认不提供跨域访问。打开局域网访问后，用 IP 地址或这台电脑的主机名访问都可以；其他名字（例如内网域名）要加进 `allowedOrigins`。
  - 用反向代理时，把对外的地址加进本机配置的 `allowedOrigins`（例如 `"allowedOrigins": ["https://assets.example.com"]`，位于 `~/.bowerbird/config.json`），否则代理转发来的请求会被拒绝。
- **网页原型类资产**在不带同源权限的沙箱框架里运行，读不到 Bowerbird 的接口。
- **只在本机执行的动作**：「用默认程序打开」「在文件夹中显示」以及导出到服务器上的目录，是在运行 Bowerbird 的那台电脑上执行的，只接受那台电脑发来的请求；从其他电脑打开页面时换成「下载源文件」与下载压缩包。经过反向代理转发的请求一律按其他电脑处理。
- **删除可以恢复**：所有删除都先进回收站，默认保留 7 天。
- **只安装来源可信的插件**：插件运行在服务进程里，与服务拥有相同的文件与网络权限，没有沙箱。
- **访问密钥只写不读**：插件里标为只写的设置（例如 AI 服务的访问密钥）保存在本机配置里，接口与网页只告诉你「已设置」（值显示为 `{ "set": true }`），不会把密钥本身发回浏览器或客户端。保存其他设置时原样带回这个占位，密钥保持不变；要清除就把它设为 `null`。

## 版本快照

「版本快照」随主包安装，默认启用。Bowerbird 覆盖文件前会保存旧内容。在版本页可以预览、对比或恢复。启用其他版本存储后，快照自动让位，旧快照不会搬到新插件里。

快照在资产库的 `.bowerbird/versions/`，同步库时会一起带走。版本快照首次写入这个目录时会在里面创建只含一行 `*` 的 `.gitignore`，让 Git 忽略快照，已有的 `.gitignore` 保持原样。相同内容只存一份，实际占用取决于不同版本的文件大小。默认每个文件保留最近 10 版，自动清理还会保留最早一版。在「设置 → 插件 → 版本快照」查看占用、调整保留数量，或点「清理旧版本…」只留当前一版。

文件系统支持写时复制时，默认会预先保存已有元数据的资产。其他文件系统默认关闭预存，手动打开可能多占一整份资产的空间。未预存时，外部程序第一次覆盖前的内容可能找不回。

要停用快照，在「设置 → 插件」关闭当前库的「版本快照」。如果没有其他版本插件能保住旧内容，画布「迭代出新版本」每次覆盖前都会提示。版本记录里的指纹、时间和说明不能用来还原文件。

## 版本插件：Git LFS

装上这个插件之后，资产详情的「版本」页可以预览旧版本、把两个版本放在一起对比、把旧版本恢复为当前版本，「上游已更新」横幅里的「对比上游的变化」也能用。旧内容来自 Git：插件不自己发明存储，读的是 Git 仓库的提交历史，大文件走 Git LFS。

它是可选插件，不随 `bowerbird` 一起安装，装上之后也要在资产库里启用才生效。这台电脑上要有 `git`；用托管方式还要有 `git-lfs`。

### 安装与启用

插件还没有发布到 npm，现在从源码安装：

```bash
# 在 Bowerbird 的源码目录
pnpm install && pnpm build
bb plugin add ./plugins-optional/version-git
```

- 也可以在网页的 设置 → 插件 → 安装插件… 里填这个文件夹的完整路径。
- 按路径安装记下的是这个文件夹的位置，不复制；文件夹挪走后插件就找不到了。想放到别处，把里面的 `package.json` 和 `dist/` 一起拷过去，再对拷过去的文件夹运行 `bb plugin add`。
- 正在运行的服务重启后才认得新装的插件。
- 然后在网页的 设置 → 插件 里，对要用它的资产库打开「启用 Git LFS」。一个资产库同一时间只用一个版本插件。
- 版本页里的「选择版本插件…」是按包名从 npm 安装的，只适用于已经发布的包。

### 两种方式

在 设置 → 插件 → Git LFS 的设置里选「方式」。它是资产库的设置，随资产库保存。两种方式都不改写历史：不修改已有的提交，不变基，不重置，不强制推送，不切换分支。

**只读已有仓库（默认）**。资产库已经在一个 Git 仓库里、仓库由你自己（或你的工程）管理时用它，例如资产库是游戏工程仓库里的 `Art/` 文件夹。

- 插件从不提交、从不推送、不动暂存区、不改 `.gitattributes`，也不会建仓库。它只执行读的命令：`git rev-parse`、`git log`、`git cat-file`，并直接读仓库里的 LFS 对象文件。
- 版本页里，**提交过的版本**能预览、对比、恢复；没提交过的显示「未保存内容」。
- 恢复旧版本会把那一版的内容写回文件，并多一条版本记录。这是工作区里的一个改动，由你自己决定什么时候提交。
- 没有提交过的内容被替换或被恢复覆盖之后找不回来，和没有版本插件时一样。要留住一版，先提交它。
- 新克隆的仓库只带当前版本的 LFS 对象，清理过本机 LFS 对象的仓库也是。旧版本的对象不在这台电脑上时，那一版显示「未保存内容」。两个办法：
  - 在仓库里运行一次 `git lfs fetch --all`，把历史上的对象都取回来；或
  - 在插件设置里打开「取回本机没有的 LFS 对象」（本机设置，默认关）。打开后，读到这样的版本时插件用 `git lfs smudge` 从远端取回：要联网，用的是这台电脑上 Git 的凭据，取回的对象存进仓库的 LFS 对象目录。
- 只看当前检出的分支上的提交；文件改过名、挪过位置也能跟着找回去。

**托管仓库**。资产库文件夹自己就是一个仓库（或还不在任何仓库里），想让插件替你留下每一版时选它。

- 第一次：没有仓库就在资产库文件夹里 `git init`，运行 `git lfs install --local`，在 `.gitattributes` 末尾写一段带起止标记的规则（元数据文件和常见文本格式按普通文件管理，其余交给 Git LFS，都不做换行符转换），然后把现有内容提交一次。
- 之后每次改动（登记、替换内容、改标签、移动、删除……）在几秒内提交一次，提交的作者是做这次改动的人或 Agent。每次打开资产库时，先把你在外面改了还没提交的文件收进一次提交。例外：不开服务的命令（如 `bb tag`）和服务刚启动的那一会儿做的改动，常被这次「收进」先提交，作者记为 Bowerbird；内容照样保存。
- 第一次提交整个资产库要一段时间（资产库越大越久）。这期间替换内容或恢复旧版本会等它做完，好让被换下去的那一版先存进仓库。
- Bowerbird 不收进资产库的文件，仓库也不收：以点开头的文件（如 `.DS_Store`）、`Thumbs.db`、`desktop.ini`、`~$*`、`*.tmp`、`*.part`、`*.crdownload`。插件把它们写在仓库的 `.git/info/exclude` 里一段带起止标记的规则中，这个文件不进提交；你自己写在那段之外的规则不动。`.bbignore` 里的规则在打开时收进外面改动的那次提交里也照办（`.bowerbird/` 除外）。
- 插件执行的写命令只有：`git init`、`git lfs install --local`、`git add`、`git rm --cached`、`git commit`；另外会改写 `.gitattributes` 与 `.git/info/exclude` 里自己的那一段。提交时跳过提交钩子和签名。
- **不自动推送。** 要和远端同步时，先自己配置远端（`git remote add origin <地址>`），再调用插件的接口：

  ```bash
  curl -X POST 'http://127.0.0.1:7420/api/v1/plugins/bowerbird.version-git/sync'
  ```

  只有远端有新提交时快进（`git fetch`、`git merge --ff-only`）；只有本机有新提交时推送（`git lfs push`、`git push`）；两边都有新提交时什么都不做，在回答的 `conflicts` 里说明，由你自己处理。
- 选了托管，但资产库在更大的仓库里面：不生效，照只读方式工作。这台电脑上没有 `git-lfs`：不提交任何东西。
- Git LFS 对每个版本保存完整文件，不会减少总体积。资产库不要放在云盘同步目录里，Git 仓库在其中容易损坏。

想知道插件现在按哪种方式工作、读的是哪个仓库：

```bash
curl 'http://127.0.0.1:7420/api/v1/plugins/bowerbird.version-git/status'
```

打开了多个资产库时，两个地址后面都加 `?library=<资产库标识>`。

## 版本插件：Lore

[Lore](https://github.com/EpicGames/lore) 是 Epic 开源的版本控制系统，为游戏里的大文件设计：按块存储、块级去重，一个大文件只改了一小块，只多存那一小块。装上这个插件之后，版本页的预览、对比、恢复和「对比上游的变化」都能用，和 Git LFS 插件一样；两个插件一个资产库只用一个。

它是可选插件，不随 `bowerbird` 一起安装，装上之后也要在资产库里启用才生效。这台电脑上要有 `lore` 命令（测过的是 0.15.0），装法见 Lore 的说明：从 [发布页](https://github.com/EpicGames/lore/releases) 下载，或运行它的安装脚本，让 `lore` 在 PATH 里。Lore 还在 1.0 之前，命令和格式可能变化。

### 安装与启用

插件还没有发布到 npm，现在从源码安装：

```bash
# 在 Bowerbird 的源码目录
pnpm install && pnpm build
bb plugin add ./plugins-optional/version-lore
```

- 也可以在网页的 设置 → 插件 → 安装插件… 里填这个文件夹的完整路径；按路径安装的说明同 Git LFS 插件。
- 正在运行的服务重启后才认得新装的插件。
- 然后在网页的 设置 → 插件 里，对要用它的资产库打开「启用 Lore」。

### 两种方式

在 设置 → 插件 → Lore 的设置里选「方式」。它是资产库的设置，随资产库保存。两种方式都不改写历史。

**只读已有工作区（默认）**。资产库已经在一个 Lore 工作区里、工作区由你自己（或你的工程）管理时用它，例如资产库是虚幻工程里的 `Content/Library/` 文件夹。

- 插件从不暂存、提交、推送、同步、加锁，也不写 `.loreignore`。它只运行读的命令：`lore --version`、`lore file history`、`lore file write`（写到插件自己的数据目录）、`lore repository info`、`lore status --revision-only`。
- 版本页里，**提交过的版本**能预览、对比、恢复；没提交过的显示「未保存内容」。
- 恢复旧版本会把那一版的内容写回文件，并多一条版本记录。这是工作区里的一个改动，由你自己决定什么时候提交。
- 一个版本的内容不在这台电脑上时（例如刚克隆下来的工作区），Lore 从服务器取回：要联网，用的是这台电脑上 Lore 的登录。这台电脑上已经有的，插件不去问服务器。
- 服务器上有、这台电脑还没同步到的版本，在你同步之后才出现在版本页里。

**托管工作区**。资产库文件夹自己就是一个工作区（或还不在任何工作区里），想让插件替你留下每一版时选它。工作区建在哪里，由同一页的「服务器」决定，只在建工作区的那一次用：

- **只在这台电脑上**：「服务器」留空。插件运行 `lore --offline repository create`，不要服务器，历史只在这台电脑上。**离线建的工作区以后不能再接服务器**；以后想多人共用，第一次启用之前就填好服务器。
- **放在你自己部署的服务器上**：填服务器地址，例如 `lore://192.168.1.50:41337`；服务器就在这台电脑上时写 `lore://127.0.0.1:41337`。地址后面可以带仓库名（`lore://192.168.1.50:41337/art`），不带就用资产库文件夹名（只留英文字母、数字、`.`、`_`、`-`，其余换成 `-`）。没配证书的服务器（例如零配置启动的 `loreserver`）写 `lore://`，配了证书的写 `lores://`；只写 `IP:端口`、不写前缀时，Lore 当它是 `lores://`。
  - 服务器连不上、或者建库失败时，插件什么都不建，也不会改成离线建；原因写在插件的状态里。改好地址再保存一次设置（或重新打开资产库）就会再试；在那之前不留版本。
  - 服务器上已经有同名的仓库时也建不成。要么在地址后面写上另一个仓库名（`lore://192.168.1.50:41337/art-2`）再保存设置；要么那就是你要用的仓库，用 `lore clone` 把它克隆到一个新文件夹，再把那个文件夹作为资产库打开。
  - 服务器要登录时，先在运行 Bowerbird 的这台电脑上用 Lore 自己的命令登录（`lore login`）。插件不经手任何密码或令牌。
  - 部署服务器见 Lore 的文档（`loreserver`，默认端口 41337）。最快的试法是 Lore 安装脚本的 `--demo`，但它的数据放在临时目录、重启就没，只适合试用。
- 第一次启用：建工作区；在 `.loreignore` 开头写一段带起止标记的规则（Bowerbird 不收进资产库的文件工作区也不收：以点开头的文件、`Thumbs.db`、`desktop.ini`、`~$*`、`*.tmp`、`*.part`、`*.crdownload`，加上资产库 `.bbignore` 里的规则；这一段之外的内容插件不动，你写在它下面的规则优先）；然后把现有内容提交一次。
- 之后每次改动（登记、替换内容、改标签、移动、删除、放进回收站、从回收站恢复……）在几秒内提交一次，Lore 里记的创建者就是做这次改动的人或 Agent。移动的文件、放进回收站又恢复的文件，历史都跟着走。每次打开资产库时，先把你在外面改了还没提交的文件收进一次提交，创建者记为 `bowerbird`。
- 提交只在这台电脑上做，服务器连不上也照常提交，同步时再推上去。
- **不自动推送。** 要和服务器同步时，在设置 → 插件 → Lore 的「版本库状态」里点「同步」，或运行 `bb sync`（Agent 用 MCP 的 `bb_sync`）：

  先把资产库里还没提交的改动收进一次提交（创建者 `bowerbird`；刚做完几秒、还没来得及提交的改动也在里面），拉下来的版本就不会盖掉它们。然后只有服务器有新版本时拉下来（`lore sync`）；只有本机有新版本时推上去（`lore push`）；两边都有时什么都不做，告诉你怎么合并（见下）。离线建的工作区没有服务器，不能同步。同步期间的改动等同步完再提交，替换内容、恢复版本也要等同步做完。
- **两边都有新版本时**：在资产库文件夹里运行 `lore sync` 合并，再同步一次把合并结果推上去。
  - 两个人改了同一个资产的信息（标签、描述……）：那份 `.bmeta` 里会夹着两边，资产库的「完整性」里多一条「元数据冲突」，列出两边的标签，选「保留这台电脑的」「保留另一份」或「合并两份」（标签取两边的，一边删掉的不加回来）。选完插件会告诉 Lore 这个文件解决了，接着照常提交。
  - 两个人改了同一个图片、模型这类文件：Lore 留下这台电脑的那一版，旁边多出 `<文件>~base`、`<文件>~theirs`。插件不替你选：在资产库文件夹里运行 `lore branch merge resolve mine <文件>` 留这台电脑的，或 `lore branch merge resolve theirs <文件>` 换成另一边的，再删掉旁边那两个文件。
  - 没解决之前，Lore 不让提交任何改动。改动不会丢：「完整性」里有一条「改动没存成版本」，说明是哪些文件还在冲突里；解决以后点「重试」，或者等下一次改动时一起提交。
- 别人合并后推上去的版本，同步下来以后，有些数据还要从服务器取一次。插件同步时会顺便取（联网扫一遍工作区）；还缺时，那一次提交联网做。取不到（比如这时断网）时下一次提交或点「重试」会再去取，那时服务器要连得上。
- 在「完整性」里选好留哪份（或合并两份）以后，带冲突标记的原文件直接被盖掉，不进回收站：两边都在 Lore 的历史里，放进回收站反而会同步到对方那边，让他的回收站里多一条。
- **提交失败看得见**：没能存成版本时，「完整性」里有一条「改动没存成版本」，写着原因和几个文件等着；设置 → 插件 → Lore 的「版本库状态」里也有，`bb version-store` 也会说。
- 别人要一起用这个资产库：在自己的电脑上 `lore clone lore://192.168.1.50:41337/art <文件夹>`，再把那个文件夹作为资产库打开、启用 Lore 插件、选「托管工作区」。
- 选了托管，但资产库在更大的工作区里面：不生效，照只读方式工作。
- `.loreignore` 里插件那一段下面你自己写的规则优先：
  - Bowerbird 不收、又想放进 Lore 给别人的文件（交互原型、出图记录），写 `!ux/prototype/`、`!ux/prototype/**`、`!*.prompt.md`；它们在打开资产库和同步之前的整库提交里收进去。
  - 缩略图缓存 `.bowerbird/cache/` 默认也进 Lore，别人同步下来不用重新生成缩略图；不想要的写 `.bowerbird/cache/`。
- 从 Git LFS 插件换成 Lore 插件（或反过来），以前那个插件存的旧版本不会搬过来，版本页上显示「未保存内容」；换回去还能看。在 Git LFS 和 Lore 之间切换时，会先问你要不要停用另一个。版本快照会自动让位。
- 插件第一次打开某个大文件的版本列表时，要把每个旧版本从 Lore 读出来算一遍指纹（Lore 用的指纹和 Bowerbird 的不一样），之后从缓存读。刚克隆下来的工作区，旧版本的内容要从服务器一版一版取回来，第一次会更慢。
- 要登录的服务器还没有测过：提交时记的创建者和你在 Lore 里登录的用户不是同一个人时，推送收不收由服务器决定。

想知道插件现在按哪种方式工作、读的是哪个工作区、连的是哪台服务器、本机和服务器是否各有对方没有的版本，看设置 → 插件 → Lore 的「版本库状态」，或运行 `bb version-store`。插件自己的接口还在：

```bash
curl 'http://127.0.0.1:7420/api/v1/plugins/bowerbird.version-lore/status'
curl -X POST 'http://127.0.0.1:7420/api/v1/plugins/bowerbird.version-lore/sync'
```

打开了多个资产库时，两个地址后面都加 `?library=<资产库标识>`。

## 命令行

输出语言依次取 `--lang`、非空的 `BOWERBIRD_LANG`、系统语言。用 `bb --lang en --help` 查看英文帮助，详见[语言](#语言)。

所有子命令都支持 `--json`，输出接口原样的 JSON，便于脚本与 Agent 解析；出错时退出码为 1，`--json` 下错误也以 JSON 输出到标准输出。

**不需要先开服务。** 命令按顺序找要用的服务：

1. `--server` 或 `BOWERBIRD_URL` 给出的服务；
2. 这台电脑上 `bb serve` 正在运行的服务；
3. `127.0.0.1:7420` 上能应答的服务。

后两种只在它打开了这条命令要用的资产库时才用。都没有时，命令自己打开资产库，读写完就退出：

- 开头先对一遍账，看看服务没开的这段时间文件夹里有什么变化。大资产库上会多等一会儿，这种库建议开着服务用。
- 缩略图、格式识别这类加工不在命令里做，留到下次服务启动。
- 同一个资产库同一时刻只有一个进程在写。另一个进程正在写时，命令报 `conflict`。

| 选项 / 变量 | 作用 | 默认 |
|-------------|------|------|
| `--server <地址>` / `BOWERBIRD_URL` | 用这个服务，例如另一台电脑上的 | 不设：按上面的顺序找，找不到就自己打开资产库 |
| `--library <标识或名称>` | 资产库 | 工作目录所在的资产库文件夹（没登记过就登记）；否则这台电脑的默认资产库 |
| `BOWERBIRD_ACTOR` | 写操作记下的执行者，例如 `user:lin` 或 `agent:modeler`；只写名字时当作 `user:<名字>` | `user:unnamed`（未署名） |

命令行的命令与 MCP 的工具出自同一份定义，参数与输出的文字相同。

| 命令 | 作用 |
|------|------|
| `bb init <目录> [--name 名称]` | 把一个文件夹初始化为资产库；只写 `.bowerbird/` |
| `bb serve [目录] [--host] [--port]` | 启动服务 |
| `bb search <查询>` | 搜索，支持文本语法 |
| `bb get <GUID 或路径>` | 详情：技术信息、出处、关系、问题、摘要 |
| `bb trace <GUID 或路径> [--direction up\|down\|both] [--types source,reference] [--depth 5]` | 追溯，默认走来源与参考 |
| `bb add <文件…> [--folder] [--stage] [--tag] [--description] [--source] [--reference] [--role] [--method] [--tool] [--prompt] [--param 名=值] [--note] [--batch] [--on-conflict]` | 登记资产，可同时说出来源、参考与出处 |
| `bb apply <清单> [--dry-run]` | 按清单写入每个资产应有的信息，只写有差别的部分 |
| `bb tag <GUID 或路径…> [--add 标签] [--remove 标签]` | 增删标签 |
| `bb retarget --from <资产> --to <资产> [--types] [--apply]` | 把指向一个资产的关系全部换成指向另一个；不带 `--apply` 只预览 |
| `bb export <GUID 或路径…> [--to <目录>] [--with-deps] [--flat]` | 文件在哪，或导出到目录 |
| `bb render <GUID 或路径> [--size 宽x高] [--out 文件] [--param 名=值] [--params JSON]` | 用这台电脑上的浏览器给资产出一张 PNG，和查看器看到的一样 |
| `bb build <GUID 或路径> [--param 名=值] [--params JSON]` | 用这台电脑上的浏览器把一个资产生成为文件，写在它旁边，例如模型源生成的 GLB；旁边已有、但不是它生成的同名文件不写。模型源不接受参数 |
| `bb health [--type] [--level] [--ref]` | 收工前自查：完整性问题，后面附上阶段和所在文件夹默认值不同的资产（只是提示） |
| `bb resolve [问题标识…] [--type] --action <处理方式>` | 处理问题，例如 `--type stale-upstream --action acknowledge` 把「上游已更新」全部标为已复核 |
| `bb changes [--by 执行者] [--since 时间] [--folder]` | 某个执行者最后改过的资产，以及要提交的文件 |
| `bb rescan [文件夹]` | 触发扫描 |
| `bb version-store` | 版本插件的状态：在用哪个、有没有还没提交的改动、合并冲突、最近一次没能存成版本的原因、能不能同步 |
| `bb sync` | 把版本库和它的服务器同步（Lore 插件托管在服务器上时） |
| `bb rm --discarded <路径…>` 或 `bb rm --discarded --all` | 清理指定或全部废弃资产，可加 `--dry-run` 预览 |
| `bb rm <GUID 或路径…> [--force]` | 移入回收站；被引用时需要 `--force` |
| `bb untrack <GUID 或路径…>` | 移出资产库、不动文件：`.bmeta` 移入回收站，文件留着 |
| `bb create [创建方式] [--param] [--input 角色=资产\|角色=candidate://任务ID/候选ID] [--folder] [--delivery auto\|pick] [--replace 资产] [--dry-run] [--wait] [--pick 候选…] [--job]` | 用创建插件生成资产（支持多候选挑选、覆盖版本与参数预演）；不给创建方式时列出可用的 |
| `bb action [动作] --on <资产…> [--target 目标资产] [--param]` | 插件对选中资产的动作；不给动作时列出能用的 |
| `bb vocabulary` | 词汇与这个资产库的规范：阶段与校验状态各指什么、格式、关系类型、标签用量、生产方式；资产库的默认阶段、各文件夹的默认值、忽略规则 |
| `bb folder <文件夹> [--stage] [--review] [--tag] [--clear 项] [--apply-to-existing] [--only 项] [--dry-run]` | 一个文件夹给新文件的默认值：只给文件夹时读；给出默认值时设；`--apply-to-existing` 把里面已有的资产也改成默认值 |
| `bb plugin add <包名或路径>` / `list` / `update [标识]` / `remove <标识>` | 插件管理，`bb plugins` 也可列出插件，名字后标出试验功能 |
| `bb mcp [--name 名称]` | 启动 MCP 服务 |

说明：

- **资产的写法**：GUID；资产库内的相对路径（`props/chest.glb`）；或以 `./`、`../`、`/` 开头的本机文件路径（必须在资产库文件夹里）。
- 等待挑选的候选也可以作为创建输入。运行 `bb create` 时传入 `--input base=candidate://任务ID/候选ID`。运行前会先把候选定稿，已定稿且内容未变时复用资产。资产已有新版时使用那张候选的文件，来源仍指向原资产。
- **参数的写法**：可重复的参数可以写多次，也可以用逗号分隔；`--param 名=值` 里逗号后面跟着「名=」才算下一项，所以值里可以有逗号。JSON 参数可以写 `@文件` 从文件读。
- **搜索的文本语法**与网页搜索框相同：`stage:` `format:` `tag:` `folder:` `name:` `review:` `is:issue` `is:stale` `is:missing` `tris:` `dur:` `width:>=1024` `belongs:` `when:today|week|month` `by:agent`（创建者）`editor:agent:me`（最后修改者）`method:` `batch:` 加上其余文字。`<`、`>`、`*`、`?` 在命令行里要加引号：

  ```bash
  bb search stage:runtime format:model "tris:<5000" 宝箱
  bb search tag:宝箱 -tag:废弃 review:approved --json
  bb search folder:assets/ -folder:assets/explore/ -format:doc "name:btn_*"
  ```

  - **排除**：键前面加减号，表示不要符合这个条件的资产。对 `tag` `stage` `format` `folder` `name` `review` `is` `by` `editor` `method` 这些键有效，可以写多个，例如 `-folder:explore/ -folder:wip/ -format:doc`。减号写在别的键前面时，整段留在查询词里。
  - **文件名**：`name:` 后面是普通文字时，查文件名里含有它的；带 `*`（任意多个字符）或 `?`（一个字符）时是对整个文件名的通配，例如 `"name:*.png"`、`"name:hero_??.glb"`。写几个就要全部符合。
  - **`--filter` 里的写法**：文件名是 `name`（数组，写法同上）；排除是 `not`，里面 `stage` `format` `folder` `name` `review` `issue` `by` `modifiedBy` `method` 各是一个数组，符合其中任何一个值就排除。排除标签用 `tags.none`。

    ```bash
    bb search --filter '{"folder":"assets","name":["btn_*"],"not":{"folder":["assets/explore"],"format":["doc"]}}'
    ```

- **阶段与校验是两件事**：阶段（`--stage`）说的是物料的用途。`reference` 参考素材：收集来的灵感与参考，不属于项目产出；`production` 生产物料：过程中的中间产物与源文件，例如原画、四视图、原型稿、高模、工程文件；`runtime` 运行时物料：游戏里实际使用的成品，例如导出的模型、贴图、切图、Icon、音效。通过与否看校验状态（待审、通过、打回、免审），不看阶段：运行时物料可以还没通过。通过、打回只由人在校验里给出；命令能写的只有免审（`--review exempt`）与去掉免审（`--review pending`）。
- **没给阶段时**：新文件的阶段取所在文件夹的默认值，没有文件夹设过就取资产库的默认值（`production`）。`bb add` 与 `bb apply` 的回复会说按哪个默认值记成了什么；给的阶段和所在文件夹的默认值不同时也会提一句，照样写入。已登记过的资产再写一次、又没说阶段时不提：阶段没有变。

  ```text
  $ bb add out/coin.png out/gem.png --folder assets/ui --prompt "金币与宝石图标"
  已登记 01a2… assets/ui/coin.png image 阶段=runtime 校验=pending
  已登记 01a2… assets/ui/gem.png image 阶段=runtime 校验=pending
  2 项没有指定阶段，按文件夹 assets/ 的默认值记为 runtime（运行时物料）：assets/ui/coin.png、assets/ui/gem.png
  ```

- **登记**：资产库外的文件上传进 `--folder`；已经在资产库文件夹里的文件就地登记。`--source` 是照着做的资产，它变了会提醒「上游已更新」；`--reference` 是只参考过的资产，例如随时会重截的截图，它变了不提醒。带 `--prompt` 时方式默认 `ai-generate`。一次登记多个文件、又给了出处时，它们共用一个自动生成的批次号。已经登记过的文件再登记一次，只写有差别的部分。中途有一个失败就停下，列出已经登记的（它们留在资产库里）、失败的那个和没处理的。

  ```bash
  bb add out/chest_*.png --folder props/chest --stage production --tag 宝箱 \
    --source props/chest/chest_concept.png --role 原画 \
    --prompt "红色的卡通宝箱，四视图" --tool sdxl --param seed=7
  ```

- **按清单写入**：`bb apply` 读一份 JSONL 清单，每行一项，用 `id` 或 `path` 指明资产，写出它应该有的信息；也接受一个 JSON 数组；`-` 表示从标准输入读。内核拿它和现在的样子比，只写有差别的部分，所以同一份清单重跑不会多写。先加 `--dry-run` 看每个资产改之前、改之后是什么。一项失败不影响其他项，有失败时退出码为 1。

  ```jsonl
  {"path": "props/chest/chest_front.png", "stage": "production", "tags": {"add": ["宝箱"]}, "provenance": {"method": "ai-generate", "tool": "gpt-image-1", "prompt": "红色的卡通宝箱，正面", "params": {"seed": 7}}, "relations": {"add": [{"type": "reference", "to": "ui/shop_shot.png", "role": "原型截图"}]}}
  {"path": "props/chest/chest_side.png", "tags": {"add": ["宝箱"], "remove": ["草稿"]}, "description": "宝箱侧面"}
  ```

  ```bash
  bb apply chest.jsonl --dry-run
  bb apply chest.jsonl
  ```

  每项可写 `stage`、`tags`（`add`、`remove`）、`description`、`review`（`pending` 或 `exempt`）、`provenance`（`method`、`tool`、`prompt`、`params`、`batch`、`note`）、`relations`（`add`、`remove`；对方可以写路径）、`views`、`fields`、`auxiliary`。没写的保持原样；`description`、`provenance`、`views` 写 `null` 表示清除。
- **出处写错了**：重新说一遍对的就是改正，例如用 `bb apply` 给这个资产写新的 `provenance`。内核不做撤销：`--dry-run` 的结果里有每处改之前的值，想留后路就先存下它。
- **我这次改了什么**：`bb changes --by agent:modeler --since today` 列出这个执行者最后改过的资产，以及要提交到 Git 的文件（资产文件和它的 `.bmeta`）。不给 `--by` 时用 `BOWERBIRD_ACTOR`。
- **这个资产库的规范**：`bb vocabulary` 除了词表，还列出资产库的默认阶段、设了默认值或写了备注的文件夹（阶段、免审、标签，继承来的标明来自哪个文件夹）、忽略规则。登记之前先看它，不用靠别处的文档转述。
- **文件夹默认值**：`bb folder <文件夹>` 读出这个文件夹自己设的、继承之后生效的，以及里面有多少资产的阶段和默认值不同。`.` 表示资产库根。

  ```bash
  bb folder assets                                  # 读
  bb folder assets --stage runtime                  # 设：这个文件夹里的新文件记为运行时
  bb folder assets/ui --tag 界面 --review exempt    # 默认标签（整组替换）与免审
  bb folder assets/ui --clear tags,review           # 不再设这两项，改为沿用上级文件夹的
  ```

  设默认值不会回头改已有的资产。要改已有的，加 `--apply-to-existing`，先加 `--dry-run` 看会改什么：

  ```bash
  bb folder assets --apply-to-existing --only stage --dry-run
  bb folder assets --apply-to-existing --only stage
  ```

  套用时每个资产按它自己所在文件夹生效的默认值（子文件夹另设了的，按子文件夹的）：阶段改成默认值；默认标签只加不减；默认是免审时，只给从来没有人给过结论的资产记免审，通过、打回的不动（结论是对旧内容给的、现在在等复审的也不动）。`--only` 可以只套用 `stage`、`review`、`tags` 里的几项，不给时三项都套用。回复说清改了多少个；`--json` 给出每个资产改之前、改之后的值。默认值不是强制规则：资产的阶段可以和它不同，写入不会因此被拒绝。
- **收工前自查**：`bb health` 在完整性问题后面附一段提示，列出阶段和所在文件夹默认值不同的资产，按「默认值是哪个文件夹设的」汇总。它只是提示：不算问题，不标在资产上；有意的例外留着就行，或者放进一个另设默认值的子文件夹。提示末尾给的按文件夹套用的写法会把有意不同的也一起改掉，只想改其中几个时用 `bb apply` 逐个写阶段。给了 `--type`、或 `--level` 里不含 `info` 时不附。
- **移出资产库**：`bb untrack` 把资产的 `.bmeta` 移入回收站（可以恢复），文件留在原处，之后只是一个被看见的文件。不想再看见它，把它写进 `.bbignore`。被 `.bbignore` 新命中的资产会自动这样移出。
- **导出**：与服务在同一台电脑上时由服务直接复制到目录；在其他电脑上时逐个下载，包式资产（作为一个资产的文件夹）逐个下载包里的文件。`--with-deps` 把模型引用的贴图等依赖一起带出，并按模型文件里写的名字写出，离开 Bowerbird 后模型仍能找到它们。
- **插件命令**直接操作这台电脑上安装的插件，不需要服务在运行；正在运行的服务重启后生效。

### 3D 场景文件（`*.scene.json`）与命名镜头

在「新建」里选「新建场景…」。选中一个或多个模型，点「放进场景…」，选择目标场景。命令行可用 `bb action bowerbird.scene:place --on tree.glb --target forest.scene.json`。

当需要把多个模型摆在一起检查整体构图、比例、光影与阴影时，可以在资产库里放一份 `*.scene.json` 文件（格式 Schema 见 [`plugins/scene/scene.schema.json`](../plugins/scene/scene.schema.json)）。场景由内置插件 `bowerbird.scene` 提供（常开，在插件页里能看到它的版本、自带的五种组件和设置）。它会被识别为 `scene` 格式资产：有缩略图、能在查看器里打开与对比（例如直接与基准示意图并排对比）、能 `bb render`，并自动建立指向每个模型、动作文件和画面设定文件的 `source` 关系。

**现在的写法是 `"version": 3`**：场景是一棵物体树，物体有名字和变换，能嵌套；功能都是物体上挂的组件（模型、动作、镜头、灯、画面）。version 1、2 的文件照常读，不用迁移，见下面「旧版本与升级」。

最小例子（`scenes/lakeside.scene.json`）：

```json
{
  "bowerbird": "scene",
  "version": 3,
  "name": "湖边小屋试摆",
  "coordinates": "gltf",
  "objects": [
    { "name": "boy", "position": [0, 0, 0], "rotation": [0, 90, 0],
      "components": { "model": { "file": "../models/boy.glb" }, "animator": { "clip": "idle" } } },
    { "name": "boat", "position": [1.2, 0, 3],
      "components": { "model": { "file": "../models/boat.glb" } } },
    { "name": "镜头", "children": [
      { "name": "lakeside", "position": [6, 5, 8],
        "components": { "camera": { "projection": "persp", "fov": 35, "target": [0.6, 0.8, 1.5] } } },
      { "name": "topdown", "position": [0, 12, 8],
        "components": { "camera": { "projection": "ortho", "height": 6.5, "target": [0, 0, 0] } } }
    ] }
  ]
}
```

顶层只有 `bowerbird`、`version`、`name`、`coordinates`、`defaults`、`objects`、`timeline`。

- **坐标系**：`coordinates` 沿用 LookDev 的五种坐标系（默认 `gltf`，另支持 `blender`、`unity`、`babylon`、`unreal`）；`rotation` 为欧拉 XYZ 角度（度），`scale` 可写单个数或 `[sx, sy, sz]`（都不能是 0）。
- **物体**：`name`（必填，不能含 `/`，同一层里不能重名）、`position`、`rotation`、`scale`（相对父物体）、`visible`（`false` 时它和它下面的都不画）、`tags`（只在这个场景里给它加的标签，用来匹配 LookDev 的着色规则，不写进模型的 `.bmeta`，子物体继承）、`components`（组件，键是组件类型，同一个物体上同一种组件只能挂一个）、`children`。没有组件的物体就是分组。
- **路径**：从根起按名字用 `/` 连起来，例如 `镜头/lakeside`。轨道、分镜、`defaults.camera`、`bb render` 的 `camera` 参数都写路径；整个场景里只有一个物体叫这个名字时可以只写名字（`lakeside`），有两个以上时报错并列出它们的路径。
- **组件**：

  | 组件 | 字段 | 说明 |
  |------|------|------|
  | `model` | `file`（必填） | 资产库里的模型，相对场景文件解析（`/` 开头从资产库根目录算），不支持场景嵌套场景 |
  | `animator` | `clip`、`clipFile`、`speed`、`sample`、`inPlace` | 物体上要同时有 `model`；`clip` 是不受时间轴控制时循环播的片段，`clipFile` 是它所在的动作文件；有动作轨道时听轨道的（这时不能再写 `clip`） |
  | `camera` | `projection`、`fov`（透视，1–179°）或 `height`（正交）、`near`、`far`、`target` | 位置是物体的位置；写了 `target`（场景坐标）就看向它，不写就按物体的朝向看（物体的 -Z）。输出画幅和保存时不同，保持竖向视野角（透视）或竖向高度（正交）不变，水平方向自动扩展或裁切 |
  | `light` | 同 LookDev 的光，不写 `id` 和 `position` | 灯的 `id` 就是物体名（场景里所有灯的名字唯一），点光、聚光的位置是物体的位置 |
  | `volume` | `lookdev`、`set` | 画面设定，见下 |

- **画面 `volume`**：挂在不是镜头的物体上是全局画面（整个场景只能有一个）：`lookdev` 写底子——`builtin:studio` 这样的内置名、资产库里的 `*.lookdev.json`（相对场景文件，或以 `/`、`lib:` 从资产库根算）或 `插件标识:名字`；`set` 按路径改底子里的一个值（路径用 `.` 分隔，光按 `id`：`lights.sun.direction`，`post.steps`、`shading.rules` 按序号，值只能是数、布尔、全是数的数组或 `#RRGGBB`，类型和形状要和底子里的一样）。底子里的灯是全局画面物体的子物体：写一个同名的子物体（带 `light` 组件）就是改这盏灯，只写改了的字段，`visible: false` 关掉它；别处的灯是新加的，要写全字段。没有全局画面的场景用默认预览设定。挂在镜头上的 `volume` 只在从这个镜头出画面时生效：不写 `lookdev` 以全局画面为底，写了就整份换掉。同一个值几处都改时：时间轴的关键帧 → 镜头上的画面 → 全局画面的 `set` 和灯物体 → 底子。
- **`defaults`**：打开时、不给参数出图时用什么：`camera`（镜头物体的路径，不写是自由镜头）、`time`（秒，默认 0）、`range`（`[从, 到]` 秒，查看器循环播放的范围，要有时间轴）、`size`（`[宽, 高]` 像素，1 到 8192 的整数）。
- **`timeline`**：`duration`（秒，必填）、`fps`（默认 30，最大 240）、`tracks`、`shots`。
  - **关键帧轨道**：`object`（路径）、`component`（不写就是变换）、`property`，加 `interp` 和 `keys`。变换能打 `position`、`rotation`、`scale`、`visible`；镜头能打 `target`、`fov`、`height`；灯能打 `color`、`strength`、`direction` 等那种灯自己有的数和颜色；画面的 `property` 写路径（同 `set` 的键）；模型没有。`keys` 是 `{ "t": 秒, "value": 值 }`，按 `t` 从小到大、不重复，都在 0 到 `duration` 之间。插值 `step`、`linear`（默认）、`smooth`（逐分量单调三次，不冲过关键帧）：轨道上的 `interp` 是默认，关键帧上的 `interp` 管它到下一帧这一段；`visible` 只能 `step`。画面和灯的轨道上，关键帧的 `value` 可以写 `null`：从这一帧起时间轴不再改这个值，用画面自己的值（底子、`set`、灯物体）；`null` 只能用在 `step` 上（它和它前一帧到它的这一段都要是 `step`），别的组件和变换不能写 `null`。一条轨道在第一帧之前用第一帧的值，所以要「开头不改」就在 0 秒写一个 `null`。同一个物体的同一个组件的同一个属性只能有一条轨道。
  - **动作轨道**：`{ "object": "boy", "component": "animator", "clips": [ … ] }`，每段写 `clip`（可选 `clipFile`）、`from`、`to`，可选 `offset`（默认 0）、`speed`（默认 1）、`loop`（默认 `true`）、`sample`（每秒换几次姿势）、`inPlace`（原地做，默认 `false`）。片段里的时间 = `offset` + (时刻 − `from`) × `speed`。各段按 `from` 排好、不重叠。
  - **分镜** `shots`：`name`、`camera`（镜头物体的路径）、`from`、`to`；按时间排好、不重叠；不在任何一段里的时刻用 `defaults.camera`。分镜不带 `set`；画面要跟着改时，按想要的意思二选一：
    - **一段时间里换**（version 2 分镜 `set` 的意思）：在全局画面上打 `step` 关键帧，这段开始时写这个值，结束时写 `null`（交回画面自己的值）。它跟着时间走：这段时间里不管从哪个镜头出画面都生效，`bb render` 给了 `camera` 或 `view` 出这段时间的帧也生效；这段时间以外不生效。
    - **从某个镜头看时就换**：写成这个镜头物体的 `volume`。它跟着镜头走：凡是从这个镜头出画面都生效，包括分镜以外 `defaults.camera` 是它的时刻、查看器里切到它看、`bb render --param camera=它` 出的每一帧；从别的镜头看、用 `view` 自动取景出图时不生效。
- **别的插件的组件**写成 `"插件标识:类型": { … }`，字段按那个插件在清单里声明的 schema 检查。那个插件没启用时文件照常打开，只提醒「组件 … 来自没启用的插件 …」，保存时原样保留。
- **上游提醒**：场景自动建立指向各模型、动作文件、画面设定文件（含镜头上的画面）的 `source` 关系。其中任何一个更新后，`bb health --type stale-upstream` 会提示场景「上游已更新」，确认后可用 `bb resolve --type stale-upstream --action acknowledge` 消警。
- **查看器交互**：打开场景后在画面里点物体（镜头和灯点它们的图标）、在层级里点、在时间轴的轨道头点，三处同时选中同一个物体；用 3D 变换手柄（移动 / 旋转 / 缩放）或检查器里的数值框微调后「保存场景」写回文件。
- **报错**说出文件、物体路径、组件和字段，例如「share.scene.json 的 镜头/follow 上的 volume.set["resolution.height"]：底子 sample-hd2.lookdev.json 里没有这个值」「轨道 boy · animator：物体 boy 上没有 model 组件」「名字 tree 对应 2 个物体：环境/tree、码头/tree，写路径」。

**旧版本与升级**

version 1、2 的文件照常读：读进来时在内存里按下面的对应变成物体树，查看器、出图、缩略图、校验都只认一种结构，画面和 `bb render` 的输出不变。

| version 2 | version 3 |
|-----------|-----------|
| `lookdev`（字符串或 `{base, set, lights}`） | 物体「画面」，挂 `volume { lookdev: base, set }`；`lights` 每一项成为「画面」下的子物体 |
| `items[]` | 一个物体：变换、`visible`、`tags` 在物体上，`file` 是 `model` 组件；写了 `clip` 或有动作轨道的再挂 `animator` |
| `cameras.<名字>` | 分组「镜头」下的物体：`position` 是物体位置，其余是 `camera` 组件 |
| 轨道的 `item` / `camera` / `lookdev` | `object` + `component` + `property` |
| 分镜的 `set` | 全局画面（`lights.<id>.<字段>` 是那盏灯的物体）上的 `step` 关键帧：分镜开始时写这个值，结束时写 `null`（交回画面自己的值）；前后相接的分镜合成一条，没有后一段接着时才写 `null`。和 version 2 一样，分镜播放时不管从哪个镜头出图都生效，分镜外不生效；同一个值有 `lookdev` 轨道时轨道说了算（version 2 里也是），这个分镜的 `set` 不带过去，升级的预览会说 |
| `defaults.camera: "wide"` | `"镜头/wide"` |

- **升级动作** `bowerbird.scene:upgrade`：把 version 1、2 的场景文件改写成 version 3，只改文件内容，GUID 和 `.bmeta` 不变。网页里选中场景（可以多选）在「⋯」里点；命令行 `bb action bowerbird.scene:upgrade --on <路径…>`（确认写入加 `--param confirm=true`）；MCP 工具 `bb_action` 用同一个动作。预览的内容在这次运行的任务说明里（`bb create --job <任务号>` 查看，网页里在任务列表里）。参数 `confirm`：不给（或 `false`）只列出每个文件会怎么变和升级后的大小，不写任何文件（要看升级后的完整内容再加 `showJson: true`）；`confirm: true` 才写回：由内核按「替换内容」写，留一条版本记录（记在发起的人或 Agent 名下），每个文件写没写成追加在任务说明的最后。已经是 version 3 的文件跳过并说明。
- 在网页里保存旧版本的场景：改的东西旧版本写得下（拖动物体、镜头、存为场景默认）就照原版本写；写不下（加了子物体、挂了新组件）才升到 version 3，并提示一次。
- 生成场景的脚本继续写 version 2 不受影响，什么时候改写 version 3 由项目自己定。旧版本的格式 Schema 在 [`plugins/scene/scene.v2.schema.json`](../plugins/scene/scene.v2.schema.json)。

完整例子（男孩沿路走到码头，镜头跟着他，三段分镜；跟拍那一段换小一档的内部分辨率，所以写在 `follow` 镜头的 `volume` 上）：

```json
{
  "bowerbird": "scene",
  "version": 3,
  "name": "分享视频 · 码头一角",
  "coordinates": "gltf",
  "defaults": { "camera": "镜头/dock", "time": 0, "size": [1920, 1080] },
  "objects": [
    { "name": "画面",
      "components": { "volume": { "lookdev": "share-3x.lookdev.json", "set": { "shading.default.params.pxSteps": 4 } } },
      "children": [
        { "name": "sun", "components": { "light": { "shadow": { "size": 8192 } } } },
        { "name": "lantern", "position": [0.4, 0.9, 0.6],
          "components": { "light": { "type": "point", "color": "#FFC680", "power": 40, "radius": 0.05, "shadow": false } } }
      ] },
    { "name": "shore", "components": { "model": { "file": "models/shore-hd2.glb" } } },
    { "name": "dock", "position": [-0.33, 0, 0.6], "rotation": [0, -28.5, 0],
      "components": { "model": { "file": "models/dock.glb" } } },
    { "name": "boy", "scale": 0.9509, "tags": ["角色"],
      "components": { "model": { "file": "../models/boy.glb" }, "animator": {} } },
    { "name": "镜头", "children": [
      { "name": "wide", "position": [-2.75, 6, 7.49],
        "components": { "camera": { "projection": "ortho", "height": 3.64, "target": [-2.75, 0, -2.9] } } },
      { "name": "follow", "position": [-2.6, 6.45, 8.1],
        "components": {
          "camera": { "projection": "ortho", "height": 2.73, "target": [-2.6, 0.45, -2.29] },
          "volume": { "set": { "resolution.height": 274 } } } },
      { "name": "dock", "position": [0.25, 6, 10.69],
        "components": { "camera": { "projection": "ortho", "height": 3.64, "target": [0.25, 0, 0.3] } } }
    ] }
  ],
  "timeline": {
    "duration": 18.53,
    "fps": 60,
    "tracks": [
      { "object": "boy", "property": "position", "interp": "smooth", "keys": [
        { "t": 0, "value": [-3.05, 0.035, -3.45] },
        { "t": 2.8, "value": [-2.55, 0.035, -2.75] },
        { "t": 17.6, "value": [0.02, 0.27, 0.79] }
      ] },
      { "object": "boy", "property": "rotation", "keys": [
        { "t": 0, "value": [0, 35, 0] },
        { "t": 17.6, "value": [0, 62, 0] }
      ] },
      { "object": "boy", "component": "animator", "clips": [
        { "clip": "walk", "from": 0, "to": 17.6, "loop": true, "inPlace": true, "sample": 12 }
      ] },
      { "object": "镜头/follow", "property": "position", "interp": "step", "keys": [
        { "t": 4.5, "value": [-2.6, 6.45, 8.1] },
        { "t": 4.5167, "value": [-2.59, 6.45, 8.11] }
      ] },
      { "object": "画面/sun", "component": "light", "property": "direction", "keys": [
        { "t": 0, "value": [0.55, -1, 0.2] },
        { "t": 18.53, "value": [0.45, -1, 0.3] }
      ] }
    ],
    "shots": [
      { "name": "开场", "camera": "镜头/wide", "from": 0, "to": 4.5 },
      { "name": "跟拍", "camera": "镜头/follow", "from": 4.5, "to": 12 },
      { "name": "码头", "camera": "镜头/dock", "from": 12, "to": 18.53 }
    ]
  }
}
```

**命名镜头**

- **存放位置**：场景的镜头是带 `camera` 组件的物体（位置是物体的位置，使用场景的 `coordinates`），习惯放在「镜头」分组下；单个模型/动画的镜头存在其 `.bmeta` 的 `fields["bowerbird-model"].cameras` 下（固定用 `gltf` 坐标，字段 `position`、`target`、`projection`、`fov` 或 `height`、`near`、`far`）。
- **画幅自适应**：输出宽高比与保存镜头时不同时，**保持竖向视野角（透视）或竖向高度（正交）不变**，水平方向按输出画幅自动扩展或裁切。
- **查看器操作**：工具栏「镜头」菜单或侧栏「相机与展示」分区可直接切换、保存当前视角、覆盖更新或删除镜头。

### 出图：`bb render`

给一个资产出一张 PNG 或连续多帧 PNG，用的是查看器的同一套代码，所以和网页上看到的一样。适合 Agent 自己检查：例如把模型或场景按项目的 LookDev 与命名镜头渲出来，和基准图、原画或四视图对照；也可以把一份场景整段渲成序列帧，拼成视频。

```bash
bb render props/chest/chest.glb --size 1024x1024 --param view=front --param lookdev=looks/day.lookdev.json
# 写到 ./chest-front.png，并打印这个路径
bb render scenes/share.scene.json
# 按场景文件说的出一张：它的画面设定、defaults.time 那一刻所在分镜的镜头（不在分镜里用 defaults.camera）、defaults.size
bb render scenes/share.scene.json --param range=all --out out/share.png
# 整条时间轴，按时间轴的 fps：out/share-000.png …，另写 out/share.frames.json
bb render scenes/share.scene.json --params '{"shot":["码头","开场"]}' --out out/
# 先码头、后开场，两段分镜接起来，写进 out/ 文件夹
bb render scenes/lakeside.scene.json --size 1920x1080 --param camera=lakeside --param frames=24 --param fps=12 --out lakeside.png
# 从 time（场景默认 defaults.time）起 24 帧，t = time + i / 12：lakeside-000.png … lakeside-023.png
```

**场景不给参数就按文件**：画面设定、镜头、时刻、尺寸都取场景自己写的（全局画面、`defaults`；有分镜时每一帧用它那一刻所在分镜的镜头），物体按时间轴摆好、动作摆到那一刻。参数只用来临时改，不改文件。

- `--size`：`宽x高`，或一个数表示正方形。不给时：场景写了 `defaults.size` 就用它，否则 1024×1024。像素比固定为 1。
- `--out`：单张写到这个文件；不给时写到当前目录的 `<资产名>-<camera|view|render>.png`。给的是已有的文件夹（或以 `/` 结尾）时，在里面用默认名字。
- `--param 名=值`（可重复）与 `--params JSON`：原样交给格式插件。3D 模型 / 场景插件认：
  - `lookdev`：内置名、资产库 `*.lookdev.json` 路径或 `插件标识:名字`，整份换成这一份。场景自己对画面设定的改动（全局画面和镜头上的 `volume`、灯物体、画面的关键帧）这时都不套用，摘要里会说。不给时按「默认预览设定」：场景自己的全局画面，资产所在文件夹的预览设定（`lookdevByFolder`），全库默认，内置「工作室」；每次出图都重新读设置。
  - `camera`：已保存的命名镜头（场景写镜头物体的路径，例如 `镜头/lakeside`，整个场景里只有一个物体叫这个名字时可以只写名字，version 1、2 的场景里的镜头都在「镜头」分组下；单模型取 `.bmeta` 的 `fields["bowerbird-model"].cameras` 里的名字）。不做自动框满；场景的所有帧都用它，不跟着分镜切，它自己的关键帧照样随时间变。不存在时报错并列出已有镜头名；**不能与 `view` 或 `projection` 同时使用**（同时给会报错）。
  - `view`（`front`、`three-quarter`、`side`、`back`、`top`）与 `projection`（`ortho`、`persp`）：自动框满取景，整段同一个镜头。场景按 `defaults.time` 那一刻的样子框。
  - `clip`：动作片段名、显示名或序号（单模型/动画；场景的动作写在场景文件里，不支持 `--param clip`）。
  - `time`：时间（秒，≥ 0），同时驱动动作片段、场景的时间轴和 LookDev 着色/后期/背景的 `time` 输入。单张就是这一刻（场景默认 `defaults.time`，单模型默认 0）；`frames` 从这里起。和 `range`、`shot` 同给时不起作用。
  - 出序列（下面三个给一个）：
    - `frames`：从 `time` 起连续多少帧（整数 `1..10000`），`t = time + i / fps`。
    - `range`（场景，要有时间轴）：`all`（整条时间轴）、`default`（`defaults.range`，没写时同 `all`）或 `<从>..<到>`（秒，例如 `2..4.5`）。
    - `shot`（场景，要有时间轴）：分镜名，一个或几个（几个用 `--params '{"shot":["开场","跟拍"]}'`），按给的顺序接起来。
    - `frames` 不能和 `range`、`shot` 同时给；`range` 和 `shot` 也只给一个。
    - 每一段 `[从, 到)` 出 `max(1, ceil((到 − 从) × fps))` 帧，时刻是 `从 + i / fps`，镜头、成员、动作、画面设定的关键帧逐帧变化。
  - `fps`：出序列时每秒几帧（> 0）。默认场景时间轴的 `fps`，没有时间轴时 12；只出一张时不能给。
  - `channel`：材质/检查通道；`background`（`lookdev`、`transparent`）。
- **序列帧的文件**：`<名字>-<序号>.png`，整段连续编号，序号位数取 3 位和总帧数位数中大的那个；每画好一帧就交回、写盘，不在内存里攒。同时写一份 `<名字>.frames.json`：`{ asset, width, height, fps, frames: [{ file, index, time, shot, camera }], summary }`，逐帧记文件名、时刻（场景时间轴上的秒）、所在分镜和用的镜头（没有的项不写），拼视频、配音乐时对时间用。一次最多 10000 帧。
- **摘要**：成功时先打印一两行：用了哪份画面设定、场景改了几处，尺寸，几段分镜几帧（单张时是第几秒）；有提醒时打印「提醒：…」，例如「成员 walker 有动作 lean、wave，但场景没让它动」；最后是写到了哪里。`--json` 和 frames.json 里的 `summary` 是完整的：画面设定的来源与场景的每处改动、每段分镜的镜头和帧数、每个成员的文件与内容指纹（`hash`）、用到的动作片段及其文件、套上的着色规则，以及提醒。
- **一个字节不差**：同一条命令跑两次，每一帧都一样；整段里的某一帧和单独出那一刻（同样的镜头和参数）也一样。阴影铺的范围按整条时间轴算一次，整段不变。
- 只读：不登记、不改缩略图。要把图存成资产，再用 `bb add` 登记并写上出处。
- **要有浏览器**：Bowerbird 不带浏览器，用这台电脑上已有的。找的顺序是 `BOWERBIRD_BROWSER` 给的路径，装着的 Chrome、Edge、Chromium，再是 Playwright 下载过的 Chromium。都没有时报 `unavailable: 这台电脑上没找到浏览器，装 Chrome，或用 BOWERBIRD_BROWSER 指定`。
- **要有构建好的网页外壳**：出图页是外壳的一页，服务（`bb serve`，或命令自己起的服务）托管着外壳才能出图；从源码运行时先 `pnpm build`。
- **等多久**：整段在同一个页面里画完。加载（资产、成员、LookDev）最多等 120 秒，之后每两帧之间最多等 120 秒；写盘的时间不算。可以用 `BOWERBIRD_RENDER_TIMEOUT`（秒）改。
- 格式插件不支持出图时报 `unsupported`；参数不对、读不出、成员缺失、镜头或分镜不存在或编译不过时报 `render_failed`，后面是插件说的哪个参数、哪个文件、哪个字段/成员或哪一行，退出码 1。序列中途出错时，已经写好的帧留着，不写 frames.json。
- 没开服务时命令自己打开资产库，但不识别新文件的格式：刚放进来、还没被服务处理过的文件先开一次服务。
- MCP 的 `bb_render` 参数是 `ref`、`size`、`out`、`params`。不给 `out` 时直接把图交回（连续帧时为多张图片内容），最多 24 张，更长的序列要给 `out`（输出目录或文件），交回文件路径和摘要。

## MCP（给 Agent 用）

`bb mcp` 以标准输入输出提供 MCP 服务。每次调用都像一条命令那样找服务：有打开了这个资产库的服务就用它，没有就自己打开资产库。所以不需要先开 `bb serve`。

- `--name <名称>` 或环境变量 `BOWERBIRD_AGENT`：Agent 的名字，写操作记为 `agent:<名称>`。
- `--library <名称>`：MCP 客户端启动它时，工作目录不一定在资产库文件夹里，建议写上。
- `--server` 或 `BOWERBIRD_URL`：只在要用另一台电脑上的服务时写。

十九个工具，与同名命令出自同一份定义：`bb_search`（搜索）、`bb_get`（详情，可带概览图）、`bb_trace`（追溯）、`bb_add`（登记，含来源、参考、出处与四视图格子）、`bb_apply`（按想要的结果写入一批资产，`dryRun` 先看）、`bb_tag`（增删标签）、`bb_retarget`（批量更换关系的对方，先预览后执行）、`bb_export`（取文件路径或下载地址，可连同依赖导出到目录）、`bb_render`（用这台电脑上的浏览器出一张图，见「出图」）、`bb_build`（用这台电脑上的浏览器把一个资产生成为文件、写在它旁边，例如模型源的 GLB）、`bb_health`（完整性问题，附阶段和文件夹默认值不同的提示）、`bb_changes`（我改了什么）、`bb_rescan`（扫描）、`bb_create`（创建方式与发起创建）、`bb_action`（插件动作）、`bb_vocabulary`（词表与这个资产库的规范）、`bb_folder`（文件夹默认值：读、设、`applyToExisting` 套用到已有资产，`dryRun` 先看）、`bb_version-store`（版本插件的状态与最近一次没能存成版本的原因）、`bb_sync`（同步版本库）。**没有删除、移出资产库和处理问题的工具**，这些请在网页或命令行里做。

每条搜索结果都带物料阶段、校验状态与问题标记。`stage`、`review` 参数的说明里写着各个取值指什么；登记时没给阶段，回复会说按哪个默认值记成了什么。资产库设置「Agent 搜索范围」改为「只返回已通过和免审的」后，Agent 没有指定校验条件的搜索只返回这两类。

Claude Code（项目里的 `.mcp.json`）或 Claude Desktop（`claude_desktop_config.json`）的配置示例。全局安装过 `bowerbird` 时：

```json
{
  "mcpServers": {
    "bowerbird": {
      "command": "bb",
      "args": ["mcp", "--name", "modeler", "--library", "星落"]
    }
  }
}
```

没有安装、让 npx 临时取用时（第一次启动要先下载依赖，可能超过客户端的启动等待时间，先在终端里运行一次 `npx -y bowerbird --version` 预热）：

```json
{
  "mcpServers": {
    "bowerbird": {
      "command": "npx",
      "args": ["-y", "bowerbird", "mcp", "--name", "modeler", "--library", "星落"]
    }
  }
}
```

发布前用本地打包装在 `~/bowerbird-local` 时，`command` 写那里的绝对路径（例如 `/Users/you/bowerbird-local/node_modules/.bin/bb`），`args` 为 `["mcp", "--name", "modeler", "--library", "星落"]`。

要用另一台电脑上的服务时，在配置里加 `"env": { "BOWERBIRD_URL": "http://192.168.1.10:7420" }`。

## HTTP 接口

网页、命令行、MCP 用的是同一套接口，基础路径 `/api/v1`，自己写脚本也可以直接调：

```bash
curl -s http://127.0.0.1:7420/api/v1/libraries
curl -s -X POST http://127.0.0.1:7420/api/v1/libraries/<库标识>/search \
  -H 'content-type: application/json' -H 'X-Bowerbird-Actor: agent:script' \
  -d '{"filter":{"stage":["runtime"]},"limit":20}'
```

- 执行者放在请求头 `X-Bowerbird-Actor`；名字含中文等非 ASCII 字符时按 URL 编码（`user:%E6%9E%97`）。
- 错误统一为 `{ "error": { "code", "message", "details" } }`，`code` 见设计文档的错误模型。
- 健康检查：`GET /api/v1/health`。
- 变化以服务器推送事件提供：`GET /api/v1/libraries/{库标识}/events`。

## Docker 部署

适合放在 NAS 或服务器上给小团队共用。镜像里不带浏览器，服务器不渲染缩略图：模型、视频的缩略图由打开页面的浏览器渲染后交回保存。

```bash
docker build -t bowerbird .
docker run -d --name bowerbird \
  -p 7420:7420 \
  -v /volume1/art/xingluo:/library \
  -v bowerbird-data:/data \
  bowerbird
```

- `/library`：资产库文件夹，启动时作为这次打开的库。
- `/data`：本机数据目录（`BOWERBIRD_HOME`），保存配置、索引、日志与安装的插件；挂成卷，重建容器后不用重新索引。
- 容器里监听 `0.0.0.0`，启动日志会打印局域网警告。上面「局域网与安全」一节全部适用：**只在可信的局域网里用，不要把端口直接暴露到公网**，需要外网访问时放在带鉴权的反向代理后面，并把对外地址加进 `/data/config.json` 的 `allowedOrigins`。
- 用 IP 地址访问（`http://192.168.1.10:7420`）可以直接用；用主机名访问（`http://nas.local:7420`）时，容器认不出这个名字，要把它加进 `/data/config.json` 的 `allowedOrigins`（`"allowedOrigins": ["http://nas.local:7420"]`）后重启容器。
- 多个资产库：多挂几个卷（例如 `-v /volume1/art/b:/libraries/b`），再在网页的资产库菜单里添加 `/libraries/b`。
- 从容器外访问时，「用默认程序打开」「在文件夹中显示」不可用，界面会换成「下载源文件」。

`docker compose` 示例：

```yaml
services:
  bowerbird:
    build: .
    ports: ["7420:7420"]
    volumes:
      - /volume1/art/xingluo:/library
      - bowerbird-data:/data
    restart: unless-stopped
volumes:
  bowerbird-data:
```

## 语言

**已知限制**。命令行与 MCP 显示的资产角标由插件在服务端生成。「2,480 面」「0.8 秒」等文字可能仍是中文。

打开「设置 → 本机 → 界面语言」，选简体中文、English、日本語或 한국어。默认跟随浏览器。

处理失败的原因、完整性问题里的错误详情、资产摘要、命令行输出和 MCP 工具说明有中文和英文两种。日文、韩文界面用英文显示这些消息。新记录把原文和译文存在一起，切换语言后再看同一条记录，不用重跑任务。只有原文的旧记录、文件名和第三方报错照原样显示。

命令行先看 `--lang`，再看非空的 `BOWERBIRD_LANG`，最后看系统语言。明确指定不支持的语言会报参数错误。系统语言依次取 `LC_ALL`、`LC_MESSAGES`、`LANG` 中第一个非空值，都没设就用运行环境的默认语言。中文系统用中文，其余用英文。

```bash
bb --lang en search hero
BOWERBIRD_LANG=zh-CN bb search hero
LC_ALL=en_US.UTF-8 bb search hero
```

MCP 启动时按同样的顺序选一次语言。在客户端的启动参数里加上 `--lang en`，例如 `bb mcp --name artist --lang en`。改完重启 MCP 进程。

直接调 HTTP 接口时带上 `Accept-Language: en` 或 `Accept-Language: zh-CN`。列出多种语言时可以用权重，例如 `Accept-Language: en;q=0.8, zh-CN;q=1` 优先中文。不传这个头或只传 `*` 时用中文。列出的语言都不支持时用英文。查看响应头 `Content-Language` 可以确认返回的语言。读取任务等记录时，优先从 `errorI18n` 或 `messageI18n` 取译文，原来的 `error`、`message` 字段保留原文。
