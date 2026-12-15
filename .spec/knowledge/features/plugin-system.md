---
name: plugin-system
description: 插件系统——插件包结构、清单字段、生命周期、十二类扩展点的接口、安装更新、版本兼容与信任模型；写插件或改扩展点接口时查
metadata:
  type: doc
  status: 已交付
---

# 插件系统

Bowerbird 的内核不认识任何文件格式、AI 服务或版本控制系统，这些能力全部由插件提供。插件系统规定一个插件长什么样、能往哪些地方扩展、如何被加载。

## 背景 / 目标

- 增加一种格式的支持，只需要安装一个插件，不改内核、不升级内核。
- 使用者可以写自己的插件来承载团队规范。
- 内置插件用的接口和第三方插件完全一样，以此保证接口确实够用。
- 插件可以创建资产，但写入资产库只有内核这一条路。
- 插件出错不能拖垮服务。

## 设计

### 插件的构成

一个插件是一个 npm 包，由三部分组成，后两者都可选：

| 部分 | 运行位置 | 作用 |
|------|----------|------|
| 清单 | — | 声明标识、版本、提供哪些扩展点、处理哪些后缀、需要哪些设置 |
| 服务端部分 | Node.js 进程内 | 识别、提取信息、生成缩略图、搜索、校验、创建资产、调用外部工具、提供自己的接口 |
| 网页部分 | 浏览器 | 查看器、对比视图、渲染函数、界面面板 |

### 清单

清单写在 `package.json` 的 `bowerbird` 字段里，结构定义在 `packages/schema` 的 `manifest.ts`：

```jsonc
{
  "name": "@bowerbird/plugin-model",
  "version": "1.0.0",
  "bowerbird": {
    "id": "bowerbird.model",              // 全局唯一的插件标识，小写字母、数字、点、下划线、连字符
    "displayName": "3D 模型",
    "description": "GLB、glTF、FBX 的查看与对照",   // 可选
    "apiVersion": 1,                      // 所用的插件接口版本
    "server": "./dist/server.js",         // 服务端入口，可选
    "web": "./dist/web.js",               // 网页入口，可选
    "contributes": {
      "formats": [
        {
          "id": "model",
          "displayName": "3D 模型",
          "extensions": [".glb", ".gltf", ".fbx"],
          "priority": 100,
          "thumbnail": "browser"          // server / browser / none
        }
      ],
      "validators": [{ "id": "size-vs-design" }],   // 运行时登记的扩展点在这里声明标识
      "relationTypes": [],                // 每项 { id, name, inverseName, tracksVersion }
      "settings": {                       // JSON Schema，描述本插件的设置项
        "type": "object",
        "properties": {
          "defaultEnvironment": {         // 查看器默认使用的环境
            "type": "string",
            "scope": "library"            // 随资产库走
          },
          "maxPixelRatio": {              // 渲染时的像素比上限
            "type": "number",
            "scope": "machine"            // 只在本机；不写 scope 时也是 machine
          }
        }
      }
    },
    "extensionPoints": [                  // 可选：本插件定义的扩展点，别的插件往里贡献（ADR-116）
      { "id": "components", "description": "场景物体上的组件类型" }   // id：小写字母、数字、连字符
    ],
    "reads": {                            // 可选：声明只读别的插件的资产库设置（ADR-116）
      "settings": ["bowerbird.model"]     // 插件标识的列表
    },
    "requires": {
      "tools": []                         // 依赖的外部命令行工具，缺失时给出提示
    },
    "rateLimit": 60,                      // 可选：调用外部服务的任务每分钟上限
    "sourceLocale": "zh-CN",              // 可选：插件自己的文字用什么语言写，默认简体中文
    "l10n": {                             // 可选：交给外壳显示的文字的译文，语言 → 原文 → 译文（ADR-062）
      "en": { "Spine 动画": "Spine animation", "生成中 {pct}%": "Generating {pct}%" },
      "ja": { "Spine 动画": "Spine アニメーション" }
    }
  }
}
```

| 清单字段 | 类型 | 含义 |
| --- | --- | --- |
| `optionalBuiltin` | 可选布尔值 | 内置插件可按库启停。版本快照默认启用，其他可选内置插件默认关闭。 |
| `experimental` | 可选布尔值 | 为真时随 `PluginInfo.experimental` 返回，设置页与命令行在名字旁标出「试验」。不影响加载、默认启用状态或兼容性（ADR-141）。 |

- `contributes` 里出现哪个键，就表示插件提供了哪类扩展点：
  - 格式写全声明（后缀、优先级、缩略图在哪生成）；
  - 搜索、富化、入库来源、创建、校验、模板、动作、访问控制写成 `[{ "id": … }]`；
  - 版本存储写 `{ id, displayName, ignore? }`；
  - 往别的插件定义的扩展点里加东西，键写 `"<定义者标识>:<扩展点>"`，值是对象数组，见下文「插件自定义的扩展点」。
- `extensionPoints`（可选）：本插件定义的扩展点，每项 `{ id, description? }`，`id` 只用小写字母、数字、连字符。
- `reads`（可选）：`reads.settings` 是插件标识的列表，声明本插件要只读这些插件的资产库设置；没声明就读不到。
- 内核只根据清单决定加载什么，不扫描代码。运行时登记的实现只对格式核对清单。

**设置项存放在哪**：每个设置项用 `scope` 标明。`library` 随资产库走，写进资产库设置；`machine` 只在本机，写进本机配置。缺省为 `machine`。访问凭据一类的设置应当声明为 `machine`，不写入资产库。写入前按声明检查类型、枚举值和数字上下限，任一项不合要求就整次拒绝；读取不合要求的旧值时使用默认值。

**多种语言**（ADR-061、ADR-062）：
- 插件网页部分自己的文字用插件开发包的 `defineMessages` / `useMessages` 写，中文必有，其他语言可选，缺的按当前语言 → 英文 → 中文回退。
- 插件交给外壳显示的文字，翻译写在清单的 `l10n` 里，按原文查：清单里的名字、说明、设置项标题与下拉选项名（JSON Schema 的 `enumNames`），以及 `activate` 里登记的创建方式与动作的名字、参数表单、输入角色、界面插槽标题、纯字符串任务消息。
  - 原文里可以带 `{name}` 占位符，匹配会变的消息。英文译文可用 `{n} {n|file|files}` 表示数量和名词，数量为 1 时取第一种形式，其余数量（含 0）取第二种形式。
  - 内核只把 `l10n` 与 `sourceLocale` 原样带到 `PluginInfo` 上，由外壳按当前语言显示。
- 服务端写下、外壳显示的文字（网格角标、校验说明）由插件的网页部分按语言说出来，见下文「网页接口」的 `formatBadge` 与 `validators`。

**只写设置**：设置项加 `"writeOnly": true`（例如密钥）时，接口读出只给占位 `{ "set": true }`，写入时收到这个占位或省略就保留原值，给 `null` 清空（ADR-049）。设置页据此只显示「已设置」，不回显内容。

### 交回带各语言的任务消息（ADR-136）

创建进度、动作结果和失败原因可以用 `LocalizedMessage`。其中 `source` 是原文，`sourceLocale` 缺省为 `zh-CN`，`translations` 按语言存放已经填好参数的句子。显示时用 `@bowerbird/schema` 的 `localizeMessage(message, locale)`，按当前语言、英文、中文依次查找，遇到原文语言就用原文。任务的 `message` 和 `error` 仍是字符串，对应的多语言字段是可选的 `messageI18n` 和 `errorI18n`。

