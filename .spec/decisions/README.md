# Decisions（决策记录 · ADR）

本目录是全仓决策的**唯一落点**：为什么这样划边界、为什么选这个方案、为什么否掉别的。功能文档只描述设计现状，不留决策记录。

## 怎么写一条 ADR

- 一个决策 = 一个文件 `ADR-NNN-<slug>.md`，编号从 `001` 递增、同目录不得撞号；写完在下方索引加一行（`/lumio:lint` 校验登记；提交前由 lumio 插件的提交守卫自动跑一遍，不过不让提交）。
- 标题下面是两行列表：`- 状态：X` 与 `- 日期：YYYY-MM-DD`（写法由 lumio 插件规定，ADR-098）。X 只能是：
  - `生效`：定下来的决定。
  - `生效（提议，待评审）`：实现时自行补的决定，评审后去掉括号，或另立一条取代它。
  - `被 [NNNN](ADR-NNN-<slug>.md) 取代`：被推翻了。链接文字是四位编号，例如 `被 [0070](ADR-070-provenance-lives-in-bmeta.md) 取代`；只推翻其中一部分时写 `部分被 [NNNN](…) 取代（哪一部分）`；被推翻一部分的那条自己还在待评审时，写 `生效（提议，待评审；哪一部分被 [NNNN](…) 取代）`。
- 生效后不改写内容，要推翻就新增一条，并把旧的状态改成「被 … 取代」。下方索引的「状态」一列照写：`生效`、`生效（提议）`、`被 ADR-NNN 取代`。
- 无 frontmatter。格式照抄：

  ```markdown
  # ADR-NNN：<一句话决策>

  - 状态：生效（提议，待评审）
  - 日期：YYYY-MM-DD

  ## 背景
  面对什么问题（大白话）。

  ## 决策
  定了什么。

  ## 替代方案与否决理由
  还考虑过什么、为什么不选。

  ## 兼容影响
  哪些文档 / 代码要跟着改（点名的知识文档须回指本 ADR 编号）。
  ```

## 索引

