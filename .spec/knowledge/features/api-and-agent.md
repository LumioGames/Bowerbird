---
name: api-and-agent
description: 接口与 Agent——HTTP API 端点、错误模型、事件流、执行者留痕、按想要的结果写入、命令行与 MCP 的能力表、命令免服务、Agent 摘要、标签治理、把资产库的规范告诉 Agent、监听地址与安全；对接 Agent 或改接口时查
metadata:
  type: doc
  status: 已交付
---

# 接口与 Agent

Bowerbird 对外只有一套 HTTP API。网页外壳、命令行、MCP 服务都是它的客户端，没有任何一方享有私有接口。命令行的命令与 MCP 的工具出自同一份能力定义，即 `packages/mcp` 的 `capabilities.ts`（ADR-071）。请求与响应的结构定义在 `packages/schema` 的 `api.ts`，端点清单是其中的 `ENDPOINTS`。

## 背景 / 目标

- Agent 要能完成搜索、追溯、登记、修改、取用的完整闭环。
- Agent 的上下文有限，返回内容要精简，并且让它一眼看清资产的阶段与状态。
- AI 生产流程里，Agent 生成一个资产后要能一次性登记它的来源和提示词；批量登记、试运行、重跑都要安全。
- 资产库对资产的要求要放在资产库里，由工具说给 Agent 听，Agent 收工前能自己查（ADR-090）。
- 不开服务也能读写资产库。
- 创建插件提供的创建方式，人和 Agent 都要能发起。
- 内核不做登录，所以默认必须是安全的。

## 设计

### 调用方语言（ADR-136）

HTTP 按 `Accept-Language` 的语言和权重协商，用 `Content-Language` 返回结果。未指定或只有通配符时用中文，明确列出的语言都不支持时用英文。网页请求携带界面语言。任务和完整性消息可从 `errorI18n`、`messageI18n` 取译文，旧记录保留原文。

命令行依次取 `--lang`、非空的 `BOWERBIRD_LANG`、系统语言（依次检查 `LC_ALL`、`LC_MESSAGES`、`LANG`，再取运行环境默认值）。显式指定不支持的语言会报错。MCP 启动时按同一顺序确定语言，重启后才会改变。命令行、MCP 与内核消息提供中英文，日语和韩语回退到英文。

### 通用约定

- 基础路径 `/api/v1`。
  - 请求与响应一般是 JSON。
  - 上传用 multipart：登记资产是 `file` 加 `meta`（JSON），手动缩略图是 `image`，渲染结果是各变体。
  - 另有文件下载、事件流与导出压缩包。
  - 服务默认监听 `127.0.0.1` 的 `7420` 端口。
- 一个 Bowerbird 可以登记多个资产库。
  - 与资产库内容有关的接口，路径以 `/libraries/{library}` 为前缀，`{library}` 是库的标识。例如搜索的完整路径是 `/api/v1/libraries/{library}/search`。
  - 插件管理、本机配置、资产库列表这类全局接口不带前缀。
  - 全局接口需要知道「在哪个库上」时（例如启用插件），依次看请求头 `X-Bowerbird-Library`、查询参数 `?library=`、默认库。
- 资产一律用 GUID 标识。
- 执行者通过请求头 `X-Bowerbird-Actor` 提供：
  - 格式为 `user:<名称>` 或 `agent:<名称>`，名字有非 ASCII 字符时做百分号编码；
  - 名字 1 到 127 个字符，不含控制字符，不合规返回 `validation_failed`；
  - 没有提供时为 `user:unnamed`，界面显示为「未署名」；
  - 网页外壳用设置里填的名字；装了访问控制插件时，以插件识别出的名字为准（ADR-049）。
- 只有搜索用游标分页，其余列表一次返回全部。
- 时间为 UTC 的 ISO 8601 字符串。
- 内核不记改动历史，也不做撤销（ADR-024、ADR-072）。写操作只在本机的运行日志里留一行，用于排查问题。「谁最后改了哪些资产」用搜索按最后修改者查，见下文的 `changes`。

**状态码**

| 状态 | 用于 |
|------|------|
| 200 | 一般的成功；登记时跳过了同名文件也是 200 |
| 201 | 新建：添加资产库、安装插件、登记资产、复制、新建文件夹、把文件夹作为一个资产 |
| 202 | 先答复、后台继续：开始扫描、执行创建方式、执行动作 |
| 204 | 没有响应体：打开、在文件夹中显示、停止扫描、删除插件、彻底删除回收项、清空回收站、取消任务、重试任务、交回渲染结果 |
| 206 | 范围请求 |

**范围请求**：资产文件、缩略图、按位置名取文件、包内文件、插件网页模块支持。
- 只支持单个范围：`bytes=a-b`、`bytes=a-`、`bytes=-n`。多个范围或写法不合法时，忽略范围返回整个文件。
- 超出文件时返回 416 `range_not_satisfiable`，带 `Content-Range: bytes */<大小>`。
- 不处理 `If-Range`。
- 版本文件与导出压缩包不支持范围。

**错误模型**

```jsonc
{
  "error": {
    "code": "referenced",
    "message": "该资产被 3 个资产引用",
    "details": { "referrers": ["<GUID>", "<GUID>", "<GUID>"] }
  }
}
```

| 错误码 | HTTP 状态 | 含义 |
|--------|-----------|------|
| `not_found` | 404 | 资产、资产库或资源不存在；资产库文件夹现在访问不到 |
| `not_local` | 403 | 这个操作在服务所在的机器上执行，只接受那台机器发来的请求：打开源文件、在文件夹中显示（资产与资产库）、导出到目录 |
| `validation_failed` | 400 | 请求内容不合法；结构校验失败时 `details.issues` 列出各处问题 |
| `conflict` | 409 | 目标路径已存在、元数据文件已被别处改过、资产库正被另一个进程写等冲突 |
| `referenced` | 409 | 删除被拒绝，因为资产被引用 |
| `cycle` | 409 | 来源关系会成环 |
| `unsupported` | 501 | 需要的插件未安装，例如读取旧版本内容 |
| `read_only` | 403 | 资产库由更新版本的 Bowerbird 写过，只能只读打开 |
| `forbidden` | 403 | 主机头或来源头不被允许，或访问控制插件拒绝；状态可以由插件改为别的值（例如 401） |
| `range_not_satisfiable` | 416 | 范围请求超出文件 |
| `unavailable` | 503 | 这台电脑上缺了要用的东西：`bb render`、`bb build` 找不到浏览器，或服务没有托管构建好的外壳（ADR-077） |
| `render_failed` | 422 | `bb render` 时格式插件的出图函数抛错、没给出图片、交回的帧与出图计划不符，或出图页超时；插件抛错时说明是插件自己的那一句（哪个文件、哪个字段或哪一行） |
| `build_failed` | 422 | `bb build` 时格式插件的 `build` 抛错、没交回文件、交回的文件名不是单纯的文件名，或生成页超时；插件抛错时说明是插件自己的那一句（ADR-123） |
| `internal` | 500 | 未预期的错误 |

### 端点

前两张表写的是完整路径：资产库本身、本机配置与插件管理。其余各表都是资产库内的接口，路径一律省略了前缀 `/libraries/{library}`。

**资产库与本机配置**