服务端从 `@bowerbird/plugin-sdk` 引入 `jobMessage` 和 `LocalizedError`。创建方式把消息传给 `job.progress`，动作把消息放在 `ActionResult.message`。失败时抛出的 `LocalizedError` 在 `message` 里保留原文，在 `errorI18n` 里保留整条消息。

```ts
job.progress(0.5, jobMessage(`已处理 ${n} 项`, { en: `Processed ${n} items` }))
if (failed) throw new LocalizedError(jobMessage('读取失败', { en: 'Read failed' }))
```

服务端也可用中文模板配英文词典。每份词典单独一个文件，导出 `en` 和绑定后的 `msg`。使用处按名字从该文件引入 `msg`。仓库的 `tests/contract/message-dictionaries.test.ts` 检查内置插件的缺词、过期键、占位符集合和直接从 schema 引入的裸标签。

```ts
// messages.ts
import { createMessageTag } from '@bowerbird/schema'
export const en = { '已处理 {0} 项': 'Processed {0} items', '读取失败：{0}': 'Read failed: {0}' }
export const msg = createMessageTag(en)
```

```ts
// server.ts
import { materializeMessage } from '@bowerbird/schema'
import { LocalizedError } from '@bowerbird/plugin-sdk'
import { msg } from './messages.js'

job.progress(v, materializeMessage(msg`已处理 ${n} 项`))
if (failed) throw new LocalizedError(materializeMessage(msg`读取失败：${path}`))
```

插值从 `{0}` 起编号，英文可以调序。只有插值的 `` msg`${x}` `` 的键是 `{0}`。静态文字里的每个 `{` 在词典两侧写作 `{{`，例如字面量 `{0}` 写作 `{{0}`。数组先用 schema 的 `joinMessages(items, separator)` 拼好再插入，默认用换行分隔。

嵌套模板只要有一层缺英文，整句就用中文。日、韩请求回落到英文模板时，内层成品消息也按英文选取。成品消息没有可用译文就用原文，外部字符串和普通错误也原样保留，都不会让整句切换语言。

`LocalizedMessage` 严格校验，只接受 `source`、可选的 `sourceLocale` 和 `translations`，语言限 `zh-CN`、`en`、`ja`、`ko`。单句最多 16,384 个 UTF-16 码元，含前缀的编码记录最多 65,536 个。多余字段、未知语言或超限都会使整条多语言消息无效。渲染结果、任务信息和问题详情接收时会忽略无效的可选多语言字段，保留原字符串。

网页端从 `@bowerbird/plugin-sdk/web` 引入 `localizedMessage`。它使用插件的 `defineMessages` 词典，一次生成所有界面语言的句子，无须读取或切换渲染页面的语言。渲染失败时，插件把整条消息挂在错误的 `errorI18n` 上，另用 `retryable` 说明重试是否有用。

```ts
const errorI18n = localizedMessage(messages, 'cannotPlayCodec', { codec })
throw Object.assign(new Error(errorI18n.source), { errorI18n, retryable: false })
```

插件也可以继续传字符串或抛普通的 `Error`。试运行预览等机器数据直接传原来的 JSON 字符串，插件无须处理存储编码。

### 扩展点一览

| 扩展点 | 清单键 | 作用 | 第一期是否有内置实现 |
|--------|--------|------|----------------------|
| 格式 | `formats` | 识别文件、提取信息、缩略图、摘要、查看器、对比视图 | 有：图片、视频、音频、模型（GLB、glTF、FBX）、文档 |
| 搜索 | `searchProviders` | 把查询词变成带分数的资产列表 | 有：关键词 |
| 富化 | `enrichers` | 入库时自动补充标签、描述、向量 | 无 |
| 入库来源 | `sources` | 从外部把资产送进库 | 无；网页上传与接口推送属于内核 |
| 创建 | `creators` | 由人或 Agent 发起一次创建，产出登记为资产 | 无 |
| 校验 | `validators` | 按规则检查资产并给出结论 | 有：模型插件带一条尺寸对照 |
| 模板 | `templates` | 规定某类设计对象应有的字段与关联资产 | 无 |
| 动作 | `actions` | 对选中的资产执行操作 | 无 |
| 界面 | `ui` | 向外壳的插槽添加面板、页签、按钮、页面 | 随格式插件提供 |
| 版本存储 | `versionStore` | 保存与读取旧版本内容 | 无 |
| 关系类型 | `relationTypes` | 登记新的关系类型 | 无 |
| 访问控制 | `auth` | 在每个请求进入时识别是谁，并决定是否放行 | 无；内核已在每个接口请求上调用 |

可选内置插件（随主包分发、默认关闭、按资产库启用，见下文「第二期扩展」）另外带一些内置实现：生成插件 `bowerbird.gen-image`、`bowerbird.gen-model` 的创建方式；建模插件 `bowerbird.modeling` 的格式（模型源）、创建方式（粗模）与校验（四视图一致性），见 [`modeling-plugin.md`](modeling-plugin.md)。

入库来源、动作与创建都能让新资产进库，分工不同：入库来源是常驻运行的；动作是对选中的资产执行操作；创建是使用者发起的一次创建，不需要先选中什么。

### 插件自定义的扩展点

上表是内核固定的扩展点。插件还能定义自己的扩展点，让别的插件往里加东西，像引擎的包往引擎里加组件（ADR-116）。内核只当传话的，不知道这些扩展点是干什么的，也不引用哪个具体插件。

- **定义**：在清单的 `extensionPoints` 里写 `{ id, description? }`；完整的扩展点名是 `<插件标识>:<id>`，例如 `bowerbird.scene:components`。
- **贡献**：别的插件（也包括定义者自己）在 `contributes` 里用这个完整名做键，值是对象数组。内核不看对象里写了什么，格式由定义者自己规定和校验。键里的插件标识部分必须是合法的插件标识、扩展点部分必须符合 `extensionPoints[].id` 的写法，不符合的键照旧被忽略。
- **没有依赖**：定义者没启用，或没声明这个扩展点时，别人的贡献不生效，只在调试日志里记一条，不报错，也不影响贡献者自己的启用。所以这不是插件依赖，没有启用顺序，也没有「被依赖的不能停用」。
- **谁来读**：定义者在服务端用 `ctx.contributions(point)`，在网页用 `shell.contributions(point)`（清单里的贡献）与 `shell.webContributions(point)`（网页模块里的贡献）；两边都按插件标识排序，返回 `{ plugin, items }[]`，含定义者自己的。服务端的每一项还带 `root`：贡献者的插件包文件夹（绝对路径，只读），贡献里写的相对文件路径从这里读，定义者要检查路径落在这个文件夹里面。
- **声明读别的插件的设置**：另一件通用能力。插件在清单的 `reads.settings` 里列出要读的插件，才能用 `ctx.settingsOf(插件标识)` 或 `shell.settingsOf(库, 插件标识)` 读到那个插件的资产库范围设置（没写的用它清单里的默认值）。读到的是一份冻结的副本，里面的数组和对象也一并冻结，改不了；本机范围的设置（凭据一类）读不到；没声明就抛错。
- **插件页**：每个插件一行多显示它定义的扩展点、它往别人扩展点里加了什么（「→ bowerbird.scene:components · 2 项」）和「读取：某插件 的设置」。
- **例：场景的组件 `bowerbird.scene:components`**（格式由场景插件规定，详见 [`scene-plugin.md`](scene-plugin.md)「组件扩展点」）：
  - 清单里每项是一个组件声明 `{ id, displayName, icon, fields, animatable, requires? }`。`fields` 写 JSON Schema 对象，或贡献者插件文件夹里 schema 文件的相对路径；`animatable` 写能打关键帧的字段名数组、`{ 字段: 类型 }` 或 `"lookdev-path"`。场景文件里写成 `<贡献者标识>:<id>`。服务端照这些声明检查场景文件；网页也读同样的声明，用来检查、命名、画图标，不过网页读不到文件，`fields` 是路径时这个组件的值在网页上不检查，交给服务端检查。
  - 网页模块里（可选）每项是 `{ type, Inspector?, gizmo? }`，类型 `SceneComponentView` 由场景插件网页端导出（`plugins/scene/src/web/components.ts`）。`type` 写 `<插件标识>:<类型>`，只写类型时算贡献者自己的。`Inspector` 是 React 组件，细节面板用它代替按声明生成的字段，拿到 `{ type, path, values, driven(field), keyAt(field) }`，`values` 是当前时刻的值；这一期只读，它出错时那一栏换成一句提示，别的栏照常。`gizmo(fields)` 按当前时刻的值返回辅助图形：`point`、`line`、`box`、`sphere`、`arrow`、`text`。坐标是带这个组件的物体自己的局部坐标，用场景的坐标系，可以带 `color`（`#RRGGBB`）。场景查看器用自己的 three.js 把它们画在画面上层，选中的物体换高亮色；缩略图和出图不画这些图形。内置的五种组件这两样都不用。