| 编号 | 决策 | 状态 |
|------|------|------|
| [ADR-001](ADR-001-standalone-open-source-repo.md) | 作为独立开源仓库建设，项目名定为 Bowerbird | 生效 |
| [ADR-002](ADR-002-local-first-monolith.md) | 采用本地优先的单体架构 | 生效 |
| [ADR-003](ADR-003-microkernel-and-plugins.md) | 微内核加插件，格式、搜索、AI、版本均为插件 | 生效 |
| [ADR-004](ADR-004-unity-style-library-layout.md) | 资产库采用 Unity 式目录与同名元数据文件 | 被 ADR-017 取代 |
| [ADR-005](ADR-005-assets-and-typed-relations.md) | 两层数据模型——资产加带类型的关系，来源关系记录上游版本 | 生效 |
| [ADR-006](ADR-006-stage-and-review-as-fields.md) | 物料阶段与校验状态用独立字段，不用标签 | 生效 |
| [ADR-007](ADR-007-versioning-as-optional-plugin.md) | 版本管理为可选插件，内核只记版本记录 | 生效（两个版本插件的先后顺序被 ADR-096 取代） |
| [ADR-008](ADR-008-thumbnails-by-viewer-cache-in-library.md) | 缩略图由查看器代码生成，缓存放在资产库内，索引放在本机 | 生效 |
| [ADR-009](ADR-009-no-auth-localhost-default.md) | 内核不做登录与权限，默认只监听本机 | 生效 |
| [ADR-010](ADR-010-typescript-full-stack.md) | TypeScript 全栈，Node.js、SQLite、React、three.js | 生效 |
| [ADR-011](ADR-011-unified-api-and-agent-search-scope.md) | 网页与 Agent 共用一套接口；Agent 搜索默认返回全部资产并标明状态 | 生效 |
| [ADR-012](ADR-012-plugins-installed-per-machine.md) | 插件安装在本机，资产库不携带可执行代码 | 生效 |
| [ADR-013](ADR-013-minimize-manual-steps.md) | 流程尽量不要人工步骤，自动结果给出可信度 | 生效 |
| [ADR-014](ADR-014-auto-detect-turnaround-views.md) | 四视图的视图区域自动识别，不人工标注，结果进可重建索引 | 被 ADR-019 取代 |
| [ADR-015](ADR-015-target-size-on-design-object.md) | 目标尺寸由设计对象承载，尺寸线与各项尺寸检查都从它派生 | 被 ADR-020 取代 |
| [ADR-016](ADR-016-creation-as-extension-point.md) | 创建资产也是扩展点，插件的产出走与接口相同的登记通道 | 生效 |
| [ADR-017](ADR-017-bmeta-sidecar-suffix.md) | 元数据文件后缀改为 .bmeta，目录布局沿用 Unity 式 | 生效 |
| [ADR-018](ADR-018-replaceable-relations-and-slots.md) | 关系可以更换；文件里的引用名只当位置名，对应哪个资产以元数据文件为准 | 生效 |
| [ADR-019](ADR-019-turnaround-sheet-with-grid.md) | 四视图是一张整图，格子与视图的对应记在元数据文件里，不再自动识别 | 生效 |
| [ADR-020](ADR-020-manual-review-and-builtin-checks.md) | 校验由人决定；内置只带模型尺寸对照，合规检查靠插件扩展 | 生效 |
| [ADR-021](ADR-021-shadcn-magicui-tailwind.md) | 界面用 shadcn/ui 做基础件、Magic UI 做动效，样式用 Tailwind | 生效 |
| [ADR-022](ADR-022-3d-formats-phase-one.md) | 3D 第一期 GLB、glTF、FBX 全做，OBJ 不支持；读不出的功能点击时提示 | 生效 |
| [ADR-023](ADR-023-open-lan-and-auth-by-plugin.md) | 第一期不做访问限制；登录以后由插件提供，内核留出识别身份的扩展点 | 生效 |
| [ADR-024](ADR-024-no-change-history-in-kernel.md) | 内核不记改动历史；历史以后由插件提供，内核留出改动通知的扩展点 | 生效 |
| [ADR-025](ADR-025-lazy-thumbnails-no-headless-render.md) | 需要渲染的缩略图懒加载，服务器不渲染；缩略图随资产库同步 | 生效（一句被 ADR-077 取代） |
| [ADR-026](ADR-026-multiple-libraries.md) | 一个资产库是一个根文件夹，可以有多个并切换；接口地址带上是哪个库 | 生效 |
| [ADR-027](ADR-027-asset-origin-record.md) | 资产记下产出它的生产记录（origin） | 被 ADR-070 取代 |
| [ADR-028](ADR-028-plugin-data-dir.md) | 插件上下文提供本机的插件数据目录与临时目录；关键词搜索的全文索引放在插件自己的数据库里 | 生效 |
| [ADR-029](ADR-029-api-endpoints-added.md) | 实现时补的接口端点 | 生效 |
| [ADR-030](ADR-030-plugin-web-shared-runtime.md) | 插件网页模块共用外壳的 React 与插件开发包实例，样式随模块注入 | 生效 |
| [ADR-031](ADR-031-sqlite-binding.md) | SQLite 用 better-sqlite3；内核以类型方式引用插件开发包 | 生效 |
| [ADR-032](ADR-032-no-hover-turntable-on-touch.md) | 触屏上不做悬停转台，长按进入快速预览 | 生效 |
| [ADR-033](ADR-033-add-library-runs-first-open.md) | 添加资产库时，文件夹里已有文件就走首次打开的说明与进度 | 生效 |
| [ADR-034](ADR-034-created-time-syntax.md) | 搜索语法增加 created:today\|week\|month | 生效 |
| [ADR-035](ADR-035-info-level-named-hint.md) | 问题级别的「信息」在界面上叫「提示」 | 生效 |
| [ADR-036](ADR-036-slice-compare-crops-region.md) | 切图与效果图对比时，按生产记录里的区域自动裁剪 | 生效 |
| [ADR-037](ADR-037-mark-as-copy.md) | 「标为副本」保留两个资产，在它们之间建一条复制来源关系 | 生效 |
| [ADR-038](ADR-038-concurrent-edits.md) | 两人同时修改：标签按增删提交；校验队列提交前核对内容 | 生效 |
| [ADR-039](ADR-039-image-search-entry-by-plugin.md) | 以图搜图的入口由语义搜索插件提供，内核不画 | 生效 |
| [ADR-040](ADR-040-no-activity-panel.md) | 第一期不做「活动」面板，别人的改动用提示条与胶囊提示 | 生效 |
| [ADR-041](ADR-041-bundle-keeps-slot-names.md) | 文件夹变成包式资产时，指向里面文件的关系改指向包，并保留位置名 | 生效 |
| [ADR-042](ADR-042-creator-job-follow-up.md) | 创建任务可以请使用者到插件页面做后续操作 | 生效 |
| [ADR-043](ADR-043-html-sandbox-opaque-origin.md) | HTML 资产在不带同源权限的沙箱框架里运行 | 生效 |
| [ADR-044](ADR-044-library-plugin-formats.md) | 资产库记下每个声明的插件认领哪些后缀 | 生效 |
| [ADR-045](ADR-045-duplicate-guid-copy-names.md) | 判定重复身份的原件时，名字像副本的一份是副本 | 生效 |
| [ADR-046](ADR-046-stale-sidecar-write-guard.md) | 写元数据文件前先核对磁盘上的版本 | 生效 |
| [ADR-047](ADR-047-folder-delete-respects-references.md) | 删除文件夹也遵守「被引用」规则，只移入回收站、不删除别的东西 | 生效 |
| [ADR-048](ADR-048-slot-names-are-relative-paths.md) | 位置名只能是资产库内的相对路径，导出时不得写出目标目录 | 生效 |
| [ADR-049](ADR-049-server-request-rules.md) | 服务端对请求的统一规则：主机与来源校验、本机判定、访问控制门、执行者、只写设置、状态码与范围请求 | 生效 |
| [ADR-050](ADR-050-distribution-and-cli.md) | 主包随带内置插件与构建好的外壳，`bb serve` 只托管构建好的外壳；命令行与 MCP 的环境变量、部分失败与远程导出 | 生效 |
| [ADR-051](ADR-051-reconcile-and-trash-details.md) | 扫描对账与回收站细则：落单与缺失、停放、冲突副本、库不可用、登记合并、包式资产、复制名、位置名配对、回收项 | 生效 |
| [ADR-052](ADR-052-pipeline-cache-and-jobs-details.md) | 管线、缓存与任务细则：阶段记账、缓存键与清理、渲染租约与重试、任务事件、创建与动作任务、文件监听的规模 | 生效 |
| [ADR-053](ADR-053-query-details.md) | 查询细则：文本语法执行时解析并按字段与筛选合并、相对时间、分面、附属文件、关键词权重、排序与分页 | 生效 |
| [ADR-054](ADR-054-web-shell-details.md) | 网页外壳实现细则：地址参数、瀑布流、问题计数、上传、撤销、检查器事件、浏览路径、对比方式、批量处理、参数表单 | 生效 |
| [ADR-055](ADR-055-builtin-plugins-details.md) | 内置插件实现细则：图片、视频、音频、文档、关键词搜索 | 生效 |
| [ADR-056](ADR-056-model-plugin-details.md) | 3D 模型插件实现细则：尺寸容差、附属文件、内嵌贴图、FBX、分屏与通道、缩略图、悬停转台、出图、压缩扩展 | 生效 |
| [ADR-057](ADR-057-repository-name-and-home.md) | 仓库定名 Bowerbird，放在 LumioGames 组织下 | 生效 |
| [ADR-058](ADR-058-polyform-shield-license.md) | 许可改为 PolyForm Shield 1.0.0，另加 LumioGames 的附加许可和商标说明 | 生效 |
| [ADR-059](ADR-059-plugin-packages-mit.md) | 写插件用的插件开发包、插件构建工具与共用数据结构按 MIT 许可 | 生效 |
| [ADR-060](ADR-060-shell-details-from-browser-tests.md) | 浏览器测试中补定的外壳细则：扫描结束提示、新资产胶囊、删除确认、键盘树、图标表、创建输入要四视图、完成事件节流 | 生效（提议；扫描结束提示的措辞被 ADR-084 取代） |
| [ADR-061](ADR-061-ui-languages.md) | 界面多语言：语言是一张表，先做中、英、日、韩，缺的按英文、中文顺序回退 | 生效 |
| [ADR-062](ADR-062-plugin-text-languages.md) | 插件文字的多语言：清单按原文给译文，服务端写下的文字由插件网页部分按语言说出 | 生效 |
| [ADR-063](ADR-063-first-run-open-or-create.md) | 第一次使用：欢迎页给两条路——打开已有文件夹，或新建资产库 | 生效 |
| [ADR-064](ADR-064-onboarding-points-at-buttons.md) | 新手引导分散到各处讲，用小手指指着具体的按钮；新类型文件能做什么由格式插件说 | 生效 |
| [ADR-065](ADR-065-pipeline-yields-to-full-scan.md) | 全库扫描时管线让路；没变的元数据文件对账时不再读 | 生效 |
| [ADR-066](ADR-066-file-change-target-includes-stability-wait.md) | 文件改动的通知目标改为 3 秒内，保留 2 秒的稳定性等待 | 生效 |
| [ADR-067](ADR-067-bmeta-only-for-what-cannot-be-recomputed.md) | 元数据文件只在有了算不出来的信息时才写 | 生效 |
| [ADR-068](ADR-068-writes-state-the-wanted-result.md) | 写入信息时说出想要的结果，内核只写有差别的部分 | 生效 |
| [ADR-069](ADR-069-commands-work-without-the-server.md) | 服务没开时，命令自己打开资产库读写 | 生效 |
| [ADR-070](ADR-070-provenance-lives-in-bmeta.md) | 出处写在资产自己的元数据文件里，可以改；取消单独的生产记录文件 | 生效 |
| [ADR-071](ADR-071-one-definition-for-cli-and-mcp.md) | 每个能力只定义一次，命令行与 MCP 都从这份定义生成 | 生效 |
| [ADR-072](ADR-072-no-undo-list-by-last-modifier.md) | 内核不做撤销；「我这次改了什么」按最后修改者与时间查 | 生效 |
| [ADR-073](ADR-073-builtin-reference-relation.md) | 内置关系增加「参考」，对方变了不提醒 | 生效（关系图里怎么画参考被 ADR-083 取代） |
| [ADR-074](ADR-074-implementation-details-067-073.md) | ADR-067 至 ADR-073 的实现细则 | 生效 |
| [ADR-075](ADR-075-library-looks-and-custom-shaders.md) | 模型查看器按 LookDev 出画面：内置一套默认 PBR，资产库文件与插件都能自定义 | 生效 |
| [ADR-076](ADR-076-shader-files-run-in-webgl.md) | 资产库里的着色文件可以在查看器的 WebGL 里运行 | 生效 |
| [ADR-077](ADR-077-bb-render-with-local-headless-browser.md) | `bb render` 用这台电脑上的无界面浏览器出图 | 生效 |
| [ADR-078](ADR-078-bundled-cc0-hdri.md) | 模型插件内置六张真实的 CC0 HDR 环境图，取代代码生成的环境 | 生效 |
| [ADR-079](ADR-079-lookdev-implementation-details.md) | LookDev（ADR-075 至 ADR-078）的实现细则 | 生效 |
| [ADR-080](ADR-080-return-to-last-location.md) | 到达资产库首页时回到上次的位置，按浏览器、按资产库各记一份 | 生效 |
| [ADR-081](ADR-081-finished-only-switch.md) | 「只看成品」是外壳里的开关，按物料阶段筛；文件夹默认值可以套用到已有文件 | 生效 |
| [ADR-082](ADR-082-exclusion-and-file-name-filters.md) | 筛选增加对称的排除部分 `not`，文本语法里减号对有意义的键都生效；增加按文件名筛选 | 生效 |
| [ADR-083](ADR-083-relation-graph-type-switches.md) | 关系图的图例做成类型开关；默认只沿来源追到顶，参考只画中心一层；「适应」缩到整张图放得下 | 生效 |
| [ADR-084](ADR-084-scan-end-report.md) | 扫描结束的提示把「新增」「收进索引」「内容变了」分开说；`asset.created` 带 `existing` 标记 | 生效 |
| [ADR-085](ADR-085-framing-follows-the-pose-shown.md) | 模型查看器的包围盒与取景跟着画面里的姿态走；模型打开时是静止姿态 | 生效 |
| [ADR-086](ADR-086-animation-format-in-the-model-plugin.md) | 模型插件多声明一个格式「动画」，认领只有骨骼动画、没有网格的文件 | 生效 |
| [ADR-087](ADR-087-skeleton-thumbnails-and-blank-renders-fail.md) | 没有网格的文件画骨骼；动画的缩略图拍片段中间一帧；画出来是空的算失败 | 生效 |
| [ADR-088](ADR-088-animations-pair-with-models-through-uses.md) | 动画用内置的引用关系指向它要用的模型，第一次配对借位置名的规则 | 生效 |
| [ADR-089](ADR-089-animation-playback-details.md) | 动画播放的细则——逐帧、帧号与帧率、带刻度的时间轴、调速、片段列表、过渡预览、显示名 | 生效 |
| [ADR-090](ADR-090-library-tells-agents-its-conventions.md) | 资产库自己把规范告诉 Agent，并让它能自查：写入时回话、定义写进工具、词汇表给出规范、文件夹默认值给 Agent 用 | 生效 |
| [ADR-091](ADR-091-folder-defaults-capability-and-reply-details.md) | 文件夹默认值的能力、套用到已有文件的规则，以及回话与词汇表的细则 | 生效 |
| [ADR-092](ADR-092-stage-vs-folder-default-is-a-computed-hint.md) | 阶段和文件夹默认值不同，是按需算出的提示，不是完整性问题 | 生效 |
| [ADR-093](ADR-093-plain-text-source-and-config-formats.md) | 文档插件把一批着色、配置与表格类的文本文件按纯文本显示 | 生效 |
| [ADR-094](ADR-094-doc-cell-type-mark.md) | 文档格子用角标写明类型，源码类的开头几行按行显示 | 生效 |
| [ADR-095](ADR-095-version-store-init-and-optional-commit.md) | 版本存储扩展点补三处：`init` 每次都调用，`commit` 可以不记版本点，覆盖内容之前先交出等着的改动 | 生效（提议；`init` 失败只记日志被 ADR-120 取代） |
| [ADR-096](ADR-096-git-plugin-read-only-or-managed.md) | Git LFS 版本插件有两种方式：默认只读已有仓库，托管仓库要使用者明确选 | 生效 |
| [ADR-097](ADR-097-git-plugin-implementation-details.md) | Git LFS 版本插件的实现细则，以及可选的自家插件放在 `plugins-optional/` | 生效 |
| [ADR-098](ADR-098-adr-status-lines-follow-lumio.md) | ADR 的状态行改用 lumio 插件的写法 | 生效 |
| [ADR-099](ADR-099-lfs-pointer-detection.md) | 扫描器识别未拉取的 Git LFS 指针文件（不改写 `.bmeta`、报 `lfs-pointer`），并区分 `missing-file` 缺失原因 | 生效 |
| [ADR-100](ADR-100-safe-missing-asset-removal.md) | 缺失与停放资产的删除/移出不得碰触磁盘真文件，路径解析遇同名停放记录时拒绝并要求改用 GUID | 生效 |
| [ADR-101](ADR-101-library-working-copies.md) | 支持同一个资产库的多个本地工作副本（如 Git worktree），按规范路径隔离索引与写锁 | 生效 |
| [ADR-102](ADR-102-server-update-restart-notice.md) | 运行中的服务通过 `/health` 检测程序更新或重新构建，网页显示可关闭的重启提示 | 生效 |
| [ADR-103](ADR-103-tag-governance-improvements.md) | 标签治理补全：空白分隔符归一、非阻塞审核/阶段词提示、检查器补全、`/tags` 疑似重复区与全量合并选择器 | 生效 |
| [ADR-104](ADR-104-optional-builtin-plugins.md) | 官方生成插件采用 `optionalBuiltin` 按库可选启用机制，随主包分发但默认不激活 | 生效 |
| [ADR-105](ADR-105-creator-io-routes-and-dynamic-params.md) | 创建扩展点增加 I/O 能力路由、动态参数 Schema 与四步环境诊断 | 生效 |
| [ADR-106](ADR-106-persistent-waiting-pick-and-candidates.md) | 持久化 `waiting-pick` 任务态、通用候选文件流与 `replaceAsset` 定稿通道 | 生效 |
| [ADR-107](ADR-107-external-job-checkpoint-and-resume.md) | 外部长任务支持 `checkpoint` 持久化与服务重启自动续传 | 生效 |
| [ADR-108](ADR-108-unified-lineage-creation-canvas.md) | 详情「关系图」升级为一体化血缘创作画布，全局统一空格键 Quick Look | 生效 |
| [ADR-109](ADR-109-scene-cameras-and-lookdev-primitives.md) | 3D 场景文件、命名镜头与 LookDev 通用渲染原语（渲染分辨率、深度/法线、时间） | 生效 |
| [ADR-110](ADR-110-nano-banana-3-via-interactions.md) | 出图插件的 `google-gemini` 网关用 Interactions 接口支持 `gemini-nano-banana-3`：真实参数表单、遮罩转黑白、贴回范围外放 8 + 24 像素 | 生效 |
| [ADR-111](ADR-111-gateway-model-list.md) | 出图网关的模型清单从后端拉取（插件路由 `list-models`），设置页点选加入；失败照实报，不退回内置清单 | 生效 |
| [ADR-112](ADR-112-canvas-sends-only-declared-params.md) | 画布发生成请求时只带当前模型表单声明的参数（提交时向服务端要表单再裁剪，节点上不删）；取不到表单就照旧整个发出 | 生效 |
| [ADR-113](ADR-113-scene-is-a-complete-shot.md) | 场景文件装下一整个镜头：引用 LookDev 再改（`lights` 按 id、`set` 按路径）、默认视图、时间轴（关键帧与动作轨道）与分镜，`version: 2`，`bb render` 不给参数按场景出整段 | 生效 |
| [ADR-114](ADR-114-one-preview-look-everywhere.md) | 各处按同一个顺序取预览设定（场景、文件夹、全库、内置），缩略图分 `studio` / `preview` / `full` 三档，故意的差异写明 | 生效 |
| [ADR-115](ADR-115-scene-objects-with-components.md) | 场景文件 `version: 3`：一棵物体树，物体上挂组件（模型、动作、镜头、灯、画面），轨道绑「物体 → 组件 → 属性」；旧版本照常读，有升级动作 | 生效 |
| [ADR-116](ADR-116-scene-plugin-and-component-extension-point.md) | 场景拆成常开的内置插件 `bowerbird.scene`，三维底座做成共用包 `@bowerbird/three-kit`；插件可以自定义扩展点、声明只读别的插件的设置；组件扩展点 | 生效（甲） |
| [ADR-117](ADR-117-scene-viewer-hierarchy-inspector-timeline.md) | 场景查看器改成层级、检查器加停靠在画面下的时间轴，轨道按物体分组、按缩放决定画法；自己写，不嵌 AGPL 的 Theatre.js | 生效（W2 ＋ 时间轴 A） |
| [ADR-118](ADR-118-actions-hand-content-back-to-the-kernel.md) | 动作可以交回选中资产的新内容，由内核按「替换内容」写（写锁、执行者、版本、通知）；插件不直接写资产库文件 | 生效 |
| [ADR-119](ADR-119-lore-plugin-cli-offline-or-server.md) | Lore 版本插件经命令行（`--json`）接 Lore，只读与托管两种方式同 Git LFS 插件；托管工作区按设置本机离线建或建在使用者给的服务器上，连不上不退回离线；指纹另算 SHA-256，同批内容相同的删除与新增配成改名 | 生效 |
| [ADR-120](ADR-120-version-commits-seen-and-merges-settled.md) | 没交成的提交留着再交，并登记成库级问题「改动没存成版本」；版本库的状态与同步进内核接口、命令行与 MCP；扫描器发现的移动两头都交；合并留下两边的记录可以选一边或合并两份，Lore 插件随后告诉 Lore 已解决 | 生效 |
| [ADR-121](ADR-121-model-source-is-code-glb-is-product.md) | 模型的源是一份代码（`*.model.ts`），只编辑源；GLB 是随源生成的成品，单向；只导出 GLB，别的格式交给 Blender | 生效 |
| [ADR-122](ADR-122-model-source-runs-only-in-browser-sandbox.md) | 模型源用 TypeScript 写，只在浏览器的沙箱（不带同源权限的框架里的 Worker，不许联网）里运行，服务进程不运行它；补充 ADR-012 的信任那一条 | 生效 |
| [ADR-123](ADR-123-agent-looks-through-render-builds-through-build.md) | Agent 看和量走只读的 `bb render`；成品由新的通用能力 `bb build` 写（格式的网页部分给 `build` 函数，命令经现有接口登记或替换）；不做插件自定义的 Agent 工具 | 生效 |
| [ADR-124](ADR-124-parts-list-on-id-image.md) | 部件清单记在 ID 图的元数据里，部件名和材质名从设计稿用到成品；尺寸和标尺由程序给；逐件对照只是给 Agent 和人的数字 | 生效 |
| [ADR-125](ADR-125-modeling-kernel-ported-from-lgasset.md) | 建模内核从 LGAsset 搬成 `packages/modeling-kernel`，编辑器在 `@bowerbird/three-kit` 上重做，插件 `bowerbird.modeling` 做成可选内置；搬进来的代码公开前要作者确认 | 生效 |
| [ADR-126](ADR-126-modeling-sandbox-page-served-by-plugin-route.md) | 模型源的沙箱页面由建模插件自己的地址提供，内容安全策略（含 `sandbox allow-scripts`）写在响应头里；写在外壳页面里的框架会继承外壳的策略，跑不起来；外壳的策略不改 | 生效 |
| [ADR-127](ADR-127-sandbox-network-block-enforced-and-self-checked.md) | 沙箱的断网在命令行里也要生效：`bb render`、`bb build` 的浏览器不再关掉页面的内容安全策略；Worker 运行源之前先自检断网，没生效就以 `sandbox-unsafe` 报错、不运行 | 生效 |
| [ADR-128](ADR-128-model-source-imports-are-source-relations.md) | 模型源对它引用的文件（别的源、贴图、底模）记成来源关系加角色，按路径精确配，不是引用关系；被引用的文件改了，引用它的源标「上游已更新」，成品不标落后 | 生效 |
| [ADR-129](ADR-129-product-is-determined-by-source-alone.md) | 成品只由源的内容决定：按源里写的默认参数运行到底；编辑器保存时不取屏幕上的回放和试的参数，`bb build` 对模型源不接受参数 | 生效 |
| [ADR-130](ADR-130-imported-whole-or-parts-and-lost-textures-warn.md) | 导入的底模：装配体和它的部件只能选一种用法（拆开用或整件用），两头都用的写法报错；带不过来的贴图只提醒，不拦导入 | 生效 |
| [ADR-131](ADR-131-canvas-only-with-routed-creators.md) | 详情页只在有声明了输入输出路由的创建方式时显示创作画布；只有起粗模这类创建方式时第二个标签仍叫「关系」 | 生效 |
| [ADR-132](ADR-132-discarded-mark-on-assets.md) | 资产可以标为废弃：独立于阶段与校验的标记，默认看不见；只由人或 Agent 标；清理时移入回收站并把来源线改接到上游；Agent 能标不能清理 | 生效 |
| [ADR-133](ADR-133-canvas-is-a-workspace-and-the-only-way-to-generate.md) | 创作画布是独立的工作区，不是详情页的页签；详情页默认打开「查看」，「关系」始终是关系图；带路由的创建方式只从画布发起 | 生效 |
| [ADR-134](ADR-134-pick-is-final-iterate-as-version-derive-as-asset.md) | 选一张就是定稿；迭代是同一个资产的新版本，衍生才是新资产；没有人选用的候选不入库；画布没有分支 | 生效（第 2、4 条被 ADR-140 收窄） |
| [ADR-135](ADR-135-built-in-version-snapshots.md) | 默认带一个保存旧版本内容的内置版本插件「版本快照」，版本的预览、对比、恢复开箱可用 | 生效（第 4 条由 ADR-140 补充） |
| [ADR-136](ADR-136-messages-outside-the-shell-in-the-callers-language.md) | 命令行、MCP、接口报错与存下来的消息按调用者的语言给：语言怎么选、中文模板当键、存下来的消息带各语言；这一版只出英文 | 生效 |
| [ADR-137](ADR-137-an-action-may-ask-for-a-target-asset.md) | 动作可以声明一个要使用者另选的目标资产，并可以把内容写回它；第一个使用者是场景插件的「放进场景…」 | 生效 |
| [ADR-138](ADR-138-an-empty-scene-is-not-a-failed-render.md) | 空场景的缩略图画出空舞台、任务记为完成；有可画的物体却画成空的仍算失败（细化 ADR-087） | 生效（第 2 条被 ADR-139 取代） |
| [ADR-139](ADR-139-a-scene-thumbnail-never-fails-for-being-empty.md) | 场景的缩略图不因为画面是空的而失败：出图是空的就画空舞台；读不出、模型找不到、图形上下文丢失仍算失败（取代 ADR-138 第 2 条） | 生效（提议） |
| [ADR-140](ADR-140-finalize-only-replaces-what-the-node-made.md) | 定稿只替换这个节点自己做出来的资产、且须是同一种文件；下游不替使用者定稿；旧内容保不住时每次都问；版本快照自动清理时另留最早一版（收窄 ADR-134、补充 ADR-135） | 生效（提议） |
| [ADR-141](ADR-141-plugins-may-be-marked-experimental.md) | 插件清单可以标 `experimental`，外壳在设置页、启用说明、画布与命令行标出「试验」；0.2.0 的生图、生成模型、建模三个可选内置插件带这个标记 | 生效（提议） |