| 方法与路径 | 作用 |
|------------|------|
| `GET /health` | 健康检查：服务状态、版本、每个资产库的状态/索引/扫描进度，以及检测到程序更新或重新构建时的 `updateAvailable` / `latestVersion`（ADR-102）；不过访问控制 |
| `GET /libraries` | 已登记的资产库列表与默认库 |
| `POST /libraries` | 添加资产库：文件夹与名称；`create: true` 表示新建，文件夹已存在且里面有内容时返回 409 `conflict`（`details.reason: not_empty`） |
| `GET /fs/folders?path=` | 列出服务所在电脑上某个文件夹里的文件夹（选文件夹对话框）：只列文件夹，不读文件；以点开头的不列；标出已是资产库的；最多 2,000 个。只接受本机请求（ADR-049、ADR-063） |
| `GET /libraries/{library}` | 一个库的信息、统计、需要的插件、版本插件、文件监听状态、监听地址，以及当前请求是否来自服务所在的机器 |
| `PATCH /libraries/{library}` | 修改库设置，例如回收站保留天数 `trashDays` |
| `POST /libraries/{library}/init` | 首次打开已有文件的文件夹时开始扫描；不在文件旁边写任何东西（ADR-067）；进度看 `scan.progress` |
| `POST /libraries/{library}/rescan/stop` | 停止扫描，下次接着做 |
| `POST /libraries/{library}/reveal` | 在文件夹中显示资产库根文件夹，只接受本机请求 |
| `GET /libraries/{library}/version-store` | 版本插件：在用的是哪个（`store`）、同时启用了却没生效的（`unused`）、它的 `status()`（读不出时 `statusError`）、最近一次没能存成版本的提交（`failed`：时间、原因、几个文件等着）、能不能同步（`canSync`）；没有版本插件时 `store` 为 `null`（versioning.md「状态与同步」） |
| `POST /libraries/{library}/version-store/sync` | 调版本插件的 `sync()`：先把合并窗口里的改动交出去；回答 `pushed`、`pulled`、`conflicts`；没有版本插件或插件不能同步时 501 `unsupported`，插件拒绝时 409 `conflict`，说明是插件的原因；拉下了新版本就扫一遍资产库 |
| `GET /config`、`PATCH /config` | 读写保存下来的本机配置：监听地址与端口、缓存目录、扫描间隔、并发数、允许的来源、插件的本机设置；读出时附带本机数据目录与是否需要重启（这次运行里改过只在启动时生效的项、且与这次运行用的不同；命令行参数不算） |

**插件**（全局接口，不带前缀）

| 方法与路径 | 作用 |
|------------|------|
| `GET /plugins` | 已安装插件及在所选资产库里的状态 |
| `POST /plugins` | 安装插件，给出 npm 包名或服务所在机器上的路径；路径在资产库里时拒绝 |
| `POST /plugins/{id}/update` | 更新 |
| `DELETE /plugins/{id}` | 卸载 |
| `POST /plugins/{id}/enable`、`POST /plugins/{id}/disable` | 在所选资产库里启用与停用 |
| `GET /plugins/{id}/settings`、`PUT /plugins/{id}/settings` | 读写插件只在本机的设置（`scope` 为 `machine`） |
| `GET /plugins/{id}/web` | 插件的网页模块 |
| `/plugins/{id}/…` | 插件自己登记的接口与网页资源，见 [`plugin-system.md`](plugin-system.md) |

**扫描、词表与缓存**

| 方法与路径 | 作用 |
|------------|------|
| `POST /rescan` | 触发扫描，可指定目录；返回 202 |
| `GET /vocabulary` | 词表：阶段与校验状态及各自的含义、格式、关系类型、标签及其用量、模板；带 `conventions=1` 时附上这个库的规范：资产库的默认阶段、各文件夹的默认值、忽略规则（ADR-090） |
| `GET /cache` | 缓存占用 |
| `POST /cache/clean` | 清理没有对应资产的缓存文件；带 `all` 时清空缓存 |

**资产**

| 方法与路径 | 作用 |
|------------|------|
| `POST /search` | 搜索，请求体为查询模型，可要求分面 |
| `GET /assets/{id}` | 资产详情，含技术信息、分析结果、规则检查结果、两个方向的关系、没找到的位置名与相关问题 |
| `POST /assets/precheck` | 上传预检：给出目标文件夹与文件名，返回哪些会与已有文件同名 |
| `POST /assets` | 登记资产：上传文件，或登记资产库内已存在的路径；可用 `onConflict` 指定上传时同名的处理 |
| `POST /assets/apply` | 按想要的结果写入一批资产的信息，只写有差别的部分；`dryRun` 只比较（ADR-068） |
| `PATCH /assets/{id}` | 修改标签（按增删）、描述、阶段、出处、自定义字段、附属标记、格子信息；与 `apply` 同一个比较 |
| `POST /assets/{id}/untrack` | 移出资产库、不动文件：元数据文件移入回收站，文件留在原处（ADR-067） |
| `DELETE /assets/{id}` | 移入回收站；被引用时需带 `force=true` |
| `POST /assets/{id}/content` | 替换内容，产生新版本 |
| `POST /assets/{id}/move` | 移动或改名，可带 `onConflict` |
| `POST /assets/{id}/copy` | 复制，返回副本与提示文字；原来指向原件的关系不变 |
| `POST /assets/{id}/review` | 提交校验结论；可带看到的内容指纹 `expectHash`，已被别人审过时返回 `conflict`（ADR-038） |
| `POST /assets/{id}/tags/accept` | 把指定的 AI 标签采纳为人工标签 |
| `POST /assets/{id}/tags/dismiss` | 移除指定的 AI 标签 |
| `GET /assets/{id}/file` | 原始文件，支持范围请求；`?download=1` 作为附件下载 |
| `GET /assets/{id}/slots/{slot}` | 按位置名取依赖文件（ADR-018） |
| `GET /assets/{id}/bundle/*` | 包式资产里的文件（ADR-043） |
| `POST /assets/{id}/open` | 用默认程序打开源文件，只接受本机请求 |
| `POST /assets/{id}/reveal` | 在文件夹中显示源文件，只接受本机请求 |
| `GET /assets/{id}/thumbnail` | 缩略图，`variant` 取 `thumb`、`preview`、`poster`、`scrub`、`peaks`、`turnaround`；带 `v` 时可以长期缓存 |
| `PUT /assets/{id}/thumbnail`、`DELETE /assets/{id}/thumbnail` | 写入与清除手动缩略图 |
| `GET /assets/{id}/summary` | Agent 摘要：文字与概览图 |
| `GET /assets/{id}/lineage` | 追溯，可指定方向、关系类型、深度；每个资产带它的出处 |
| `GET /assets/{id}/versions` | 版本记录 |
| `GET /assets/{id}/versions/{hash}/file` | 某个历史版本的文件内容，需要版本插件 |
| `POST /assets/{id}/versions/{hash}/restore` | 恢复为某个历史版本，需要版本插件 |
| `POST /assets/batch` | 批量修改，对多个资产应用同一组改动；资产可以逐个列出，也可以用一个查询指定（最多 1 万个）。标签与阶段走与 `apply` 同一个比较。总是返回 200，逐项列出成功与失败；`updated` 只列真的改了的资产，移动时因重名跳过的、目标就是原位置的，既不在 `updated` 也不在 `failed` |

**关系**

| 方法与路径 | 作用 |
|------------|------|
| `POST /assets/{id}/relations` | 新增关系 |
| `DELETE /assets/{id}/relations` | 删除关系，以类型与对方 GUID 指定 |
| `POST /assets/{id}/relations/replace` | 更换关系：以关系类型与原对方指定一条关系，给出新对方 |
| `POST /assets/{id}/relations/acknowledge` | 确认已复核上游更新，把 `toHash` 更新为对方当前指纹 |
| `POST /relations/retarget` | 批量更换：把指向某个资产的关系全部换成指向另一个资产；默认只预览，`dryRun: false` 才执行；只给 Agent 用，界面上不出现 |

一批产出用搜索条件 `batch` 查，不另设端点（ADR-074）。

**文件夹、标签、视图**

| 方法与路径 | 作用 |
|------------|------|
| `GET /folders` | 文件夹树，含各自的资产数量、显示名、图标、备注、最近修改时间 |
| `POST /folders` | 新建文件夹 |
| `PATCH /folders` | 改名、移动；修改显示名、图标、备注与默认值（默认值整组替换） |
| `POST /folders/defaults` | 读、设一个文件夹的默认值，并可以把里面已有的资产套用成默认值；`dryRun` 只比较（ADR-091） |
| `GET /folders/differing` | 哪些资产的阶段和所在文件夹的默认值不同；按需从索引算，不是完整性问题（ADR-092） |
| `DELETE /folders` | 删除文件夹：其中的资产移入回收站；里面有资产被文件夹外引用时，不带 `force` 返回 `referenced`（ADR-047） |
| `POST /folders/bundle` | 把文件夹作为一个资产（包式资产），可指定入口文件 |
| `GET /tags` | 标签列表、定义与用量 |
| `PATCH /tags` | 改名、合并、修改分组与颜色 |
| `POST /tags/accept`、`POST /tags/dismiss` | 在全库范围采纳或移除某个 AI 标签，或全部 |
| `GET /views`、`PUT /views/{name}`、`DELETE /views/{name}` | 智能文件夹 |

**问题与回收站**