### 服务端接口

以下用 TypeScript 摘录主要接口，完整定义以 `@bowerbird/plugin-sdk` 的 `server.ts` 为准。

**插件入口**

```ts
export interface ServerPlugin {
  activate(ctx: PluginContext): Promise<void> | void
  deactivate?(): Promise<void> | void
}
```

**上下文**：插件访问内核的唯一途径。

```ts
export interface PluginContext {
  readonly pluginId: string
  readonly pluginVersion: string
  readonly library: LibraryReader        // 只读查询资产、关系、出处
  readonly cache: CacheWriter            // 写入本插件产生的缓存文件
  readonly settings: SettingsReader      // 读取本插件的设置
  /** 各插件对「本插件定义的扩展点」的贡献，按插件标识排序，含自己的；点名不是自己在 extensionPoints 里声明的就抛错 */
  contributions(point: string): Array<{ plugin: string; items: unknown[]; root: string }>   // root：贡献者的插件文件夹，只读
  /** 只读另一个插件的资产库范围设置，没写的用它清单里的默认值，返回冻结对象；没在 reads.settings 里声明就抛错 */
  settingsOf(pluginId: string): Readonly<Record<string, unknown>>
  readonly log: Logger
  readonly dataDir: string               // 本机的插件数据目录：~/.bowerbird/libraries/<库>/plugins/<插件标识>/（ADR-028）
  readonly tmpDir: string                // 本机的插件临时目录：~/.bowerbird/tmp/<插件标识>/
  readonly events: {
    /** 订阅改动通知：哪个资产改了什么。接口已定，内核还不发 */
    on(event: 'asset.changed', handler: (change: AssetChange) => void): () => void
  }
  exec(tool: string, args: string[], opts?: ExecOptions): Promise<ExecResult>   // 调用外部工具
  register: {
    format(impl: FormatHandler): void
    searchProvider(impl: SearchProvider): void
    enricher(impl: Enricher): void
    source(impl: Source): void
    creator(impl: Creator): void
    validator(impl: Validator): void
    template(impl: Template): void
    action(impl: Action): void
    versionStore(impl: VersionStore): void
    auth(impl: AuthProvider): void
    route(impl: Route): void             // 本插件自己的服务端接口
  }
}
```

- 插件不能直接写元数据文件，也不能直接往资产库里写文件。需要修改资产信息时，通过各扩展点的返回值交给内核落盘；需要新增资产时，把登记结构交给内核。
- `dataDir` 与 `tmpDir` 都在本机、不进资产库，可以随时删掉重建。关键词搜索插件的全文索引就放在 `dataDir` 里。

**登记结构**：插件让新资产进库的唯一通道。入库来源、动作、创建三类扩展点都用它，字段与 `POST /assets` 的请求相同，见 [`api-and-agent.md`](api-and-agent.md)。

```ts
export interface RegisterRequest {
  file: FileInput                    // 文件内容，或资产库内已存在的路径
  folder?: string                    // 目标文件夹
  stage?: Stage                      // 物料阶段；缺省取文件夹的默认值
  tags?: string[]
  description?: string
  relations?: RelationInput[]        // 来源、参考、引用、归属；来源与参考可带 role
  provenance?: ProvenanceInput       // 出处：方式、工具、提示词、参数、批次号、备注
  views?: ViewGrid                   // 四视图的格子信息
  review?: 'pending' | 'exempt'
  onConflict?: 'replace' | 'keep-both' | 'skip'   // 目标位置已有同名文件时的处理
}
```

内核收到登记结构后完成其余的事：落盘、把这个产出想要的信息与现在的比较后写进它的元数据文件（ADR-068）、建来源关系并记下输入当时的内容指纹、送入处理管线。

- 每个产出的出处写在它自己的元数据文件里（ADR-070）。`plugin` 一项由内核填上插件标识与版本；执行者记发起的人或 Agent，不记插件。
- 同一次运行的产出，出处里带内核生成的同一个批次号。
- 产出没给出处时，内核用这次运行的出处：创建写 `method = <插件标识>/<创建方式标识>` 与这次的参数，动作写 `method = <插件标识>/<动作标识>`。
- 运行的输入成为每个产出的来源关系，带上输入的角色；产出自己给了来源或参考关系时，不再补。
- 出处与关系的字段见 [`data-model.md`](data-model.md)。

**格式**

```ts
export interface FormatHandler {
  id: string
  /** 读文件头确认是否认领；返回 null 表示不认领 */
  match(file: FileRef): Promise<MatchResult | null>
  /** 提取技术信息、文件里写着的位置名、可检索文本 */
  probe?(asset: AssetFile): Promise<ProbeResult>
  /** 生成网页预览用的转换文件 */
  derive?(asset: AssetFile): Promise<Derivative[]>
  /** 服务端生成缩略图；浏览器渲染的格式不实现此方法 */
  thumbnail?(asset: AssetFile): Promise<ThumbnailSet>
  /** 服务端生成 Agent 摘要的文字部分 */
  summarize?(asset: AssetFile): Promise<SummaryText>
  /** 浏览器渲染的缩略图与摘要图除了文件和它的位置之外还读了什么：资产库里的文件（按路径）与普通的值（例如一项设置） */
  renderInputs?(asset: AssetFile): Promise<RenderInput[]>
}

export interface SummaryText {
  text: string                                      // 原文
  textI18n?: LocalizedMessage                        // 各语言的摘要，source 与 text 相同
}

export type RenderInput = { path: string } | { value: string }

export interface ProbeRelation {
  type: string                                      // 关系类型，例如 'source'（追踪上游版本）或 'uses'
  path: string                                      // 资产库内的规范相对路径（如 'models/boy.glb'）
  role?: string                                     // 可选角色名（如场景成员名）
}

export interface ProbeResult {
  tech: Record<string, number | string | boolean>   // 技术信息
  badge?: string                                    // 网格角标上的文本，例如「2,480 面」「0:03」「1024×1024」
  analysis?: Record<string, unknown>                // 分析结果，结构化数据，只进索引；例如图片的主色
  references?: string[]                             // 文件里写着的位置名，例如模型文件里的贴图文件名
  embedded?: string[]                               // references 里打包在文件内的那些，例如 GLB 里的图片
  relations?: ProbeRelation[]                       // 文件按库内路径声明的关系（如 *.scene.json 指向成员模型的 source，ADR-109）
  text?: string                                     // 可检索的正文
  auxiliary?: boolean                               // 是否为附属文件
  aspect?: number                                   // 提取时就知道的缩略图宽高比
}
```

`summarize` 可以只返回 `{ text }`，也可以用 `materializeMessage` 生成 `textI18n`，返回 `{ text: textI18n.source, textI18n }`。内核一起缓存原文与译文，读取时按调用方的语言选取。更改摘要或补充译文时应更新插件版本，以便重算缓存。

`references` 里的名字只表示「文件里有这样一个位置」，不表示引用的是谁。外部贴图名、`.bin` 文件名，以及打包在文件内的贴图的名字，都按位置名交给内核。位置对应哪个资产，由内核记在元数据文件里带 `slot` 的引用关系上，并以它为准：第一次读到时按文件名自动配上，之后重新提取不覆盖。还没有元数据文件的资产，配对只记在索引里（ADR-074）。`embedded` 里的名字照常配对，没配上时不算「引用的文件未找到」，因为文件里带着自己的一份。规则见 [`pipeline-and-cache.md`](pipeline-and-cache.md)。

`relations`（ADR-109）用于文件自身按资产库内路径引用其他资产（可跨文件夹、并指定关系类型如 `source`）。内核在 `applyProbe` 与 `pairPending` 中按规范路径解析目标并写入带 `slot = path` 的关系；当该关系类型的 `tracksVersion` 为真（如 `source`）时一并记下目标 `toHash`，后续重探不覆盖已记录的 `toHash`，使成员改动后自动触发 `stale-upstream` 提醒，目标稍后到达时自动补链，文件不再引用时自动移除。

浏览器渲染的格式在网页部分实现渲染函数（见下文「网页接口」）。渲染失败时可以抛出带 `retryable` 的错误：`false` 表示重试也没用（例如浏览器解不了这种编码），任务立即失败；不带时按可重试处理（ADR-052）。

`renderInputs`（ADR-075 §11）只对浏览器渲染的格式有用，例如模型插件报出缩略图用的 LookDev 文件、它用到的着色文件与贴图，以及 `thumbnails` 与用到的那份预览设定（`lookdevByFolder` 或 `lookdev`）的值；旧设置 `thumbnailLookdev: true` 按 `thumbnails: preview` 读：
- 内核把文件换成内容指纹，和值一起写进缓存键的一行（格式见 [`pipeline-and-cache.md`](pipeline-and-cache.md)「缓存」）。
- 内核记下哪些资产读了哪些文件；这些文件新建、改了、删了，或这个插件的资产库设置改了，就重算那些资产的这一行，变了就重新排队懒渲染（ADR-025）。
- 没有这个函数的格式，键和以前一样。

**搜索**

```ts
export interface SearchProvider {
  id: string
  /** 资产入索引或更新时调用 */
  index(docs: SearchDoc[]): Promise<void>
  remove(ids: string[]): Promise<void>
  /** candidates 为已通过结构化筛选的资产集合；未提供时表示全库 */
  query(q: string, opts: { candidates?: IdSet; limit: number }): Promise<ScoredHit[]>
  /** 索引重建时清空；清空之后内核把所有资产重新喂给 index() */
  clear?(): Promise<void>
}

export interface ScoredHit {
  id: string
  score: number
  snippet?: { field: string; text: string; ranges: Array<[number, number]> }   // 名字以外的命中片段
}
```

搜索插件换了索引结构时要升版本号：启用的搜索插件这一组（插件@版本）一有变化，内核就把所有资产重新喂一遍（见 [`pipeline-and-cache.md`](pipeline-and-cache.md)「启动时找过期工作」）。

**富化**

```ts
export interface Enricher {
  id: string
  appliesTo(asset: AssetInfo): boolean
  enrich(asset: AssetFile): Promise<{ tags?: string[]; description?: string; vectors?: NamedVector[] }>
}
```

内核现在不保存 `vectors`；语义检索插件要用向量时，在自己的数据目录里存。

**校验**

```ts
export interface Validator {
  id: string
  appliesTo(asset: AssetInfo): boolean
  check(asset: AssetFile): Promise<CheckResult[]>
}

export interface CheckResult {
  rule: string                       // 规则标识
  verdict: 'pass' | 'warn' | 'fail'
  message: string
  values?: Record<string, unknown>   // 实测值，供界面显示
}
```

自动检查的结果只显示，不改变校验状态，通过还是打回由人决定；内置的与插件的检查都一样。常开的内置插件里，自动检查只有模型插件的尺寸对照一条；可选内置的建模插件另带一条四视图一致性（`sheet-consistency`）。命名、贴图边长、面数上限这类合规检查不内置，由团队安装或编写校验插件。

**模板**

```ts
export interface Template {
  id: string
  displayName: string
  /** 判断一个资产是否是本模板描述的设计对象 */
  appliesTo(asset: AssetInfo): boolean
  /** 自定义字段的结构，JSON Schema */
  fields: JsonSchema
  /** 该设计对象应当挂有哪些关联资产 */
  slots: Array<{
    name: string
    relationType: string             // 通常为 belongs
    formats?: string[]
    stage?: Stage
    required: boolean
  }>
}
```

**动作**

```ts
export interface Action {
  id: string
  title: string
  target?: { formats: string[]; title?: string }
  appliesTo(selection: AssetInfo[]): boolean
  params?: JsonSchema
  run(selection: AssetInfo[], params: unknown, ctx: ActionContext): Promise<ActionResult>
}

export interface ActionContext {
  locale?: Locale                    // 发起请求时的界面语言
  target?: AssetInfo                 // 另选的一个目标资产
  actor: string                      // 发起的人或 Agent
  log: Logger
  signal: AbortSignal                // 取消
}

export interface ActionResult {
  assets?: RegisterRequest[]         // 动作产出的新资产，由内核逐个登记
  replace?: Array<{                  // 所选资产或目标资产的新内容，由内核逐个按「替换内容」写回
    id: Guid                         // 必须是这次选中的资产或目标资产
    data: Uint8Array | string        // 字符串按 UTF-8 写
    note?: string | LocalizedMessage // 版本记录的说明，不给用动作名
    ifHash?: string                  // 动作读到的文件内容的哈希（sha256:<hex>），文件已经变了就不写
  }>
  message?: string | LocalizedMessage // 完成时给使用者的一句话
}
```