| 方法与路径 | 作用 |
|------------|------|
| `GET /issues` | 完整性问题列表，可按类型、级别、资产筛选；附带涉及的资产与资产个数 |
| `POST /issues/{id}/resolve` | 对一条问题执行指定的处理 |
| `POST /issues/resolve` | 对多条同类型的问题批量执行同一种处理，逐条列出成功与失败 |
| `GET /issues/{id}/candidates` | 「重新定位文件」可选的候选文件 |
| `GET /trash` | 回收站内容与保留天数 |
| `POST /trash/{id}/restore` | 恢复；原位置被占时默认改名，`rename: false` 时返回 `conflict` |
| `DELETE /trash/{id}` | 彻底删除 |
| `DELETE /trash` | 清空回收站 |

**创建、动作与任务**

| 方法与路径 | 作用 |
|------------|------|
| `GET /creators` | 列出创建方式：标识、显示名、参数表单、接受的输入资产及角色 |
| `POST /creators/{id}/runs` | 发起一次创建，给出参数、输入资产与目标文件夹，返回任务（202） |
| `GET /actions?ids=…` | 列出适用于所选资产的插件动作 |
| `POST /actions/{id}/runs` | 在所选资产上执行一个动作，返回任务（202） |
| `GET /jobs` | 各阶段的排队与速度、等待渲染的数量、扫描进度、失败的任务、创建任务、正在处理的任务 |
| `GET /jobs/{id}` | 查询一个任务：状态、进度、已登记的产出、插件请使用者做的后续操作 |
| `DELETE /jobs/{id}` | 取消任务 |
| `POST /jobs/retry` | 重试：指定资产与阶段，或全部失败的，或指定任务 |

创建方式与动作的标识写成 `<插件标识>:<标识>`。

**导出**

| 方法与路径 | 作用 |
|------------|------|
| `POST /export/plan` | 列出将写出的文件与大小，不写任何东西 |
| `POST /export` | 把一组资产导出：给了 `dir` 时复制到服务所在机器上的这个目录（只接受本机请求），否则流式返回压缩包下载。也接受普通表单（`ids`、`withDeps`、`layout`、`name`），供浏览器直接存盘；表单只能下载，不接受 `dir`（ADR-029） |

- 可以连同依赖一起导出（`withDeps`），可以保持目录结构或拍平（`layout`）。
- 带 `slot` 的引用按 `slot` 的名字写出。
- 导出目录必须是绝对路径，且不在资产库里。结果为 `{ written, dir, bytes, skipped? }`，`skipped` 列出不合法的位置名与会落到目录外的路径（ADR-048）。

**渲染与插件设置**

| 方法与路径 | 作用 |
|------------|------|
| `GET /render/next` | 渲染工作者领取任务，可带当前可见的资产优先 |
| `PUT /render/{job}` | 渲染工作者提交结果，可附带在浏览器里读到的技术信息 |
| `GET /plugins/{id}/settings`、`PUT /plugins/{id}/settings` | 读写插件随资产库走的设置（`scope` 为 `library`） |

**只写设置**：清单里标为 `writeOnly` 的设置项（例如密钥）读出时只给 `{ "set": true }`；写入时收到这个占位或省略这一项就保留原值，给 `null` 清空（ADR-049）。

**事件流**

`GET /events` 以服务器推送事件的方式持续发送这个资产库里的变化：

| 事件 | 含义 |
|------|------|
| `asset.created`、`asset.updated`、`asset.removed` | 资产的新增、变化、移除；`asset.created` 带 `existing` 时不是新文件，而是已有的资产被收进索引（ADR-084，见 sync-and-integrity.md「扫描结束时说什么」）；`asset.updated` 带上变了哪些字段，`asset.removed` 带原因（回收站、缺失、彻底删除、只被看见的文件不在了、移出资产库） |
| `asset.thumbnail` | 缩略图就绪 |
| `relation.updated` | 关系的新增、更换、删除、确认已复核 |
| `tags.updated` | 标签定义的变化 |
| `folder.updated` | 文件夹的新建、改名、移动、删除与设置变化 |
| `view.updated` | 智能文件夹的变化 |
| `trash.updated` | 回收站内容的变化 |
| `library.updated` | 库设置的变化 |
| `plugin.updated` | 插件的安装、更新、卸载、启用、禁用 |
| `job.updated` | 任务状态与进度的变化；处理任务首次就成功时节流发送，最多每 500 毫秒一条（ADR-052、ADR-060） |
| `issue.created`、`issue.resolved` | 完整性问题的出现与解决 |
| `scan.progress` | 扫描进度 |

- 连接时先发 `retry: 3000`。
- 每 15 秒发一行注释作为心跳。
- 积压超过 1 MiB 的慢客户端会被断开。
- 不带事件编号，断线后不补发，客户端重连后重新拉取。

### 写入信息

写入算不出来的信息时，请求说的是想要的结果，不是要执行的动作（ADR-068）。内核拿它和资产现在的样子比，只写有差别的部分。同一份请求再说一次，没有差别，什么都不写。

- 标签与关系按「有这一项」「没有这一项」来说（`add`、`remove`），不整组替换。两个人同时改同一个资产时互不覆盖（ADR-038）。
- 上传登记、按路径登记、`PATCH /assets/{id}`、批量修改的标签与阶段，都走同一个比较。比较与写入的逻辑只在内核里有一份。
- 上传、移动、改名、删除、替换内容、从回收站恢复改的是文件本身，仍然是动作。`onConflict` 只属于上传。
- 第一次给只被看见的文件写信息时，内核写出它的元数据文件，GUID 不变（ADR-067）。
- 由此得到三种用法：一份清单批量写；试运行只比不写；重跑安全。

**`POST /assets/apply`**

请求是 `{ items, dryRun? }`，`items` 1 到 1 万项。每一项是一个资产想要的信息，没写的键保持原样：

| 字段 | 说明 |
|------|------|
| `id` 或 `path` | 指明资产。`path` 可以指只被看见的文件，也可以指还没被扫描到的文件：先把它看进索引再比较 |
| `stage` | 物料阶段 |
| `tags` | `{ add, remove }`：有哪些标签、没有哪些标签 |
| `description` | 描述；`""` 或 `null` 清除 |
| `review` | `exempt` 免审；`pending` 去掉免审，别人给过的结论保留 |
| `provenance` | 出处，见下；`null` 清除 |
| `relations` | `{ add: [{ type, to, slot?, role?, note? }], remove: [{ type, to, slot? }] }` |
| `views` | 四视图的格子信息；`null` 清除 |
| `fields` | 自定义字段，按命名空间；某个命名空间给 `null` 表示去掉 |
| `auxiliary` | 附属标记 |

回答逐项列出，一项失败不影响其他项（ADR-074）：

```jsonc
{
  "results": [
    { "index": 0, "id": "<GUID>", "path": "props/chest.png", "changed": true,
      "changes": [{ "field": "tags", "before": ["宝箱"], "after": ["宝箱", "道具"] }],
      "stage": { "value": "production", "given": false, "fresh": true,
                 "default": { "stage": "production", "from": "library" } } },
    { "index": 1, "id": null, "path": "props/nope.png", "changed": false, "changes": [],
      "error": { "code": "not_found", "message": "…" } }
  ],
  "dryRun": false,
  "newTags": [{ "tag": "道具", "similar": ["道具类"] }]
}
```

- 带 `dryRun` 时 `changed` 表示「会改」。试运行的结果带每处「改之前」的值；调用方想留后路，自己存下这份结果，需要时把「改之前」再说一遍。内核不做撤销（ADR-072）。
- 已有的关系再说一次时，不改它记着的对方版本：重新说一遍不等于「已复核」（ADR-074）。
- 关系的 `role` 只用于来源与参考关系，说明对方在制作中的角色，例如参考图、蒙版、四视图。
- 每一项可以带一条阶段说明 `stage`，见「让 Agent 知道资产库的规范」。

**出处**

出处是资产自己的一条信息，写在它的元数据文件里，可以改（ADR-070）。请求里写 `method`、`tool`、`prompt`、`params`、`batch`、`note`；内核补上 `by`、`at`，插件产出时再补上 `plugin`。

- `method` 是开放值。内置值见 [`data-model.md`](data-model.md)；插件自定义的值以插件标识作前缀。
- `params` 约定三个常用键 `model`、`seed`、`negativePrompt`，其余键自由。切图时把切图在效果图上的区域写进 `params.rect`，形如 `[x, y, w, h]`（ADR-036）。
- 用了哪些资产，写成来源或参考关系，带上 `role`；内核记下对方当时的指纹。
- 同一次产出的多个资产各写一份出处，带相同的 `batch`。
- 改出处时没有再说 `batch`，保留原来的批次号；`method` 没变时保留原来的插件标识。