- 动作的标识对外写成 `<插件标识>:<动作标识>`。
- `GET /actions?ids=…` 按 `appliesTo` 列出适用于所选资产的动作，`POST /actions/{id}/runs` 执行。
- 每次执行是队列里一个 `kind` 为 `action` 的任务，产出共用一个批次号（ADR-052、ADR-070）。动作抛出 `new LocalizedError(message, { retryable: false })` 时，任务标记为失败且不可重试。
- 声明 `target` 的动作在参数表单之前选一次目标，按 `formats` 过滤。`formats` 必须是至少含一个元素的数组，每项都是非空字符串。选择框标题用 `target.title`，省略时用动作标题，两者都按插件清单的翻译表显示。取消选择就结束；完成提示里的「打开」进入目标详情页。
- 动作列表返回目标声明。执行时请求的 `target` 是一个资产 GUID。声明了目标时，内核核对请求带了目标、资产存在且不在回收站、格式在声明范围内，再把它放进 `ctx.target`，原来的选择不变。没声明时忽略请求里的目标。重试时重新核对目标。写回目标前，内核在资产库写锁内按当前索引再核对格式，超出声明范围就不写，写回成功时显示当前路径。
- 每项 `replace` 的 `note` 可以用 `jobMessage(中文, { en })`，内核把各语言存进 `noteI18n`，版本列表按当前语言显示，普通字符串照原文存。
- 动作要改所选资产或目标资产的内容时不自己写文件，把新内容放进 `replace`：内核逐个走「替换内容」——拿资产库的写锁、记在发起动作的人或 Agent 名下、留一条版本记录、发 `asset.updated` 事件（`fields` 含 `content`）、重跑处理流程，GUID 与 `.bmeta` 不变。`id` 既不在所选资产中也不是目标资产的那一项不写并报错，其余照常写；每一项写没写、为什么没写，追加在任务的消息里，有一项没写成任务就记为失败（可重试）。
- 动作的新内容是照它读到的文件算出来的，就在那一项带上 `ifHash`：读到的字节的内容哈希，和索引里的写法一样（`sha256:<64 位小写十六进制>`）。内核拿到写锁以后、写之前，从磁盘重新算一次这个文件的哈希；对不上（动作读完以后文件被人改过，扫描器还没看到也算）这一项就不写，任务消息里写「<路径> 在动作读取以后改过了，没有写；重新运行这个动作」，其余照常写。不带 `ifHash` 不检查，后写的为准。`ifHash` 写法不对的那一项也不写。
- 动作经命令 `bb action` 与 MCP 工具 `bb_action` 出现，不必为插件单独补命令（ADR-071）。

**入库来源**

```ts
export interface Source {
  id: string
  /** 启动来源；通过 ingest 把文件送入资产库 */
  start(ingest: IngestFn): Promise<void>
  stop(): Promise<void>
}

/** 把一个文件交给内核登记，返回登记后的资产 */
export type IngestFn = (request: RegisterRequest) => Promise<AssetInfo>
```

入库来源的接口已经定下，内核现在还不调用 `start`。

**创建**

参数声明里，枚举字段可用 `x-defaults` 按选项为其他字段提供默认值，例如 `kind` 上的 `"x-defaults": { "icon": { "size": "1024x1024", "background": "transparent" } }`。画布表单和插件共用 `@bowerbird/schema` 的 `creatorParams(schema, supplied, locale)`。它先读字段的 `default` 或按语言读取 `x-defaultI18n`，再应用选项预设，最后以显式传入的值为准。预设只影响已声明字段，超出枚举时优先选 `auto`，没有该选项就保留字段默认值。

```ts
export interface Creator {
  id: string
  displayName: string
  /** 参数表单的结构，JSON Schema */
  params: JsonSchema
  /** 接受哪些输入资产 */
  inputs: Array<{
    role: string                     // 角色，例如参考图、蒙版、四视图；写进产出指向这个输入的来源关系的 role
    formats?: string[]               // 可接受的格式
    views?: boolean                  // 只接受四视图（元数据里有视图格子的资产，AssetSummary.hasViews）
    required: boolean
  }>
  /** 不用生成的表单，改为打开插件自己的页面（ui.pages 里的标识） */
  page?: string
  /** 能提前确定时返回带点的产出扩展名，供替换预检使用 */
  outputExtension?(params: unknown): string | undefined
  /** 执行一次创建 */
  run(request: CreateRequest, job: JobContext): Promise<void>
}

export interface CreateRequest {
  locale?: Locale                                    // 发起请求时的界面语言
  params: unknown                                    // 按 params 的结构填写的参数
  inputs: Array<{ role: string; asset: AssetInfo }>  // 发起时选定的输入资产
  folder?: string                                    // 表单里选的文件夹
  actor: string                                      // 发起的人或 Agent
}

export interface JobContext {
  readonly id: string
  /** 报告进度，取 0 到 1，可附一句说明；action 请使用者到插件页面做后续操作（ADR-042） */
  progress(value: number, message?: string | LocalizedMessage, action?: { label: string; page: string; params?: Record<string, string> }): void
  /** 使用者取消时触发，插件应尽快停下 */
  readonly signal: AbortSignal
  /** 交出一个产出，由内核登记为资产 */
  register(output: RegisterRequest): Promise<AssetInfo>
}
```

- 内核不认识任何 AI 服务，也不区分「生图」「生成模型」，只知道这个插件能创建资产。
- 人和 Agent 都能发起。创建方式经接口列出、发起、查询，见 [`api-and-agent.md`](api-and-agent.md)。
- 每次发起是队列里的一个创建任务，不绑定资产，与处理任务出现在同一个任务列表里，见 [`pipeline-and-cache.md`](pipeline-and-cache.md)。
- 创建方式的标识对外写成 `<插件标识>:<创建方式标识>`。
- 一次运行可以登记零个、一个或多个产出。每个产出各写一份出处，共用一个批次号；没有任何产出的运行什么都不写，只留在任务日志里。插件没给出处时，内核写 `method = <插件标识>/<创建方式标识>` 与这次的参数，输入成为来源关系。
- 创建方式经命令 `bb create` 与 MCP 工具 `bb_create` 出现，不必为插件单独补命令（ADR-071）。
- 创建任务失败不自动重试，可以手动重试；取消后为 `cancelled`，之后再 `register` 会被拒绝；服务重启时进行中的记为失败（ADR-052）。
- 没挑中的产出不登记。候选文件放在插件的临时目录 `tmpDir` 里，不进资产库，不跟着同步。通过 `stageCandidates` 暂存的候选由内核管理，详见 [生成管线](generation-pipelines.md)。
- 插件自行管理挑选界面时，`progress()` 带上 `action`，外壳在任务列表、顶栏后台处理与提示条上显示这个按钮，点了打开插件页面；挑中的由插件调用 `register` 登记。
- 直接入库（`auto`）保留插件登记请求中的物料阶段。等待挑选（`pick`）时，内核定稿前去掉插件给的阶段。新资产采用文件夹与资产库默认值，替换保留原阶段（ADR-134）。
- 需要自己界面的创建方式（例如无限画布）用界面扩展点登记页面，页面里调用的是同一个发起接口。
- 插件创作的文件也是普通资产。例如画布插件把画布存成库里的一个文件，并作为格式插件认领它：新建走登记，之后每次保存走替换内容的接口。替换内容后出处原样保留（ADR-074）。
- **默认版本存储**（ADR-135）。可选内置版本插件在清单顶层声明 `optionalBuiltin: true`、`defaultVersionStore: true` 和 `contributes.versionStore`。只要库的 `disabledDefaultPlugins` 没列出它，且没有别的插件成功注册版本存储，就自动启用。外壳按 `PluginInfo.defaultVersionStore` 判断是否自动让位。没有启用的存储时，版本列表与版本存储状态可通过 `defaultStore` 返回默认插件的标识和显示名，供外壳提示重新启用。
- **索引就绪**。`VersionStore.init(library: LibraryInfoLite, indexReady?: Promise<void>)` 收到的 `indexReady` 在首次全库扫描成功且处理完仍在写入的文件后兑现。插件把依赖完整索引的工作放到后台等待，`init` 本身及时返回。版本快照每次用 `LibraryReader.search` 分页检查全部索引，为有 `metaPath` 的普通资产补存当前内容，跳过已经留存的版本。
- **彻底删除**。只有 Bowerbird 从回收站彻底删除资产、清空回收站或清理到期项时，内核才调用当前版本存储的 `forget?(assetIds: Guid[]): Promise<void>`。整批处理完后，内核只通知已成功删除且在库里和回收站里都不再有资产记录的标识，每个标识只传一次。插件失败只记警告，删除仍然生效。只读其他系统历史的插件可以省略这个方法。
- **快照保留**。版本快照按通知删除历史。手动清理通过索引确认可以裁剪哪些资产。多机同步时，未同步到本机的资产保留全部历史，直接在 Bowerbird 之外删除的资产也会留下历史。自动和手动回收都只删除本机 `released.log` 记过、距最近一次放掉已超过一天且当前没有历史引用的内容文件。
- **覆盖保护**。内核在写锁内调用 `VersionStore.beforeOverwrite?(file: { path: string; assetId: Guid; hash: Hash }): Promise<void>`。传入的指纹可能滞后，插件按实际文件内容保存并登记历史。文件已经不在时直接放行，仍在但读不出来时取消覆盖。`VersionStoreStatus.protectsOverwrite?: boolean` 为真表示提供这种保证。提交部分失败时抛出带 `failedPaths: string[]` 的错误，内核只重交这些路径。详见 [版本管理](versioning.md)。
- **第二期扩展（ADR-104 ~ ADR-107）**：插件清单支持 `optionalBuiltin: true`（随主包分发但默认关闭、可按库启停，如 `bowerbird.gen-image`、`bowerbird.gen-model`、`bowerbird.modeling`）；`ServerPlugin` 支持可选 `diagnose()` 返回分步环境诊断；`Creator` 支持 `ioRoutes` 与 `getParams(query)` 动态参数 Schema（画布发生成请求时只带这份表单里声明的参数，ADR-112）；`CreateRequest` 支持 `delivery`（`auto` / `pick`）、`replaceAssetId` 与 `dryRun`；`JobContext` 支持 `stageCandidates`、`saveCheckpoint` 与 `replaceAsset`；详见 [`generation-pipelines.md`](generation-pipelines.md)。

**访问控制**

```ts
export interface AuthProvider {
  id: string
  /** 每个请求进入时调用：识别是谁，并决定是否放行 */
  check(request: IncomingRequest): Promise<AuthDecision>
}

export interface IncomingRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  remoteAddress: string
  isLocal: boolean                   // 对端是回环地址且没有经过反向代理转发
}

export interface AuthDecision {
  allow: boolean
  actor?: string                     // 识别出的名字，作为执行者，例如 user:lin
  status?: number                    // 拒绝时的 HTTP 状态，默认 403
  message?: string                   // 拒绝时的说明
}
```

账号、密码、邮箱验证这类登录能力都放在访问控制插件里，内核不做。第一期没有带这样的插件；没有访问控制插件时所有请求都放行，执行者取自请求头。

**访问控制门**（ADR-049）：
- 内核对 `/api/v1/` 下除健康检查与预检之外的每个请求调用 `check`，外壳的静态页面不过门。
- 带 `{library}` 的接口只问这个库启用的访问控制插件。
- 全局接口（含插件自己的接口与网页模块）问所有可用资产库的访问控制插件，任一拒绝即拒绝。`?library=` 不能用来挑选把关的插件。
- 拒绝时返回错误码 `forbidden`，状态取插件给的值。插件抛出异常时请求失败，不放行。
- 第一个给出 `actor` 的插件决定执行者。

**插件自己的接口**

```ts
export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string                       // 相对于 /plugins/{插件标识}/
  handler(request: RouteRequest): Promise<RouteResponse>
}
```

插件用 `register.route` 登记自己的服务端接口，例如按区域取大图的像素。
- 这些接口统一挂在 `/api/v1/plugins/{插件标识}/` 前缀下，与内核的接口由同一个服务提供，受同样的请求来源校验与访问控制。
- 路径可以带 `:名字` 参数。处理函数拿到请求的参数、查询、请求头、请求体、执行者、是否本机，以及所选资产库的只读接口。
- 内核在这个前缀下已有的路径（`web`、`settings`、`update`、`enable`、`disable`）不能被插件占用。
- 插件网页模块用到的其他文件（例如解码器），也经这个前缀取得。

**改动通知**：`ctx.events.on` 让插件订阅「哪个资产改了什么」。内核自己不记改动历史；需要「谁改了什么」「当时的关系是什么样」的团队，由插件订阅这类通知并自行保存。通知的结构 `AssetChange` 已定（资产、改了哪些字段、执行者、时间，可带改动前后的值），内核还不发。

**版本存储**：见 [`versioning.md`](versioning.md)。

### 网页接口

网页部分是一个 ES 模块，默认导出下面的结构，完整定义以 `@bowerbird/plugin-sdk/web` 的 `types.ts` 为准：

```ts
export interface WebPlugin {
  formats?: Record<string, FormatView>
  ui?: UiContributions
  /** 给模型查看器的 LookDev 预设与部件（ADR-075 §8），见下文 */
  lookdev?: LookdevContribution
  /** 往别的插件定义的扩展点里加网页侧的东西，键 "<定义者标识>:<扩展点>"（例如组件的检查器面板）；定义者没启用或没声明时忽略 */
  contributes?: Record<string, unknown[]>
  /** 按校验器标识：把服务端写下的检查项名称与说明按界面语言说出来；没有或返回 null 时显示原文 */
  validators?: Record<string, { label?(check: CheckView, locale: Locale): string | null; message?(check: CheckView, locale: Locale): string | null }>
}

export interface FormatView {
  /** 查看器；mode 为 detail / quicklook / review / compare，说明在哪里显示 */
  Viewer: Component<{ asset: AssetDetail; source: FileSource; mode?: ViewerMode }>
  /** 对比视图；未提供时外壳用两个并排的 Viewer 代替。卷帘分界线由外壳绘制，位置经 split 传入；toolbar 是对比页顶栏里留给插件的位置（「技术信息」之前），插件自己的选项用 portal 放进去，没有时留在舞台上 */
  Compare?: Component<{ left: CompareSide; right: CompareSide; mode: CompareMode; split: number; toolbar?: HTMLElement | null }>
  /** 能否对比这两个资产（另一侧可以是别的格式），以及支持哪些模式；不支持的模式附原因，由外壳向使用者说明 */
  compareModes?(left: AssetDetail, right: AssetDetail): CompareModeSupport[] | null
  /** 自定义网格单元，用于悬停效果；未提供时显示缩略图 */
  GridCell?: Component<{ asset: AssetSummary; size: number; hover: { active: boolean; x: number }; thumbnail: string | null }>
  /**
   * 渲染工作者调用，返回缩略图各变体、宽高比与在浏览器里读到的技术信息。options.shell 是页面的外壳接口（读资产库设置、
   * 别的资产的文件），渲染工作者每次都给；第三个参数是后加的，插件可以不收
   */
  renderThumbnail?(asset: AssetDetail, source: FileSource, options?: { shell?: ShellApi | null }): Promise<RenderedSet>
  /** 渲染工作者调用，返回 Agent 摘要图；options 同上 */
  renderSummary?(asset: AssetDetail, source: FileSource, options?: { shell?: ShellApi | null }): Promise<Blob>
  /**
   * `bb render` 的出图页调用（ADR-077）：按 width × height（像素比 1）出一张 PNG，params 是这个格式自己的参数，
   * shell 是外壳的接口（这里不在 React 组件里，用不了 useShell）。读不出、编译不过时抛出说清哪个文件、哪个字段或哪一行的错，不回退
   */
  render?(asset: AssetDetail, source: FileSource, options: { width: number; height: number; params: Record<string, unknown>; signal?: AbortSignal; shell?: ShellApi }): Promise<Blob>
  /** 连续多帧出图（`bb render --param frames=N`，ADR-109）：在同一次浏览器与 WebGL 会话内按帧顺序返回 PNG 数组 */
  renderSequence?(asset: AssetDetail, source: FileSource, options: { width: number; height: number; params: Record<string, unknown>; signal?: AbortSignal; shell?: ShellApi }): Promise<Blob[]>
  /** 逐帧交出的出图：先对 `sink.plan` 交一次计划（帧数、宽高、帧率），再按顺序对每一帧调 `sink.frame`；`frame` 的 Promise 落定前不画下一帧；返回命令要打印的摘要 */
  renderStream?(asset: AssetDetail, source: FileSource, options: { width: number; height: number; params: Record<string, unknown>; signal?: AbortSignal; shell?: ShellApi; sizeGiven?: boolean }, sink: RenderSink): Promise<RenderSummary>
  /**
   * `bb build` 的生成页调用（ADR-123）：在浏览器里由这个资产生成文件（例如模型源的 GLB），交回的每个文件写到资产旁边，
   * 带指向这个资产的来源关系；做不出来时抛出说清哪里不对的一句，这时什么都不写
   */
  build?(asset: AssetDetail, source: FileSource, options: BuildOptions): Promise<BuildResult>
  /** 对比页信息表里显示哪些技术信息，按顺序，带显示名 */
  techLabels?: Record<string, string>
  /** 检查器「技术信息」的行，代替每个键一行，例如「贴图 · 3 张 · 最大 1024」；对比页信息表仍按键列出（要算差值） */
  techRows?(asset: AssetDetail, locale: Locale): Array<[label: string, value: string]> | null
  /** 把提取时写下的角标（例如「2,480 面」）按界面语言说出来；没有或返回 null 时显示原文 */
  formatBadge?(badge: string, locale: Locale): string | null
  /** 资产库里第一次出现这一类文件时，外壳指着它说的那一句话：这种文件打开后能做什么（ADR-064）；没有或返回 null 时不提示 */
  intro?(locale: Locale): string | null
}

export interface UiContributions {
  inspectorSections?: InspectorSection[]   // 检查器里的分区
  detailTabs?: DetailTab[]                 // 详情视图的页签
  toolbarItems?: ToolbarItem[]             // 顶栏按钮
  sidebarSections?: SidebarSection[]       // 左栏分区
  pages?: Page[]                           // 独立页面
  settingsPages?: SettingsPage[]           // 设置页
}
```