**`POST /assets`**

上传一个文件，或用 `path` 登记一个已经放进资产库的文件，同时说出它的信息。请求内容（上传时放在 multipart 的 `meta` 部分）：

| 字段 | 说明 |
|------|------|
| 文件 | 随请求上传（multipart 的 `file` 部分），或用 `path` 给出资产库内已存在的路径 |
| `folder` | 目标文件夹 |
| `name` | 写出的文件名，缺省取上传的文件名；可以带子文件夹以保留目录结构 |
| `stage` | 物料阶段；缺省取文件夹的默认值 |
| `tags` | 标签 |
| `description` | 描述 |
| `relations` | 关系，每条含类型与对方 GUID，可带位置名、角色、备注 |
| `provenance` | 出处 |
| `views` | 四视图的格子信息 |
| `review` | 给 `exempt` 时免审 |
| `onConflict` | 上传时目标位置已有同名文件的处理：`replace` 替换为新版本、`keep-both` 保留两者、`skip` 跳过；不带时返回 `conflict` |

- 用 `path` 登记已有的文件时，与 `apply` 同一个比较，只写有差别的部分。
- 上传时请求里什么信息都没有，上传的文件只被看见，不写元数据文件（ADR-074）。
- 插件登记产出时交给内核的登记结构 `RegisterRequest` 与这里的字段相同，见 [`plugin-system.md`](plugin-system.md)。
- 响应里包含资产、是否跳过、被判定为新出现的标签、与这些新标签相近的已有标签，以及阶段说明 `stage`（有话可说时才有，见「让 Agent 知道资产库的规范」）。

**四视图的格子信息**

四视图是一张完整的图片，各个视图按固定格子排布。登记时用 `views` 写明分成几行几列、每一格是哪个视图：

```jsonc
"views": { "rows": 2, "cols": 2, "cells": ["front", "side", "back", "top"] }
```

`cells` 按从左到右、从上到下的顺序，取值 `front`、`side`、`back`、`top`。格子信息由生成四视图的一方写入，内核把它存进元数据文件；程序不从图片上识别。没有格子信息的图片只能与模型并排对比。

### 创建与动作

创建方式由创建插件提供，人和 Agent 都能发起：

1. `GET /creators` 列出当前可用的创建方式，每个方式给出标识、显示名、参数表单（JSON Schema）、接受哪些输入资产（角色、可接受的格式、是否必需）。
2. `POST /creators/{id}/runs` 给出参数、输入资产与目标文件夹，返回一个任务。
3. `GET /jobs/{id}` 查询任务的状态、进度与已登记的产出；`DELETE /jobs/{id}` 取消。

- 创建任务不绑定资产，与处理任务在同一个队列里，失败了不自动重试。
- 产出由内核登记为资产，走的是与 `POST /assets` 相同的登记通道。一次运行可以登记零个、一个或多个产出。
- 每个产出的元数据文件里各写一份出处，带这次运行的批次号（ADR-070）。插件没给出处时，内核写 `method` 为 `<插件标识>/<创建方式标识>`、`params` 为这次运行的参数。运行的输入成为每个产出的来源关系，带上输入的角色。
- 任务可以带一个后续操作（按钮文字与插件页面），外壳据此把人带到插件页面，例如挑选候选（ADR-042）。
- 执行者记发起的人或 Agent；是哪个插件做的，看出处的 `plugin`。
- Agent 可以调用库内的创建插件，也可以照旧在库外生成后调用 `POST /assets` 登记，两种方式留下的出处结构相同。
- 第二期随包附带两个默认关闭的可选内置创建插件（`bowerbird.gen-image`、`bowerbird.gen-model`，ADR-104），并新增动态参数接口 `GET /creators/{id}/schema`、多候选暂存与挑选接口 `GET /jobs/{id}/candidates` / `GET /jobs/{id}/candidates/{cid}/file` / `POST /jobs/{id}/pick` / `DELETE /jobs/{id}/candidates`、本机画布草稿 `GET/PUT /canvases/{workspaceId}` 与环境诊断 `POST /plugins/{id}/diagnose`（ADR-105 ~ ADR-108，详见 [`generation-pipelines.md`](generation-pipelines.md)）。
- 可选内置的建模插件（`bowerbird.modeling`）带一个创建方式 `blockout`（粗模）：从一张带部件清单的 ID 图写出一份粗模的源，`bb create bowerbird.modeling:blockout --input id-map=<ID 图> [--param name=<名字>] [--replace <源>] [--dry-run] --wait`。同名的源已经在时不覆盖；`--replace` 替换已有的那份源。见 [`modeling-plugin.md`](modeling-plugin.md)「设计稿」。

插件动作作用于选中的资产：`GET /actions?ids=…` 列出适用的动作，`POST /actions/{id}/runs` 执行，结果是一个 `kind` 为 `action` 的任务，一次运行的产出共用一个批次号（ADR-052、ADR-070）。动作列表里声明了 `target` 的动作需要另选一个目标资产，执行请求用 `target` 传 GUID，命令行 `--target` 和 MCP 的 `target` 也接受路径。

### 追溯

`GET /assets/{id}/lineage` 沿当前的关系遍历：

| 参数 | 取值 | 默认 |
|------|------|------|
| `direction` | `up` 上游、`down` 下游、`both` | `up` |
| `types` | 关系类型列表 | `source`、`reference`（ADR-073） |
| `depth` | 最大层数 | 5 |

返回一张图：
- 节点是资产摘要；
- 边带关系类型、位置名 `slot` 与角色 `role`（有的话）、是否断链、是否上游已更新；
- `provenance` 按资产 GUID 列出各个节点的出处。

### Agent 摘要

`GET /assets/{id}/summary` 返回让 Agent “看到”资产的最小内容：

| 格式 | 文字部分 | 概览图 |
|------|----------|--------|
| 图片 | 尺寸、色彩模式、是否带透明 | 缩略图（动图也用静止的缩略图） |
| 视频 | 时长、分辨率、帧率、编码 | 关键帧条 |
| 音频 | 时长、声道、采样率 | 波形图 |
| 模型 | 面数、材质数、贴图列表、骨骼与动画片段 | 正、侧、背、顶四个正交视图的拼图 |
| 文档 | 标题与开头若干行；设计对象写了目标尺寸时一并给出 | 无 |
| 模型源（建模插件） | 名字、各参数的默认值和范围、引用的源和数据文件；只供引用的源说明这一点 | 运行源后的四个正交视图拼图，和成品的一样；只供引用的源是写着文件名的占位图 |

文字部分由格式插件在服务端生成，处理时缓存下来。概览图来自缓存：依次取摘要图（`turnaround`）、缩略图（`thumb`）。

- 图片与音频的概览图在服务端生成，入库后很快就有。
- 模型与视频的概览图要靠浏览器渲染，服务器不渲染：有人打开页面后，才由他的浏览器渲染并交回保存。在那之前，响应里没有概览图，并说明「概览图还没有渲染，有人打开页面后才会生成」；文字部分照常返回。
- Agent 批量登记模型后，在有人打开页面之前拿不到这些模型的概览图。
- 渲染过的概览图保存在资产库里，随资产库同步，不必重新渲染。

设计对象的目标尺寸是建模、生成四视图等任务的依据：Agent 通过 `get` 或沿归属关系追溯读到它。生成四视图时把目标尺寸与格子排布写进提示词，登记时带上 `views`；交给建模 Agent 的任务带上同一个尺寸。

`GET /assets/{id}/summary` 的 `text` 按调用方语言、英文、中文的顺序取值，缺少对应译文时保留原文。未指定语言时默认用中文。`bb get` 和 `bb_get` 直接使用这个接口返回的摘要。

### 命令行与 MCP 的能力表

每个能力只定义一次：名字、参数、说明、输出的文字（ADR-071）。定义在 `packages/mcp` 的 `capabilities.ts`。命令行的命令 `bb <能力名>` 与 MCP 的工具 `bb_<能力名>` 都从这张表生成，两处的参数与输出文字相同。输出文字只有中文（ADR-061）。HTTP 接口不从这张表生成：接口是内核的边界，命令行与 MCP 是它上面的两种说法（ADR-074）。