`build` 用到的结构（ADR-123）：

```ts
export interface BuildOptions { params: Record<string, unknown>; signal?: AbortSignal; shell?: ShellApi }
export interface BuildResult { outputs: BuildOutput[]; summary: RenderSummary }   // summary 同 renderStream 的摘要
/** name 只能是一个文件名，写在资产旁边；role 是产出指回这个资产的来源关系的角色 */
export interface BuildOutput { name: string; data: Blob; role?: string }
```

`FileSource` 让查看器既能读当前文件，也能读某个历史版本的文件，查看器本身不需要区分。
- 它能按位置名取依赖文件：查看器给出文件里写的名字（例如模型文件里的贴图文件名），`FileSource` 按元数据文件里 `slot` 对应的引用关系，返回对方资产的内容。所以关系更换之后显示的是新的对方，对方改名、移动也不受影响；资产文件本身不改。
- 它还给出包式资产里文件的地址。

`CompareMode` 取 `side`、`wipe`、`overlay`、`diff`，即并排、卷帘、叠加、差异。卷帘分界线的拖动、键盘微调与位置保持都由外壳负责，插件只按 `split` 绘制两侧，因此所有格式的卷帘操作一致。

**新建菜单项与右键菜单项**不在 `UiContributions` 里登记，外壳按服务端登记的内容生成：

- 新建菜单项来自创建方式（`register.creator`）。没有创建插件时顶栏是「上传」按钮；有创建插件时变成「新建」菜单，「上传文件…」排第一，后面是各创建方式。选中一项后，外壳按它声明的 `params` 与 `inputs` 显示表单并发起。
- 选中的资产符合某个创建方式的输入时，这个创建方式也出现在右键菜单里，例如选中四视图时出现「生成模型」。
- 右键菜单里其余的插件项来自动作（`register.action`），按 `appliesTo` 决定是否出现，排在「移入回收站」之前；带参数的动作名以「…」结尾，点击后显示与创建方式同一套的参数表单。
- 需要自己界面的创建方式用 `pages` 登记页面，外壳打开这个页面，不显示表单。

**出图页**（ADR-077）：外壳的 `/render?library=&id=&width=&height=&params=` 没有外壳的界面，只加载资产库启用的网页插件、找到资产的格式视图、调用 `render`，把结果放在 `window.__bowerbirdRender` 上交给 `bb render`。格式没有 `render` 时答「不支持」；`render` 抛出的错误原样带回它的说明。

**生成页**（ADR-123）：同一个 `/render` 带上 `mode=build` 时调用格式的 `build`，经 `__bowerbirdFrame` 把交回的文件逐个交给 `bb build`，最后交摘要。
- 命令按一条规则写进资产库（`@bowerbird/schema/products` 的 `writeProducts`，插件自己的编辑器也用它）：旁边没有同名文件时登记，带指向这个资产的来源关系（角色取 `role`）、和它相同的归属关系、出处 `<插件标识>/build`；已有、而且带着指向它的来源关系时，内容不同才替换，并把来源关系记的指纹更新、归属关系改成和它相同；同名但不是它生成的不写。什么都不删。
- 格式没有 `build` 时答「不支持」；`build` 抛出的错误原样带回，命令报 `build_failed`。文件名为空、带 `/`、`\` 或 `..`，或一个文件都没交回，也报 `build_failed`。

**逐帧出图**（`renderStream`）：与 `renderSequence` 不同，不攒齐所有帧再返回。插件先对 `sink.plan` 交一次 `plan`（帧数、宽高、帧率），再按顺序对每一帧调 `sink.frame`（PNG 与这一帧的时刻、镜头）；`frame` 返回的 Promise 落定（调用方已存好这一帧）之前不画下一帧，所以长序列不会在内存里堆积。最后返回摘要（命令打印的几行、`--json` 的 `summary`、不致命的警告）。`options.sizeGiven` 为 `false` 表示调用方没给 `--size`，插件可以用资产自己的尺寸。

**LookDev 预设与部件**（ADR-075 §8）：`lookdev` 里可以有：
- `presets`：一份或多份预设，格式同资产库里的 `*.lookdev.json`，名字是 `<插件标识>:<name>`；文件经 `fetchFile` 按文件里写的路径读；
- `shading`、`post`、`background`：三类部件，各是一段 GLSL（函数名、输入字段、颜色空间、参数默认值），着色部件还可以声明再画几遍（例如只画背面、顶点沿法线外推的描边），后期步骤可以有多遍；LookDev 文件里写 `<插件标识>:<键>` 选用。
- 不交出 three.js 对象：插件之间不共用 three.js 实例（ADR-030）。

**外壳的接口**（`ShellApi`）里与此相关的两项：
- `onAssetChange(handler)`：订阅这个资产库的资产变化，转发外壳已有的事件流——新建（带路径）、更新（带改了哪些字段，文件内容改了是 `content`）、移走；返回取消订阅的函数。查看器用它在 LookDev、着色文件、贴图改了之后重新读。
- `lookdevContributions()`：启用的网页插件带来的 LookDev，按插件顺序，每项带它来自哪个插件。
- `contributions(point)`、`webContributions(point)`：别的插件对「某插件定义的扩展点」的贡献，前者来自清单、后者来自网页模块，都是 `Array<{ plugin, items }>`，按插件标识排序；定义者没启用或没声明这个扩展点时是空数组。
- `settingsOf(lib, pluginId)`：只读另一个插件的资产库范围设置，没写的用清单里的默认值，返回冻结对象；沿用 `api.plugins.librarySettings` 取数。调用的插件没在清单的 `reads.settings` 里声明 `pluginId` 就拒绝。
- `viewParams`：查看器把自己的状态（选了哪个镜头、哪一刻之类）放在页面网址里的入口，`get(key)` 读、`set({键: 值})` 改（值为 `null` 是删掉这个键），改网址但不新增历史记录。只在有网址的页面上有；渲染页和渲染工作者里是 `null`（快速查看同理），用之前要判空。外壳自己占用的键（`tab`）不能用，`set` 碰到会抛错。

**界面组件**用 React 编写。外壳经 `@bowerbird/plugin-sdk` 向插件提供自己在用的那一套：shadcn/ui 的基础组件（按钮、菜单、对话框、弹出面板、表单、表格等）、Magic UI 的动效，以及主题变量（颜色、间距、圆角、动效时长）；样式用 Tailwind。插件与外壳共用这一套，插件界面与外壳风格一致，键盘操作与焦点管理由基础组件处理。插件的报错、提示与操作结果用外壳的通用提示条显示；插件还拿到外壳的接口（`ShellApi`），用来调接口、打开页面、弹提示条。

**构建与共享运行时**（ADR-030）：
- 构建工具 `@bowerbird/plugin-build`（插件的开发依赖）的命令 `bowerbird-plugin-build` 把网页入口打成一个浏览器 ES 模块。
- `react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`、`@bowerbird/plugin-sdk/web` 不打进模块，运行时用外壳挂在 `globalThis.__bowerbird_shared__` 上的同一份实例。
- 插件用到的 Tailwind 工具类按共同的主题编译，在模块加载时注入一段 `<style data-bb-plugin="<插件标识>">`。
- 内置插件与第三方插件走同一条构建与加载路径。

### 生命周期

1. **发现**：服务启动时，以及安装、更新插件时，从三个位置读取插件：随内核发布的内置插件目录、本机的 `~/.bowerbird/plugins/`（按包名安装的）、本机配置 `installed` 里按路径安装的。路径落在任何资产库里的插件标为失败、不加载（ADR-012）。
2. **校验**：检查清单是否完整、`apiVersion` 是否受支持。不通过的插件不加载，并在设置页的插件分区说明原因。
3. **启用判断**：资产库的 `library.json` 声明了需要哪些插件；本机已安装但未被声明的插件默认不启用。
4. **激活**：加载服务端入口，调用 `activate`，插件在其中登记自己的实现。`activate` 抛错时，插件列为「加载失败」并带上错误原因，设置页里能看到为什么。
5. **网页加载**：外壳从接口取得已启用插件的列表，按需动态加载各插件的网页模块。
6. **停用**：服务关闭或插件被禁用时调用 `deactivate`。

### 安装与更新

- 通过命令行：`bb plugin add <包名或路径>`、`bb plugin update`、`bb plugin remove`。
- 通过界面：设置页的插件分区列出已安装的插件、版本、状态，可以安装、更新、卸载、启用、禁用。安装时填 npm 包名，或服务所在那台电脑上的路径；路径在资产库里时拒绝。
- 启用与停用作用于所选的资产库。启用非内置插件时，它认领的后缀写进 `library.json` 的 `pluginFormats`（ADR-044）。
- 第一期不区分本机与其他电脑：打开局域网访问后，从其他电脑打开的页面同样可以安装、更新、卸载插件。
- 插件安装在运行服务的那台电脑上，不随资产库分发。
- 更新一个格式的支持只需更新对应插件。插件版本进入缓存键，更新后相关的缩略图与预览在下次服务启动时自动重做（ADR-052）。

### 版本兼容

- 插件接口由 `@bowerbird/plugin-sdk` 定义，遵循语义化版本。
- 清单里的 `apiVersion` 是接口的主版本号。0.2.0 支持 `apiVersion: 1`，与插件和内核的包版本无关。
- 接口只增加可选能力时不升主版本。
- 插件声明的 `apiVersion` 不受支持时拒绝加载，并给出明确提示。

### 信任模型

- 插件的服务端部分运行在服务进程内，拥有与服务相同的文件与网络权限；网页部分运行在外壳页面内。**没有沙箱**。
- 因此只应安装来源可信的插件。这一点写入使用文档与设置页的插件分区。
- 界面上可以安装插件，而第一期没有访问控制插件。打开局域网访问后，局域网里任何人都能在那台电脑上安装插件，也就是运行任何程序。打开局域网访问时的提醒写明这一点。
- 登录由访问控制插件提供，内核不做账号、密码与邮箱验证。第一期没有这类插件。
- 资产库不携带插件代码，放在资产库里的插件不加载。打开别人的资产库不会在服务进程里运行来自该资产库的程序代码。资产库里的着色文件只在查看器的 WebGL 里运行；模型源只在浏览器的沙箱里运行，读不到文件、网络和页面，也调不到接口（ADR-076、ADR-122）。
- 外壳页面的内容安全策略只允许本服务、`data:` 与 `blob:`，插件查看器无法让浏览器去请求资产文件里写着的外部地址（ADR-049）。
- 需要运行不受信任插件的使用者，要自行增加隔离。

### 错误隔离

- 内核对每一次插件调用单独拦截异常，记录日志，并把对应任务标为失败。
- 网页部分的查看器用错误边界包裹，查看器崩溃时显示错误信息和“下载原文件”，不影响外壳其余部分。
- 同一个插件连续失败超过阈值时，在设置页的插件分区给出警告，但不自动禁用。连续失败按工作类型分开计：创建、动作、插件页面调自己的接口、访问控制，其余（处理、搜索、版本存储、激活）算一类；只有同一类后来成功才清零，所以插件页面的轮询不会把创建失败的警告清掉。

## 待解决

- 插件之间不做硬依赖（ADR-116）：需要联动时，由一方用「插件自定义的扩展点」定义接口、别的插件往里贡献，需要读别的插件的设置时在清单里声明 `reads.settings`；定义者没启用时贡献不生效、不报错。硬依赖（启用顺序、被依赖的不能停用、版本区间、共用 three.js 实例）等到有「三维宿主」这类需求时再评估。
- 改动通知什么时候发、发给谁，在实现第一个历史插件时确定；通知的结构已定，内核还不发。访问控制的接口已经接上，见上文。

## 相关

- 各阶段如何调用格式插件：[`pipeline-and-cache.md`](pipeline-and-cache.md)。
- 内置插件的具体行为：[`builtin-plugins.md`](builtin-plugins.md)。
- 外壳的插槽：[`web-shell.md`](web-shell.md)。
- 创建方式与插件管理的接口：[`api-and-agent.md`](api-and-agent.md)。
- 决策：ADR-003、ADR-010、ADR-012、ADR-016、ADR-018、ADR-019、ADR-020、ADR-021、ADR-022、ADR-023、ADR-024、ADR-028、ADR-030、ADR-031、ADR-042、ADR-044、ADR-049、ADR-052、ADR-056、ADR-068、ADR-070、ADR-071、ADR-074、ADR-075、ADR-077。