| 能力 | 参数 | 作用 | MCP |
|------|------|------|-----|
| `search` | `query`（文本语法）、`filter`（结构化，盖过文本里的同名条件）、`sort`、`limit`（默认 50）、`cursor` | 搜索；每条结果带阶段、校验状态与问题标记 | 有 |
| `get` | `ref`（GUID 或路径）、`image` | 详情：技术信息、出处、两个方向的关系、问题、Agent 摘要；`image` 附上概览图 | 有 |
| `trace` | `ref`、`direction`、`types`（默认 `source,reference`）、`depth`（默认 5） | 沿关系追溯，每个资产带它的出处 | 有 |
| `add` | `files`、`folder`、`name`、`stage`、`tags`、`description`、`review`、`source`、`reference`、`role`、`relations`、`method`、`tool`、`prompt`、`param`、`params`、`note`、`batch`、`views`、`onConflict` | 登记文件：资产库外的上传进来，资产库里的就地登记；可同时说出阶段、标签、描述、来源与参考、出处。同一次登记的多个文件、又给了出处时，自动共用一个批次号。没给阶段时，回复说按哪个默认值记成了什么 | 有 |
| `apply` | `file`（只有命令行）、`items`、`dryRun` | 按想要的结果写入一批资产的信息，见「写入信息」；回复里带阶段说明 | 有 |
| `tag` | `refs`、`add`、`remove` | 加上或去掉标签 | 有 |
| `retarget` | `from`、`to`、`types`、`apply` | 把指向一个资产的关系全部换成指向另一个资产；不带 `apply` 只预览 | 有 |
| `export` | `refs`、`to`、`withDeps`、`flat` | 文件在哪：同一台电脑上给本地路径，否则给下载地址；给了 `to` 时导出到目录 | 有 |
| `render` | `ref`、`size`（`宽x高` 或一个数；不给时按 1024×1024，插件可改用资产自己的默认尺寸）、`out`（这台电脑上的文件或文件夹路径）、`param`（只有命令行，`名=值`）、`params` | 用这台电脑上的无界面浏览器按查看器的同一套代码出一张 PNG 或连续多帧（ADR-077）：整段在一个页面里画，画好一帧写一帧，多帧另写 `<名字>.frames.json`；只读，不登记、不改缩略图 | 有 |
| `build` | `ref`、`param`（只有命令行，`名=值`）、`params` | 用这台电脑上的无界面浏览器，按格式插件网页部分的 `build` 把一个资产生成为一个或多个文件（成品，例如模型源生成的 GLB），写在它旁边（ADR-123）：先扫描它所在的文件夹；没有同名文件就登记，带指向它的来源关系、和它相同的归属关系、出处 `<插件标识>/build`；已有而且是它生成的，内容不同才替换，并更新来源关系记的指纹；已有但不是它生成的就不写，标为出错。不删任何东西 | 有 |
| `health` | `type`、`level`、`ref` | 收工前自查：列出完整性问题，后面附上阶段和所在文件夹默认值不同的资产（提示，ADR-092） | 有 |
| `resolve` | `ids` 或 `type`、`action`、`params` | 对问题执行一种处理：逐条，或对一类问题全部 | 无 |
| `changes` | `by`（默认当前的执行者）、`since`、`folder` | 某个执行者最后修改过信息的资产，以及要提交的文件：资产文件与它的元数据文件（ADR-072） | 有 |
| `rescan` | `path` | 扫描资产库或其中一个文件夹 | 有 |
| `version-store` | 无 | 版本插件、它的状态、最近一次没能存成版本的原因、能不能同步；有失败时标为出错 | 有 |
| `sync` | 无 | 同步版本库：调 `POST /version-store/sync`；两边都有新版本时不同步，列出原因与做法，标为出错 | 有 |
| `rm` | `refs`、`force` | 移入回收站；被引用时需要 `force` | 无 |
| `untrack` | `refs` | 移出资产库、不动文件（ADR-067） | 无 |
| `create` | `creator`、`param`、`params`、`input`（`角色=资产` 或 `角色=candidate://任务ID/候选ID`，候选在运行前由内核先定稿）、`folder`、`delivery`（`auto`/`pick`）、`replace`、`dryRun`、`wait`、`pick`、`discardOthers`；或 `job` | 不给创建方式时列出可用的；给出时发起一次运行（支持 `waiting-pick` 候选挑选、`replace` 覆盖版本与 `dryRun` 预演）；给出 `job` 时查看或挑选那次运行 | 有 |
| `action` | `action`、`refs`、`param`、`params` | 不给动作时列出选中资产能用的；给出时发起一次运行 | 有 |
| `vocabulary` | 无 | 词汇与规范：阶段与校验状态各指什么、格式、关系类型、带用量的标签、生产方式、设计对象；资产库的默认阶段、各文件夹的默认值、忽略规则 | 有 |
| `folder` | `path`、`stage`、`review`、`tags`、`clear`、`applyToExisting`、`only`、`dryRun` | 一个文件夹的默认值：只给文件夹时读；给出默认值时设；`applyToExisting` 把里面已有的资产也改成默认值；`dryRun` 只比较（ADR-091） | 有 |

**约定**

- 资产都可以用 GUID 或路径指明。路径可以是资产库内的相对路径，也可以是这台电脑上资产库里的文件路径。关系的对方也可以写路径。
- MCP 不提供删除与移出（ADR-009）：`resolve`、`rm`、`untrack` 不进 MCP。插件登记的创建方式与动作经 `create`、`action` 出现在两处，内核不为某个插件单独补命令。
- 每个能力的输出以紧凑文本为主，字段固定，不返回可重算的冗长信息。`--json` 输出接口的回答。
- 按 GUID 或路径取单个资产时，不受 Agent 搜索范围的限制。
- `get` 的概览图用 MCP 的图片内容类型返回，只有 MCP 能显示；还没有渲染时只返回文字部分，并用一句话说明原因。
- `export`：导出时，同一台电脑上由服务直接写到目录；不在同一台电脑上时，先取导出计划，再逐个下载写到本机目录（ADR-050）。连同依赖导出模型时，贴图等按 `slot` 的名字写出。
- `retarget` 这个批量更换只给命令行与 Agent，界面上不出现。
- `render`（ADR-077）：
  - 照上一节连到资产库，打开那个服务托管的外壳的出图页 `/render`；命令自己起的服务也托管外壳。没有构建好的外壳时报 `unavailable` 并说明。
  - 找浏览器的顺序：`BOWERBIRD_BROWSER` 给的路径（给了却不存在就报错，不再往下找）；装着的 Chrome、Edge、Chromium（macOS、Linux、Windows 的常见安装位置）；Playwright 下载过的 Chromium（`PLAYWRIGHT_BROWSERS_PATH` 或它的默认缓存目录）。都没有时报 `unavailable: 这台电脑上没找到浏览器，装 Chrome，或用 BOWERBIRD_BROWSER 指定`。
  - 无界面方式打开，像素比 1，sRGB；显卡给不出 WebGL 时才换成软件渲染（SwiftShader）。同样的参数在同一台电脑上得到同样的图。
  - `params` 原样交给格式插件，参数对不对由插件查；模型插件认的见 [`builtin-plugins.md`](builtin-plugins.md)。`frames`、`range`、`shot` 任一有值就是出一段连续帧。能力本身只查 `frames` 是 1..10000 的整数。
  - 出图页地址带上 `sized=0|1`（给没给 `size`），交给插件的 `sizeGiven`；没给时浏览器窗口仍按 1024×1024 开，帧的实际尺寸以插件的出图计划为准。
  - 一整段只开一个浏览器、一个页面。插件有 `renderStream` 就用它，没有时单张用 `render`、连续帧用 `renderSequence`，由出图页代发计划和逐帧。出图页经 `__bowerbirdFrame` 依次交回出图计划（帧数、宽高、fps）、每一帧（序号、PNG、时刻、分镜、镜头）和插件的摘要；每一帧等命令写完盘才画下一帧。出图计划超过 10000 帧时报「一次最多 10000 帧，这次要 N 帧」，一帧都不画。
  - 等待时间 T 是 `BOWERBIRD_RENDER_TIMEOUT`（默认 120 秒）：页面打开到出图计划最多等 T，之后每两帧之间各等 T，写盘的时间不算。超时报「出图页没有交回第 N 帧：超时（T 秒）」，出图计划之前超时仍报「出图页没有交回图片：超时（T 秒）」。
  - 单张写到 `out`，没给时写到当前目录的 `<资产名>-<camera|view|render>.png`。连续帧每到一帧就写 `<名字>-<序号>.png`，序号位数取 3 与总帧数位数中大的；写完再写 `<名字>.frames.json`：`asset`、`width`、`height`、`fps`、每帧的 `file`（相对这份 JSON）、`index`、`time`、`shot`、`camera`，以及插件的 `summary`。`out` 是已有的文件夹或以 `/` 结尾时，在里面用默认名字。
  - 文字输出先列插件摘要的各行，再列提醒（前缀「提醒：」），最后是写到哪里：单张是文件路径，连续帧是一行目录、帧数与 frames.json 的路径，不逐个列文件。`--json` 给 `id`、`name`、`width`、`height`、`frames`、`fps`、`bytes`、`params`、`summary`，单张再加 `path`，连续帧再加 `paths` 与 `framesJson`。
  - MCP：不给 `out` 时用图片内容类型交回，最多 24 帧，多了报「超过 24 帧要给 out（输出目录）」（知道帧数时就报，一帧都不画）；给了 `out` 就写盘，交回路径与摘要，不交回图片。
  - 格式插件没有出图函数时报 `unsupported`；出图函数抛错时报 `render_failed`，说明是插件自己的那一句，退出码 1，不再画下去；已经写出的帧留在原处，不写 frames.json。
  - 命令自己打开资产库时管线不运行：还没被服务识别过格式的新文件出不了图（报 `unsupported`），先开一次服务。
- `build`（ADR-123）：
  - 和 `render` 一样连到资产库、找浏览器，打开那个服务托管的外壳的出图页，地址带 `mode=build`；等待时间同 `render`。页面读资产库时用发起命令的执行者。
  - 文字输出先列插件摘要的各行和提醒，再每个文件一行：「已登记 <路径>」「已替换 <路径>」「没变 <路径>」「没写 <路径>：同名的文件不是这份源生成的」。有「没写」时整条命令标为出错。`--json` 给 `id`、`name`、`params`、`summary`、`products`（每个文件的 `name`、`path`、`outcome`；写了的带 `id`，没写的带 `reason`）。
  - 格式插件没有 `build` 时报 `unsupported`；`build` 抛错、没交回文件、文件名不对时报 `build_failed`，说明是插件自己的那一句；页面超时报「出图页没有交回成品：…」，交了一部分以后超时报「出图页交回 N 个文件后没有收尾：…」。什么都没交回时不写。
  - 没有接上浏览器时报 `unavailable: 这里不能生成成品：没有接上这台电脑的浏览器`；这台电脑上找不到浏览器、服务没有托管外壳时与 `render` 相同。
  - 模型源的 `build` 不接受参数，成品只由源决定（ADR-129），见 [`modeling-plugin.md`](modeling-plugin.md)。
- `changes`：按最后修改者与修改时间查。`by` 只写 `agent` 时匹配所有 Agent；`since` 是 ISO 时间或 `when:` 的取值。没有元数据文件的资产不在其中。
- 失败时的文字为 `错误：<错误码>: <说明>`；MCP 同时标为出错。

**命令行的写法**

- 命令名就是能力名。参数写成 kebab-case（`onConflict` 写作 `--on-conflict`、`applyToExisting` 写作 `--apply-to-existing`），个别改了名字更好读：`tags` 写作 `--tag`，`action` 的 `refs` 写作 `--on`。
- 可重复的参数可以写多次，也可以用逗号分隔。`名=值` 形式的参数（`add`、`render`、`build`、`create`、`action` 的 `param`）里，逗号后面跟着「名=」才算下一项，所以值里可以有逗号。
- JSON 参数可以直接写，也可以写 `@文件` 从文件读。
- `apply` 的清单文件是 JSONL，每行一项；也接受一个 JSON 数组；`-` 表示标准输入。
- `param` 写成 `名=值`，值读得出 JSON 时按 JSON 取。

**MCP**

- MCP 服务通过 `bb mcp` 启动，以标准输入输出通信，提供表里标为「有」的十九个工具，没有资源与提示词。
- Agent 的名字看 `--name` 或 `BOWERBIRD_AGENT`，没有时记 `agent:unnamed`。
- 每一次调用都像一条命令一样连接资产库，见下一节。

### 命令怎么连到资产库

服务是用来看和加速的，不是读写资产库的前提（ADR-069）。命令与 MCP 的每一次调用按顺序找服务（ADR-074）：

1. `--server` 或 `BOWERBIRD_URL` 给出的服务：照用。
2. `bb serve` 写在 `<BOWERBIRD_HOME>/server.json` 里、进程还在且能应答的服务。
3. 默认地址 `127.0.0.1:7420` 上能应答的服务。

- 后两种找到的服务，只在它打开了这条命令要用的资产库时才用；否则命令自己打开资产库，绝不写进那个服务打开的另一个资产库。
- 要用哪个资产库：`--library`（标识或名称）；否则工作目录所在的资产库文件夹，没登记过就登记；否则这台电脑的默认资产库。
- 命令自己打开资产库时：
  - 先等启动扫描完成，因为这段时间没人盯着文件夹；刚写进来的文件要等它稳定（约两秒），命令等到扫描真的结束、给出回答之后才退出；
  - 处理管线不运行，格式识别、缩略图、概览图都留给下次服务；
  - 在本进程的 `127.0.0.1` 随机端口起一个只供这条命令用的服务，做完就关。
- 同一个资产库同一时刻只有一个进程在写。锁是本机数据目录里的 `libraries/<库>/writer.lock`，里面记进程号。进程还在、又不是自己时拒绝打开，报 `conflict`；进程不在了就接管。
- 大资产库上，服务没开时每条命令要多等一次对账。这种库建议开着服务用。

### 命令行

命令行工具名为 `bb`（也可以叫 `bowerbird`）。
- 全局选项：`--json`、`--server <地址>`、`--library <标识>`、`--version`，写在子命令前后都可以。
- 成功退出码为 0，出错为 1；`--json` 下的错误输出 `{ "error": { code, message, details? } }`。
- 能力表里的命令之外，还有四条本地命令，它们不走接口：

| 命令 | 作用 |
|------|------|
| `bb init <目录> [--name]` | 把一个文件夹初始化为资产库；目录不存在时创建；只写 `.bowerbird/`，不在文件旁边写东西 |
| `bb serve [目录] [--host] [--port] [--name]` | 启动服务；给出的目录登记为资产库，并作为这次打开的库；目录不存在时创建；运行时写 `server.json`，让这台电脑上的命令找到它 |
| `bb plugin list / add <包名或路径> / update [标识] / remove <标识>` | 插件管理；正在运行的服务重启后生效 |
| `bb mcp [--name]` | 启动 MCP 服务 |

- `--host`、`--port` 只作用于这次运行，不写入本机配置；`/config` 读写的始终是保存的配置，所以以 `--host` 启动后在网页上改监听地址，保存的是新值，并提示重启后生效。
- `bb serve` 只托管构建好的外壳，找不到时只提供接口（ADR-050）。

**部分失败**
- `bb add` 按顺序登记，遇到第一个失败就停，已登记的保留在资产库里，退出码 1。`--json` 输出为：

  ```jsonc
  {
    "registered": [{ "file": "a.png", "result": { "asset": { … }, "skipped": false, "newTags": [] } }],
    "failed": { "file": "b.png", "error": { "code": "conflict", "message": "…" }, "notRun": ["c.png"] },
    "batch": "bat_…"   // 多个文件共用的批次号，给了出处时才有
  }
  ```

  全部成功时 `failed` 为 `null`。
- `bb apply`、`bb tag` 逐项回答，有一项失败时退出码 1。
- `bb rm` 与 `bb untrack` 逐个处理并收集失败，例如 `{ trashed: [...], failed: [{ ref, code, message }] }`，有失败时退出码 1。

**环境变量**

| 变量 | 作用 | 默认 |
|------|------|------|
| `BOWERBIRD_URL` | 命令行与 `bb mcp` 要用的服务；`--server` 优先 | 不设：按上一节找服务，找不到就自己打开资产库 |
| `BOWERBIRD_ACTOR` | 命令行写操作的执行者；不带 `user:` 或 `agent:` 前缀时当作 `user:<名称>` | 不带，记 `user:unnamed` |
| `BOWERBIRD_AGENT` | `bb mcp` 的 Agent 名字，不带前缀；`--name` 优先 | 记 `agent:unnamed` |
| `BOWERBIRD_HOME` | 本机数据目录 | `~/.bowerbird` |
| `BOWERBIRD_LOG_LEVEL` | 日志最低级别 | `info` |
| `BOWERBIRD_BROWSER` | `bb render` 用的浏览器可执行文件的路径（ADR-077） | 不设：按 `render` 的顺序找装着的 Chrome、Edge、Chromium，再找 Playwright 下载过的 Chromium |
| `BOWERBIRD_RENDER_TIMEOUT` | `bb render` 页面打开到出图计划、之后每两帧之间各最多等多少秒 | `120` |

### 标签治理

为避免同义标签泛滥与字段混用（ADR-103）：

- 登记、单条修改、`apply` 或批量修改（`BatchResponse.newTags`）资产时，响应列出本次新出现的标签，给出相近的已有标签（比较时忽略大小写、空格与常见分隔符 `·`/`-`/`_`/`/`，同时覆盖 1–2 字拼写差异）；若新标签精确命中审核/定稿词或物料阶段词，附带非阻塞提示 `hint: 'review' | 'stage'`（不拦截写入）。
- `vocabulary` 让 Agent 在打标签前先了解现有词表与各标签的用量。
- 界面的标签管理提供分组、改名、疑似重复汇总与全量可搜索合并，合并会更新所有相关资产的元数据文件。
- 命令行与 MCP 按路径定位资产时，若路径同时对应现存资产与停放的缺失记录，返回 `409 conflict` 并要求改用 GUID（ADR-100）；在多工作副本（如 `git worktree`）内运行时按当前目录规范路径自动绑定对应副本（ADR-101）。

### 让 Agent 知道资产库的规范

资产库对资产的要求放在资产库里，由 Agent 用的这一层说出来，不靠各项目在自己的文档里转述（ADR-090）。文件夹默认值仍然只是默认值：没有任何写入会因为它被拒绝。

**写入时回话**

登记与 `apply` 的回答里，有话可说时带一条阶段说明（`RegisterResponse.stage`、`ApplyResponse.results[].stage`）：

```jsonc
"stage": {
  "value": "runtime",             // 这次写入之后资产的阶段
  "given": false,                 // 请求里给没给阶段
  "fresh": true,                  // 是不是第一次给这个文件记信息：上传，或给只被看见的文件登记
  "default": { "stage": "runtime", "from": "folder", "folder": "assets" }   // 生效的默认值；没有文件夹设过时 from 为 library
}
```

- 只在两种情况出现（ADR-091）：
  - 没给阶段，而且是第一次给这个文件记信息。阶段是替对方假设的，回复说按哪个文件夹的默认值、或资产库的默认值记成了什么。只被看见的文件沿用看见它时算的阶段；和现在的默认值不同时，两个都说。
  - 给了阶段，而且和所在文件夹的默认值不同。只是提一句，照样写入。
- 已登记过的资产再写一次、又没说阶段时不出现：阶段没有变，没有替对方假设什么。
- 和资产库的默认阶段不同不算不同，只有文件夹设了默认阶段时才提。
- 接口只给事实，句子由命令行与 MCP 拼。同样内容的说明合并成一行，带数量和前五个路径（一次只写一项时不带，说的只能是它），回复的长度不随清单变长：

  ```text
  2 项没有指定阶段，按文件夹 assets/ 的默认值记为 runtime（运行时物料）：assets/ui/coin.png、assets/ui/gem.png
  提示：阶段 production 和文件夹 assets/ 的默认值 runtime 不同（默认值不是强制的，有意的就不用管）
  ```

**定义写进工具**

- `add`、`apply`、`folder` 的 `stage` 参数说明里写着三个阶段各指什么，以及「阶段不是验收结果：通过与否看校验状态，不看阶段；运行时物料可以还没通过」。
- `review` 参数的说明写着免审与待审各指什么，以及通过、打回只由人给出。
- 词表的 `stages`、`reviews` 每项带 `description`，是同一套含义。含义的出处是 [`data-model.md`](data-model.md)。

**词汇表里的规范**

`GET /vocabulary?conventions=1` 的 `conventions`。它要把文件夹走一遍，所以问了才给；外壳经常重取的词表不带它。`vocabulary` 能力总是带上。

```jsonc
"conventions": {
  "defaultStage": "production",        // 资产库设置：没有文件夹设默认阶段的地方，新文件记为它
  "folders": [
    { "path": "assets", "description": "游戏里用的成品",
      "defaults": { "stage": "runtime" },                                  // 这个文件夹自己设的
      "effective": { "stage": "runtime", "from": { "stage": "assets" } },  // 继承之后生效的，每一项来自哪个文件夹
      "count": 477 }                                                       // 里面的资产数，含子文件夹
  ],
  "ignore": { "builtin": [".bowerbird/", "*.bmeta", "…"], "rules": ["*.bak"] }   // 内置的，与 .bbignore 里的
}
```

- `folders` 只列自己设了默认值、或写了备注的文件夹；没列出的文件夹沿用最近一个列出的上级。根文件夹的 `path` 是空字符串。
- 备注是 `_folder.bmeta` 的 `description`：团队用它写这个文件夹是放什么的。

**文件夹默认值**

`POST /folders/defaults`，请求 `{ path, set?, applyToExisting?, only?, dryRun? }`（ADR-091）：

| 字段 | 说明 |
|------|------|
| `path` | 资产库内的文件夹，空字符串是根 |
| `set` | 这个文件夹自己应该设的默认值：`stage`、`review`、`tags`。没写的项保持原样；`null` 表示这一项不设，向上继承 |
| `applyToExisting` | 把里面已有的资产（含子文件夹）也改成默认值 |
| `only` | 套用时只套用这几项：`stage`、`review`、`tags`；不给时三项都套用 |
| `dryRun` | 只比较不写入，文件夹设置和资产都不动 |

- `set` 与 `applyToExisting` 都没有时就是读。
- 套用的规则：
  - 每个资产按它自己所在文件夹生效的默认值；子文件夹另设了默认值的，按子文件夹的。
  - 阶段改成默认值；默认标签只加不减；默认值是免审时，只给从来没有人给过结论的资产记免审，通过与打回的不动（结论是对旧内容给的、现在在等复审的也不动）；默认值是待审时去掉免审。
  - 没有任何文件夹设过的项不套用。资产库的 `defaultStage` 不算文件夹默认值。
  - 范围含附属文件与包式资产；文件不见了的资产跳过。
- 套用走与 `apply` 同一个比较：只写有差别的部分，重跑不多写，改了的资产记最后修改者（`changes` 列得出来）。只被看见的文件因此得到元数据文件。
- 回答：

  ```jsonc
  {
    "path": "assets", "dryRun": true,
    "defaults": { "stage": "runtime" },                    // 这个文件夹自己设的；没有时 null
    "effective": { "stage": "runtime", "from": { "stage": "assets" } },
    "libraryStage": "production",
    "changes": [{ "field": "stage", "before": null, "after": "runtime" }],   // 文件夹自己的默认值改了什么
    "assets": 477,                                          // 里面的资产数，含子文件夹与附属文件
    "differing": 462,                                       // 其中阶段和所在文件夹默认值不同的，按这次调用之后算
    "existing": {                                           // 只有 applyToExisting 时有
      "total": 477, "changed": 462, "failed": 0,
      "results": [{ "id": "<GUID>", "path": "assets/ui/a.png",
                    "changes": [{ "field": "stage", "before": "production", "after": "runtime" }] }]
    }
  }
  ```

  `existing.results` 只列会改或改了的资产与失败的资产，带每处改之前的值。一个失败不影响其他。
- 设默认值本身不动已有的资产（ADR-074）；要改已有的，必须明确给出 `applyToExisting`。
- 命令行与 MCP 的 `folder` 能力就是这个接口：`clear` 列出的项按 `null` 发出；`path` 写 `.` 表示资产库根，也可以写这台电脑上资产库里的文件夹路径。
- 网页检查器里文件夹默认值的「套用到已有文件」由外壳提供，按同样的规则改；原来的 `PATCH /folders` 不变。

**自查**

`GET /folders/differing?path=&assetId=&limit=` 回答哪些资产的阶段和所在文件夹的默认值不同（ADR-092）：

```jsonc
{
  "total": 462,
  "groups": [
    { "from": "assets", "stage": "runtime",          // 默认值是哪个文件夹设的，是什么
      "count": 462, "stages": { "production": 460, "reference": 2 },
      "assets": [{ "id": "<GUID>", "path": "assets/ui/a.png", "stage": "production" }] }   // 每组最多 limit 个，默认 20
  ],
  "truncated": true
}
```

- 这是提示，不是完整性问题：问的时候才从索引里算，不存、不发事件、不改资产的问题标记与计数，也不影响任何写入。
- 只看文件夹设过的默认阶段；没有文件夹设过时没有可比的。只比阶段。文件不见了的资产不算。
- 没有「忽略」。有意的例外会一直列在这里；想让它们不出现，放进一个另设默认值的子文件夹。
- `health` 在问题列表后面附上这一段，并写明下一步：先用 `folder` 加 `applyToExisting`、`dryRun` 看会改什么，再去掉 `dryRun`；同时写明这样会把有意不同的也改掉，只改其中几个用 `apply` 逐个写阶段。给了 `type`、或 `level` 里不含 `info` 时不附。

### 安全

内核不做登录与权限。细则见 ADR-049。

- **默认只监听本机**：服务默认绑定 `127.0.0.1`，端口 `7420`。
- **局域网访问需要显式打开**：启动时指定 `--host 0.0.0.0`，或在本机配置里改监听地址，才会接受其他电脑的连接。
- **没有访问控制插件时不做访问限制**：其他电脑上能用的功能与本机相同，包括修改设置与安装插件；只有下面的本机动作限本机。
- **风险**：局域网里任何能访问该端口的人都能读写资产库，也能在那台电脑上安装插件、运行程序。打开局域网访问时，启动输出与界面都给出这条提醒。
- **登录由插件提供**：
  - 账号、密码、邮箱验证都放在访问控制插件里，内核不做；
  - 内核在 `/api/v1/` 下除健康检查外的每个请求进入时询问访问控制插件，插件可以拒绝（`forbidden`），识别出的名字作为执行者；
  - 带 `{library}` 的接口只问这个库的插件，全局接口问所有可用库的插件，任一拒绝即拒绝；
  - 第一期没有带这样的插件。
- **不得直接暴露到公网**：确有需要的使用者应在前面放置带鉴权的反向代理。这一点写入使用文档。
  - 只监听本机时，反向代理要把主机头改回本机地址，或把对外地址加进 `allowedOrigins`；
  - 经反向代理转发的请求不算本机。
- **校验主机头**，防止 DNS 重绑定：
  - 接受 `localhost`、回环地址与允许列表里的主机名；
  - 监听非回环地址时，另外接受 IP 字面量与本机的名字；
  - 其余返回 `forbidden`。
- **校验来源头**：
  - 同源与不带来源头的请求放行；
  - 本机配置 `allowedOrigins` 里的来源可以跨域访问（不带凭据）；
  - 其余拒绝，防止恶意网页借用户浏览器访问本机服务。
- **外壳页面的内容安全策略**：脚本、插件网页模块、图片、媒体、请求、框架只能来自本服务、`data:` 与 `blob:`。插件查看器因此无法让浏览器去请求资产文件里写着的外部地址。
- **命令打开的浏览器照常执行页面的内容安全策略**（ADR-127）：`bb render`、`bb build` 不让浏览器绕开策略，外壳的策略和建模沙箱的断网都靠它。
- **模型源只在浏览器的沙箱里运行**（ADR-122、ADR-126）：建模插件的沙箱页面是一个不带同源权限的框架，响应头里的策略不许任何网络请求；源在框架里的 Worker 里跑，运行前先自检断网，没生效就不运行（`sandbox-unsafe`）。服务进程不运行源。见 [`modeling-plugin.md`](modeling-plugin.md)「运行」。
- **HTML 资产隔离**（ADR-043）：
  - 网页原型类资产在 `sandbox="allow-scripts"`（不带同源权限）的框架里运行，来源是不透明的，调不到 Bowerbird 的接口；
  - 只有包内文件端点对这类框架加载自己的子资源放行；
  - 资产文件中会执行的类型另带 `Content-Security-Policy: sandbox allow-scripts`，所有文件响应带 `X-Content-Type-Options: nosniff`。
- **本机动作只在本机出现**：用默认程序打开源文件、在文件夹中显示（资产与资产库）、导出到目录，都在服务所在的那台电脑上执行。
  - 本机请求指对端是回环地址、且没有经过反向代理转发（不带 `X-Forwarded-For`、`Forwarded`、`X-Real-IP`）；
  - 从其他电脑打开页面时，界面把打开与显示换成「下载源文件」，导出只能下载压缩包；其他电脑发来的这些请求返回 `not_local`；
  - 这是为了好用，不是访问限制。
- **删除可恢复**：所有删除都先进回收站。

执行者字段只用于留痕，不构成任何访问控制。

## 待解决

- 是否需要一个只读模式的启动参数，供只想让同事浏览而不允许修改的场景使用，待定。现在只有由更新版本写过的资产库会以只读打开。
- 导出到游戏引擎工程时的目录映射规则，留给后续的引擎对接插件。

## 相关

- 查询模型：[`search.md`](search.md)。
- 关系与出处的语义：[`data-model.md`](data-model.md)。
- 复制与删除的行为：[`sync-and-integrity.md`](sync-and-integrity.md)。
- 创建方式、动作、访问控制与插件自己的接口：[`plugin-system.md`](plugin-system.md)。
- 决策：ADR-009、ADR-011、ADR-016、ADR-018、ADR-019、ADR-020、ADR-023、ADR-024、ADR-025、ADR-026、ADR-029、ADR-036、ADR-038、ADR-042、ADR-043、ADR-047、ADR-048、ADR-049、ADR-050、ADR-052、ADR-061、ADR-067、ADR-068、ADR-069、ADR-070、ADR-071、ADR-072、ADR-073、ADR-074、ADR-077、ADR-090、ADR-091、ADR-092、ADR-100、ADR-101、ADR-102、ADR-103、ADR-122、ADR-123、ADR-127、ADR-129。

## 废弃资产（ADR-132）

下列相对路径均以 `/api/v1/libraries/{库}` 为前缀。[废弃](discard.md)只影响默认查询范围，按标识打开、追溯和导出依赖仍能读到资产。

- `POST /search` 的 `filter.discarded` 取 `exclude`（默认）、`only` 或 `include`。`is:discarded` 等价于 `only`，`filter.ids` 点名可越过默认排除条件。搜索摘要和 `GET /assets/{id}/lineage` 的每个节点都带布尔值 `discarded`，追溯返回完整链路。`GET /assets/{id}` 的同名字段为 `{ by, at, note? }` 或 `null`。
- 库信息的 `counts.discarded` 和 `GET /views` 中名为 `discarded` 的内置视图的 `count` 都包含废弃的附属文件。`GET /issues` 返回隐藏的问题条数 `hiddenDiscarded`，带 `includeDiscarded=true` 可显示这些问题。按 `assetId` 点名时不隐藏。按类型调用 `POST /issues/resolve` 默认只处理可见项，传 `includeDiscarded: true` 可包含废弃资产的问题。命令行的 `bb health` 和 `bb resolve --type …` 都支持 `--include-discarded`。
- `POST /assets/apply`、`bb apply` 和 `bb_apply` 的条目用 `discarded: true` 标记、`false` 取消、`{ "note": "改用另一稿" }` 标记并写备注。`true` 保留已有备注。结果改变时更新 `modified`，发出带 `fields: ["discarded"]` 的 `asset.updated`。重复提交不改时间和执行者。
- `POST /discarded/clean` 接受 `{ ids?: Guid[], dryRun?: boolean, force?: boolean }`。省略 `ids` 清理全部废弃资产，空数组不清理。两个开关默认关闭。响应含 `dryRun`、移入数 `trashed`、新增来源线数 `rewired`、跳过数 `skipped`、跳过明细 `reasons` 与回收批次 `batch`。每项明细含 `id`、`path`、`reason`（被使用 `in_use`、改接成环 `cycle`、下游停放 `parked`） 和使用方数组 `usedBy`，使用方含 `id`、`path`、`type` 和可选的 `slot`。预演或没有移入时 `batch` 为 `null`。命令行用 `bb rm --discarded <资产… | --all> [--dry-run] [--force]`。
- `bb_search` 默认排除废弃资产，`bb_get`、`bb_trace` 和摘要标明已废弃。MCP 不提供清理或删除工具。
