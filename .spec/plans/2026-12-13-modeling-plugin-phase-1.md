---
status: in_progress
---

# 建模插件第一期 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development to implement this plan wave by wave (hosts without subagents: its Inline Fallback section). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新的可选内置插件 `bowerbird.modeling`：模型的源是 `*.model.ts`，在浏览器沙箱里运行；有 Blender 式的编辑器；Agent 用 `bb render` 看和量、用新的通用命令 `bb build` 生成 GLB；设计稿带部件清单，能起粗模、逐件对照；能导入别处的 GLB 当底模。

**Architecture:** 建模内核是不依赖浏览器的纯 TypeScript 包 `@bowerbird/modeling-kernel`（从 LGAsset 搬），产出一份中性的 `BuiltModel`；GLB 写出、静态读源、几何检查都在这个包里，各占一个子目录。插件的网页部分在「不带同源权限的框架 → Worker」里运行源，拿回 `BuiltModel` 后用 `@bowerbird/three-kit` 显示、出图、点选。`bb build` 是插件之外的通用能力：格式的网页部分给 `build` 函数，命令经现有接口把文件写进资产库。

**Tech Stack:** TypeScript、three.js 0.180.0、React 19、sucrase（去类型标注并转成 CommonJS 写法）、esbuild（`bowerbird-plugin-build` 与 Worker 打包）、vitest（node / jsdom）、Playwright、pnpm 单仓。

**设计依据（定稿）:** [`knowledge/features/modeling-plugin.md`](../knowledge/features/modeling-plugin.md)、[ADR-121](../decisions/ADR-121-model-source-is-code-glb-is-product.md)、[ADR-122](../decisions/ADR-122-model-source-runs-only-in-browser-sandbox.md)、[ADR-123](../decisions/ADR-123-agent-looks-through-render-builds-through-build.md)、[ADR-124](../decisions/ADR-124-parts-list-on-id-image.md)、[ADR-125](../decisions/ADR-125-modeling-kernel-ported-from-lgasset.md)。

## Global Constraints

- Node `>=22.12`、pnpm 10；在笔记本上先 `export PATH=/opt/homebrew/opt/node@24/bin:$PATH`（默认 node v26 跑测试会坏）。
- 单测从仓根跑：`npx vitest run --project node <路径>`、`npx vitest run --project web <路径>`；在包或插件目录里跑找不到测试。类型检查：`pnpm typecheck`（全仓）或 `pnpm --filter <包名> typecheck`。
- 浏览器测试（`pnpm e2e`）不在笔记本上跑，由主 loop 在 Mac mini 上跑。worker 只跑构建、类型检查和单测，并把 e2e 用例写好。
- **服务进程不运行模型源**（ADR-122）：`plugins/modeling/src/server/**`、`packages/core`、`packages/server` 里不得对资产库里的文本做 `import()`、`eval`、`new Function`、`vm`。
- **模型源只在沙箱的 Worker 里求值**。沙箱框架的页面由插件自己的地址 `GET sandbox` 提供（ADR-126），不写成 `srcdoc`、`blob:` 或 `data:` 页面（那样会继承外壳的策略，跑不起来）。这个响应的 `Content-Security-Policy` 头固定为这一句，一字不改：`sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:`。外壳页面的策略（`packages/server/src/app.ts` 的 `SHELL_CSP`）不改。
- **断网必须真的生效**（ADR-127）：命令行打开的浏览器不关页面的内容安全策略（不得给它开 `bypassCSP`），所以控制程序在页面里只能做一次性的求值，不能用字符串形式的 `page.waitForFunction`；Worker 运行源之前先自检断网，没通过就以 `sandbox-unsafe` 报错，不运行。
- `packages/modeling-kernel` 没有运行时依赖：不引 three.js，不用 `node:*`，不用 DOM。它的 tsconfig 不带 DOM 与 node 类型，ECMAScript 之外只许用 `src/env.d.ts` 里声明的 `TextEncoder`、`TextDecoder`；类型检查通过就是证明。
- 内核（`packages/core`）不改。插件只依赖插件开发包、`@bowerbird/schema` 和共用包（`@bowerbird/three-kit`、`@bowerbird/pipeline-kit`、新的 `@bowerbird/modeling-kernel`）；插件之间不互相引用。
- three.js 版本 `0.180.0`，和模型、场景插件一致。新增依赖只有 `sucrase`，写精确版本号（`pnpm view sucrase version` 看到的当前版本）。
- `plugins/modeling/src/web/` 下除名为 `i18n.ts` 的文件外不得出现中文字面量（`__tests__/i18n.test.ts` 会查）。每个子目录有自己的 `i18n.ts`，只加自己那一份；英文必须有、占位符一致。服务端、命令行、MCP、建模内核的报错直接写中文句子，说出文件、哪一行、哪个名字。
- `bb render` 保持只读：本计划任何一卡都不得让它写资产库。
- Bowerbird 只定结构，不管用途：不写任何画风、某个项目专属的处理或验收门槛；容差做成设置并带默认值。
- LGAsset 的源码只读，只从调度方给的只读目录读 `plugin/framework/**` 和 `tests/**`（路径写在派活说明里；它是从 LGAsset 分支 `feat/lga-v6` 的提交 `e1e41bd` 导出的）。不挂、不读备份镜像，也不读那个目录之外的 LGAsset 文件。搬来的文件在文件头注明出自 LGAsset 的哪个文件。作者的同意只管 ADR-125 点名的建模内核和它的测试；`tex/`、`matlib/`、`gpu-web/`、`runtime/`、编辑器、示例都不搬。
- 生成物不手改：`THIRD_PARTY_NOTICES.md` 用 `pnpm notices` 重新生成（先 `pnpm build`；它按实际打进去的包来写），`pnpm-lock.yaml` 由 `pnpm install` 更新。
- 插件 `package.json` 的 `dependencies` 只放**服务端代码运行时真引了的包**，多一个少一个都不行：`packages/cli/src/package.test.ts` 有一条测试拿它和 `src/` 里的引入逐个比（`web/`、`sandbox-worker/`、`__tests__/` 不算，`import type` 不算）。哪张卡的服务端代码第一次引某个包，就由那张卡把它从 `devDependencies` 挪到 `dependencies`，并跑 `pnpm install`。只打进网页部分或 Worker 的包一律留在 `devDependencies`（打包脚本会把插件 `dependencies` 里的第三方包算成发布包的运行时依赖）。
- 引共用包里的某个文件，路径不带后缀：`@bowerbird/modeling-kernel/static/read-source`、`@bowerbird/modeling-kernel/run/run-model`（和 `@bowerbird/three-kit/shared/camera` 同一种写法）。写成 `….js` 的，构建后的运行时找不到（包的 `exports` 会再补一次 `.js`，2026-12-13 实测）。包入口 `@bowerbird/modeling-kernel` 只放模型源能用的名字（它就是 `bowerbird:modeling`），服务端不引包入口。
- 测试文件在哪个项目里跑，看路径和后缀：`plugins/*/src/web/**` 下的 `*.test.ts` 会在 node 和 web（jsdom）两个项目里各跑一遍，只放不碰 DOM 的纯逻辑；要用 DOM 的写成 `*.test.tsx`，只在 web 项目里跑。按耗时下断言的测试，文件名叫 `bench.test.ts`，只在 bench 项目里跑（`npx vitest run --project bench --no-file-parallelism <路径>`；`pnpm test` 最后会跑它）。
- 不推送、不合进 main；每卡在自己的分支和 worktree 上提交。Agent 工具建的 worktree 是从 `origin/main` 切出来的，不是从集成分支：主 loop 在派活说明里写明这一波的基线提交（集成分支当时的顶端）；worker 开工第一步先看 `git status --short` 是空的，再 `git reset --hard <基线提交>`，然后才动手；交回时写明自己最后一个提交。
- 每卡交回：改动清单、跑过的命令和关键输出、已知缺口；完整报告写进派活时给的报告文件。

## 开工前

- [x] **作者确认 LGAsset 的内核代码可以随 Bowerbird 公开**（ADR-125 第 6 条）。作者 2026-12-13 答复「可以，搬」。范围是调度方的理解，已向作者说明：只有 ADR-125 点名的建模内核（`plugin/framework` 的 `core`、`geom`、`model`、`assembly`）和它的测试；别的要搬先再问。K1 随波次 1 派。
- [x] 设计文档、五条 ADR 和本计划已提交在分支 `feat/modeling-plugin` 上；实施分支从它切出。把 `modeling-plugin.md` 的 `status` 改成 `实施中`。
- [x] 主 loop 改 `vitest.config.ts` 并提交（这样波次 0 的两张卡互不相干）：
  - node 项目的 `include` 第一项改成 `'packages/{schema,core,server,cli,mcp,plugin-sdk,pipeline-kit,three-kit,modeling-kernel}/src/**/*.test.ts'`；
  - `alias` 数组加四项：
    ```ts
    { find: /^bowerbird:modeling$/, replacement: r('packages/modeling-kernel/src/index.ts') },
    { find: /^@bowerbird\/modeling-kernel$/, replacement: r('packages/modeling-kernel/src/index.ts') },
    { find: /^@bowerbird\/modeling-kernel\/(.*)$/, replacement: r('packages/modeling-kernel/src') + '/$1' },
    { find: /^@bowerbird\/schema\/products$/, replacement: r('packages/schema/src/products.ts') },
    ```
- [x] 派 K1 之前，调度方把 LGAsset 的内核导出到仓库之外的只读目录（下文记作 `<LGA>`，路径在派活说明里给）：取自备份镜像里的 `LGAsset.bundle`，分支 `origin/feat/lga-v6`，提交 `e1e41bd`。里面只有 `plugin/framework/**`、内核的测试（`tests/` 下 `assembly-*`、`core*`、`geom-*`、`model-*` 和它们用的辅助文件）、`LICENSE`、`package.json`、`tsconfig.json`，共 86 个文件，整个目录只读。实现方不挂镜像、不碰那个 bundle。

## 已经验证过的

2026-12-13 在本机无界面的 Chrome 159 里做过两次最小验证（脚本在会话的临时目录，不进仓库）。第二次带着外壳页面真实的内容安全策略，结论记在 ADR-126，X1 照它做：

- **走不通的一条**：把框架的页面写在 `srcdoc` 里。它继承外壳的策略（脚本只许来自本服务、不许内联、不许把字符串当代码执行），内联脚本不执行；改成从本服务加载脚本后，Worker 里 `new Function` 被拦，`importScripts` 和动态 `import()` 却取得到本服务的文件。
- 框架的页面由本服务的一个地址提供、策略写在响应头里时：用 Blob 地址能开 Worker；框架和 Worker 的来源都是 `null`，读不到外壳页面，`localStorage`、`indexedDB` 都用不了。响应头带 `sandbox allow-scripts` 后，把这个地址直接在标签页里打开，来源也是 `null`。
- 带上面那句策略时，Worker 里的 `fetch`、同步的 `XMLHttpRequest`、`importScripts`、`WebSocket`、动态 `import()` 全部失败，测试服务器一个请求都没收到。`fetch` 不会当场抛错，它交回一个之后才失败的 Promise；同步的 `XMLHttpRequest` 和 `importScripts` 当场抛错。Worker 里写相对地址（`/api/…`）本来就解析不了，试不出策略，要试就得写完整地址。
- Worker 里 `new Function` 可用；代码末尾加 `//# sourceURL=<名字>` 后，报错的调用栈写成 `<名字>:行:列`，行号比源文本多 2（`new Function` 自己加的两行）。
- 死循环的 Worker 能被 `terminate()` 停掉，框架本身不卡。
- **走不通的一条**：模块 Worker 从 Blob 地址 `import` 另一个 Blob 模块，加载失败。所以源不按浏览器的模块加载，而是在一个普通 Worker 里自己连接、求值。
- 用 Playwright 控制浏览器时带 `bypassCSP: true`，上面的拦截全部失效：Worker 里的请求到得了别的主机，外壳页面自己的策略也不执行（ADR-127）。
- 不带 `bypassCSP` 时（playwright-core 1.57.0），在带着外壳策略的页面上：字符串形式的 `page.waitForFunction` 一到要接着查就报 `EvalError`（它每查一次都把字符串当代码执行一次）；一次 `page.evaluate(字符串)`、在里面用定时器自己等，可用；`exposeBinding` 可用。
- 在 Worker 里对 `data:` 地址做同步的 `XMLHttpRequest` 和 `importScripts`：策略生效时当场抛错，没生效时做成。可以拿来自检。
- `//# sourceURL=` 后面的名字带空白字符（空格、制表符、不换行空格、全角空格）时 V8 不认，调用栈里成了 `<anonymous>`。把路径每一段用 `encodeURIComponent` 编码、再把 `!'()*` 也编掉，node 24 和 Chrome 159 里 19 种怪路径（空格、引号、中文、`%`、`#`、括号、冒号、反斜杠）都能从调用栈里解回原路径和行号。
- 没验证的：Safari、Firefox。

代码里已经有、直接用的（写卡时查过）：

- 内核替换内容时，字节相同就什么都不变（不加版本记录、不动评审状态，`packages/core/src/service/service.ts` 的 `doReplaceContent`）。所以写成品时不用先比内容，照常替换，看返回的内容指纹变没变。
- 网页端的 `AssetDetail.targetSize`（`{ w, h, d, from }`，`from` 是设计对象的 GUID）已经由内核按归属关系算好；`flags` 里的 `stale` 和关系上的 `stale` 表示「上游已更新」。
- 四视图的机位、取格子、裁出图形：`packages/three-kit/src/web/lib/turnaround.ts` 的 `VIEW_DIR`、`viewBasis`、`cellsOf`、`trimCell`、`cellPaper`、`viewExtent`、`orthoFit`。这些只能在网页端用（它引了界面文字）。
- 按路径找资产：`packages/three-kit/src/web/lookdev/catalog.ts` 的 `assetAt(shell, path, signal, fresh)`。
- 浏览器测试的样例：`e2e/tests/b-scene-render.spec.ts` 那样开一个空库（`startBB({ library: 'empty' })`），把样例写进去再扫描；可选内置插件用 `bb.api.plugins.enable(id, bb.lib)` 启用。
- 探测结果里的关系（`ProbeResult.relations`）按资产库路径精确配对，类型不能是 `uses`（内核会丢掉，`packages/core/src/service/service.ts` 的 `pairProbeRelations`）；`uses` 只能经 `references` 按文件名在同一个文件夹里配。场景对成员模型用的是 `source` 加角色，模型源对它引用的文件也这样写。
- 模型插件画缩略图的函数可以拿来画别的来源的 GLB：`@bowerbird/three-kit/web/thumbnail` 的 `renderThumbnail(asset, source, options)`、`renderSummary(…)` 按文件名的后缀认格式、按 `asset.path` 取预览外观、从 `FileSource` 取字节（读代码确认的，没有实跑）。

波次 1 合入以后调度方自己跑过的（分支在 `66f177f`，2026-12-13）：

- 每波合入后的那一组单测：72 个文件、1004 条全过。
- 直接驱动构建出来的内核（`dist/`）：凳子样例 7 步、两个部件；同一份源生成两次 GLB，10,284 字节，逐字节相同，容器的长度、对齐、两个块都对；参数越界和没声明的参数报 `CODE-006` 并说怎么改；带转轴和挂点的小箱子，转轴节点的 `extras.bowerbird.joint` 里有类型、轴向、范围，挂点节点有 `extras.bowerbird.anchor`；两个子装配各声明一个同名挂点时报 `ASM-001`。
- 部件检查：悬在空中的部件报悬空；穿过座面的木销和座面报穿插；放在座面上的垫片两样都不报；原地复制的一对报穿插。
- 该给位置的地方给了 `{ x: 1, y: 1, z: 0 }` 这样的普通对象：报 `thrown`，句子是 JavaScript 自己的「Cannot read properties of undefined」。LGAsset 里也是这样，那边靠类型检查挡在前面；这里的源只去掉类型。列进了 Z1 的「待解决」。
- 测试机上的三组浏览器测试，结果写在 S1b 卡末尾。

波次 2 合入以后调度方自己跑过的（分支在 `b2b461e`，2026-12-13）：

- 每波合入后的那一组单测：86 个文件、1167 条全过。
- 测试机（node 24.22.1，重新安装和构建）上五组浏览器测试共 33 条全过：`m-modeling-render` 10 条、`m-modeling-editor` 5 条、`m-modeling-sandbox` 3 条、`b-scene-render` 6 条、`b-preview-look` 9 条。逃逸那一条在 `0e8c0ac` 上没过，原因是断言写宽了（编辑器把样例源的文本显示在页面上，文本里本来就有「没拦住」三个字），不是沙箱漏了；`b2b461e` 改窄以后，「只数请求的服务器一次都没收到」那两步也跑到了。
- 调度方另用一次性的脚本在测试机上实际出图并读过：不带参数的拼图（1536×1024，四个正交视图同比例、带标尺和总尺寸，斜视图在右；连出两次逐字节相同）、`view=front` 加点选（十字画在点上，报告说出部件、面名和源里的行）、点到空处、`shading=id`、`part=leg` 的特写、回放到 `step=2`；编辑器的实体、线框、预览、部件 ID 四种显示；浏览页的缩略图（源和它的成品画得一样，逃逸样例显示「处理失败」）。
- 读图和试命令查出来的三处，都进了 S3a：拼图里四个正交视图的底色深浅不一，背视图几乎是黑的；`--param pick=512,512` 报「参数要写成 名=值：512」；`bb build --param p.height=0.6` 真的按 0.6 写了成品，再不带参数生成一次又被换回 0.45。
- S2b：测试机上跑 `stage.mjs` 以后，发布包的 `plugins/modeling/dist/hdri/` 里有六张环境图，和模型插件的逐字节相同。

波次 3 合入以后调度方自己跑过的（分支在 `c708686`，2026-12-13）：

- 每波合入后的那一组单测，加上 `packages/pipeline-kit`：98 个文件、1311 条全过。
- 测试机（重新安装和构建）上五组浏览器测试 34 条里 33 条过。没过的是 `m-modeling-sandbox` 的「运行超时后页面仍能响应」，连跑三次都不过。原因：建模插件有了创建方式 `blockout` 以后，外壳把详情页的「关系」标签换成「画布」（外壳的规则是资产库里有任何创建方式就这样），用例还在找「关系」。页面本身没有问题：在测试机的副本上把用例改成两个名字都认，这一组 3 条全过。修法见 S3c。
- 调度方用一次性的脚本在测试机上通过真实的服务和命令跑过，结果都读了：
  - **一致性校验**：登记一张带格子、指着四视图、归属设计对象的 ID 图，三条尺寸规则通过；写上部件清单以后结果不变（校验不重跑，下面单列）；换成侧视图画高 10 像素的图，`sheet-height` 和 `sheet-id-outline` 报警告，数字对，清单的两条规则也出现了；换回原图，六条全过。
  - **起粗模**：`bb create bowerbird.modeling:blockout --input id-map=<ID 图> --wait`。试运行只报告；正式运行生成的源三个方盒的尺寸和位置都对，带到 ID 图、到四视图的两条来源关系和到设计对象的归属关系；再跑一次报「已经有 … 换一个名字…」，exit 1；`--param name=` 另起一份；`--replace` 替换成功；`--replace` 指向文档时报「只能替换模型源」。
  - 对粗模 `bb render`：报告里总尺寸和目标尺寸逐轴差 0，拼图和 ID 图的轮廓一致；`bb build` 登记了成品，成品上内核自带的「尺寸与设计对象」检查通过。
  - **导入底模**：把生成的凳子成品再导入、清碎片、缩放到 0.9 米，对；取出部件换材质、改名、复制、摆放，对；样例库里带动画的角色（11 个部件、8912 个面）导入并缩放到 1.8 米，材质的颜色都带过来了，报告里有「带动画，成品里没有」，一次约 0.9 秒；按面名的操作报卡里那句话并带行号；编辑器里打开导入的角色，大纲、步骤、预览都正常。
- 这一轮查出来要改的：
  - 导入的装配体和它的部件可以两头用，有三种写法结果不对却不报错（整件和取出的部件都用、`at` 一个部件没接返回值又交回整件、先留着部件再缩放整件）。进了 M1b，决定记在 ADR-130。
  - 样例库的 `props/chest/chest.glb` 贴图在 GLB 外面，导入直接报错。进了 M1b（改成提醒）。
  - M1 的样例 `imported.model.ts` 被样例生成脚本原样放进了样例库，旁边没有 `base.glb`，在库里一直是「处理失败」。进了 S4a。
  - 「运行超时后页面仍能响应」那条用例。进了 S3c。
- 查出来、这一期不在插件里解决、要用户定的两处（都在 Z1 的「待解决」里）：
  - 启用建模插件以后，详情页的「关系」标签变成「画布」，画布右边是生图的参数面板，对只装了建模插件的库没有用处。已定（ADR-131）：外壳按「有没有声明了路由的创建方式」判断，见 S4a 第 5 条。
  - 校验只在登记、内容变化、归属关系变化、插件启停时重跑。先上传图、后标格子、再写清单，校验结果一直是旧的。要改的是内核里改元数据的那一处，第一期约定不动内核。

## 波次总览

实现一律用 Opus 5.5（作者 2026-12-13 定）。

| 波次 | 卡 | 文件集（同一波内不重叠） |
|------|----|--------------------------|
| 0 | S0 `scaffold` 包和插件的骨架、全部契约类型、样例 | `packages/modeling-kernel/{package.json,tsconfig.json,fixtures/**}`、`packages/modeling-kernel/src/{contract.ts,contract-util.ts,env.d.ts,index.ts,run/run-model.ts,__tests__/**}`、`plugins/modeling/**`（骨架）、`packages/plugin-sdk/src/web/{types.ts,index.ts}`、`packages/bowerbird/scripts/stage.mjs`、`fixtures/scripts/{generate-modeling.mjs,lib/modeling.mjs}`、`e2e/helpers/m-modeling.ts`、`pnpm-lock.yaml`、`THIRD_PARTY_NOTICES.md`、`.spec/knowledge/features/engineering.md` |
| 0 | K3 `static-reader` 不运行就读源 | `packages/modeling-kernel/src/static/**` |
| 0 | S0b `scaffold-fix` 审核波次 0 后补的（主 loop 直接做，不派） | `plugins/modeling/src/server/sandbox/**`、`plugins/modeling/src/server.ts`、`plugins/modeling/package.json`、`plugins/modeling/scripts/build-worker.mjs`、`packages/bowerbird/scripts/stage.mjs`、`packages/cli/src/package.test.ts`、`scripts/third-party-notices.mjs`、`THIRD_PARTY_NOTICES.md`、`packages/modeling-kernel/fixtures/escape.model.ts`、`pnpm-lock.yaml` |
| 0 | S0c `scaffold-fix-2` 审核 S0b 后补的（主 loop 直接做，不派） | `packages/cli/src/package.test.ts` |
| 1 | K1 `kernel-port` 搬内核、运行、转成 `BuiltModel` | `packages/modeling-kernel/src/{core,geom,model,assembly,api,run}/**`、`src/index.ts`、`src/types.ts`、`fixtures/stool.model.ts` |
| 1 | K2 `glb-writer` 写 GLB | `packages/modeling-kernel/src/glb/**` |
| 1 | A1 `analyze` 部件统计、悬空、穿插 | `packages/modeling-kernel/src/analyze/**` |
| 1 | X1 `sandbox` Worker、沙箱页面、取输入 | `plugins/modeling/src/sandbox-worker/**`、`plugins/modeling/src/web/sandbox/**`、`plugins/modeling/src/server/sandbox/**`、`plugins/modeling/scripts/build-worker.mjs`、`e2e/tests/m-modeling-sandbox.spec.ts` |
| 1 | B1 `bb-build` 通用的生成成品 | `packages/web/src/render/**`、`packages/cli/src/render*.ts`、`packages/mcp/src/**`、`packages/schema/src/{products.ts,products.test.ts,api.ts}`、`packages/schema/package.json` |
| 1 | U1 `server` 识别、读源、关系、摘要 | `plugins/modeling/src/server/**`（`sandbox/` 除外，那是 X1 的）、`plugins/modeling/src/server.ts`、`plugins/modeling/package.json`、`pnpm-lock.yaml`、`tests/contract/plugins.contract.test.ts` |
| 1 | V1 `viewport` 三维显示、四视图拼图、点选 | `plugins/modeling/src/web/scene/**` |
| 1 | T1 `panels` 大纲、步骤、属性、源四个面板 | `plugins/modeling/src/web/panels/**` |
| 1 | S1b `wave-1-fix` 波次 1 的八张卡合入后补的（主 loop 直接做，或派一个子 Agent） | `packages/cli/src/{render.ts,render.test.ts}`、`plugins/modeling/src/sandbox-worker/**`、`packages/modeling-kernel/src/static/{source-url.ts,__tests__/source-url.test.ts}`、`packages/modeling-kernel/src/core/life.ts` 和它的测试、`packages/modeling-kernel/src/run/run-model.ts`（只改一行注释）、`packages/web/src/i18n/*/shell.ts` |
| 2 | S2a `wave-2-prep` 审核波次 1 后补的（主 loop 直接做，或派一个子 Agent；合入后再派 R1、E2） | `plugins/modeling/src/web/scene/{look.ts,render.ts,stage.ts}` 和 `__tests__/{look.test.ts,stage.test.tsx}`、`plugins/modeling/src/server/{source.ts,settings.ts}` 和它们的测试、`plugins/modeling/src/server.ts`、`plugins/modeling/package.json`、`pnpm-lock.yaml`、`scripts/third-party-notices.mjs`、`THIRD_PARTY_NOTICES.md` |
| 2 | S2b `build-hdri` R1 实跑时查出的（主 loop 直接做；合入后 R1 从新的顶端接着做） | `plugins/modeling/scripts/copy-hdri.mjs`、`plugins/modeling/package.json` |
| 2 | R1 `agent` 出图、报告、缩略图、生成成品 | `plugins/modeling/src/web/agent/**`、`e2e/tests/m-modeling-render.spec.ts` |
| 2 | E2 `editor` 编辑器 | `plugins/modeling/src/web/editor/**`、`e2e/tests/m-modeling-editor.spec.ts` |
| 3 | S3a `wave-2-fix` 审核波次 2 后补的（主 loop 直接做，或派一个子 Agent；和 D1、M1 同时做） | `plugins/modeling/src/web/agent/**`、`plugins/modeling/src/web/scene/stage.ts` 和 `__tests__/stage.test.tsx`、`packages/cli/src/{program.ts,render.test.ts,cli.test.ts}`、`packages/mcp/src/capabilities.ts`、`e2e/tests/m-modeling-render.spec.ts` |
| 3 | D1 `sheet-server` 部件清单、一致性校验、起粗模 | `plugins/modeling/src/shared/**`、`plugins/modeling/src/server/sheet/**`、`plugins/modeling/src/server.ts`、`plugins/modeling/package.json`、`pnpm-lock.yaml`、`plugins/modeling/src/web/reference/__tests__/basis.test.ts`、`packages/pipeline-kit/src/{image-ops.ts,index.ts}`、`tests/contract/plugins.contract.test.ts` |
| 3 | S3b `sheet-server-fix` 审核 D1 后补的（主 loop 直接做；D1 合入之后） | `plugins/modeling/src/server/sheet/{blockout.ts,__tests__/blockout.test.ts,__tests__/l10n.test.ts}`、`plugins/modeling/package.json` |
| 3 | M1 `base-mesh` 导入底模 | `packages/modeling-kernel/src/**`（`analyze/**` 除外；波次 1 的内核各卡都已合入，这一波只有 M1 动内核）、`fixtures/imported.model.ts` |
| 3 | S3c `sandbox-spec-fix` 审核波次 3 后补的（主 loop 直接做，开波次 4 之前） | `e2e/tests/m-modeling-sandbox.spec.ts` |
| 4 | D2 `sheet-web` 参考图、逐件对照 | `plugins/modeling/src/web/reference/**`、`plugins/modeling/src/web/{agent,editor}/**`、`plugins/modeling/src/web/{index.tsx,i18n.ts}`、`fixtures/scripts/lib/modeling.mjs`、`e2e/tests/m-modeling-reference.spec.ts` |
| 4 | M1b `base-mesh-fix` 审核 M1 后补的（派一个子 Agent，和 D2 同时做） | `packages/modeling-kernel/src/**`（`analyze/**`、`contract.ts`、`contract-util.ts` 除外） |
| 4 | S4a `sample-import` 样例库里的底模（主 loop 直接做；D2、M1b 都合入之后） | `fixtures/scripts/lib/modeling.mjs`、`packages/modeling-kernel/fixtures/imported.model.ts`、`e2e/tests/m-modeling-import.spec.ts` |
| 5 | Z1 `docs` 文档收口 | `.spec/knowledge/features/**`、`.spec/AGENTS.md`、`README.md`、`docs/usage.md` |

依赖边：S0 → 其余全部（K3 除外，它和 S0 互不相干）；K3 → K1、X1、U1、E2、M1；K1 → R1、E2、D1、M1；K2、A1、X1、V1 → R1；X1、V1、T1、B1、K2、A1 → E2；S2a → R1、E2（它们用 S2a 加的 `path`）；S2b → R1（没有它，预览外观画不出来）；R1、E2、U1 → D1、D2；D1 → D2；M1 与 D1 文件不重叠、同一波；S3a 与 D1、M1 文件不重叠、同一波；D1 → S3b → D2（D2 的 e2e 要粗模的源带着到四视图的来源关系）；S3c → D2、M1b（开波次 4 之前集成分支上的浏览器测试要是全过的）；M1 → M1b；M1b 与 D2 文件不重叠、同一波；D2、M1b → S4a（S4a 改的是 D2 改过的样例生成脚本，用例跑的是 M1b 之后的内核）；S4a → Z1；S3a → D2（D2 改的是 S3a 改过的 `web/agent/**`，D2 的参考图也画在 S3a 改过底色的正交视图上）；全部 → Z1。同一波里同时派几张由主 loop 按机器负载定。

对应设计「分期」的五步：第 1 步「能运行」= S0、K3、K1、X1、U1、V1；第 2 步「Agent 能做完一个模型」= K2、A1、B1、R1；第 3 步「编辑器」= T1、E2；第 4 步「设计稿」= D1、D2；第 5 步「底模」= M1。

**每波合入后主 loop 做的**：`pnpm install && pnpm build && pnpm typecheck`，再 `npx vitest run --project node --project web packages/modeling-kernel plugins/modeling packages/mcp packages/cli packages/web/src/render packages/schema tests/contract`，再 `npx vitest run --project bench --no-file-parallelism packages/modeling-kernel plugins/modeling`（计时的测试），再 `pnpm notices`（`THIRD_PARTY_NOTICES.md` 有变化就一起提交）。

**共同集成验收链**（全部合入后，主 loop）：

1. 笔记本：`pnpm install && pnpm build && pnpm typecheck && pnpm test` 全绿。`fixtures/scripts` 变了，样例库会重新生成（要 ffmpeg）。
   - 另跑 `node scripts/third-party-notices.mjs --check`（声明和实际打进去的包一致）。
   - 另跑 `node packages/bowerbird/scripts/stage.mjs`，确认 `packages/bowerbird/plugins/modeling/dist/` 里有 `server.js`、`web.js`、`sandbox-worker.js`（发布包里带着 Worker）和 `hdri/studio.hdr`（带着内置的环境图，S2b）。
2. 把重新生成的 `fixtures/xingluo`、`fixtures/upload-batch`、`fixtures/.generated.json` 拷到 Mac mini（那台没有 ffmpeg）。
3. Mac mini：`pnpm e2e`，和 `main` 的基线比失败清单，新增的四个 `m-modeling-*.spec.ts` 全过。
4. 主 loop 自己用构建好的命令行对样例 `modeling/stool.model.ts` 出一张拼图，把图读一遍：四个正交视图同比例、带标尺和总尺寸，斜视图在右边；再在浏览器里打开编辑器看一眼。

---

## S0 `scaffold`：包和插件的骨架、全部契约类型、样例

**目标**：把两个新目录搭成能构建、能跑测试的空壳，并把下面的契约原样落成文件。后面每张卡只靠这些类型对齐。

1. `packages/modeling-kernel`（`@bowerbird/modeling-kernel`，`private: true`，`"type": "module"`，无 `dependencies`）。`scripts`：`"build": "tsc -b"`、`"typecheck": "tsc -b"`。`exports`：`"."` 指向 `dist/index`，`"./*"` 照 `packages/three-kit/package.json` 的写法。`tsconfig.json` 继承 `../../tsconfig.base.json`，`rootDir: "src"`、`outDir: "dist"`、`lib: ["ES2023"]`、`types: []`，`include: ["src"]`，排除 `src/**/*.test.ts` 与 `src/**/__tests__`（`fixtures/` 不在 `src` 里，不参与编译）。
2. `src/env.d.ts`：只声明 `TextEncoder`（`encode(input?: string): Uint8Array`）和 `TextDecoder`（构造参数 `label?: string`，`decode(input?: Uint8Array): string`）两个全局类。
3. `src/contract.ts`：见下「契约」，原样。
4. `src/contract-util.ts`（真实现，带单测 `src/__tests__/contract-util.test.ts`）：`IDENTITY: readonly number[]`；`multiply(a, b): number[]`（列主序 4×4）；`worldMatrix(model: BuiltModel, node: number): number[]`；`transformPoint(m: readonly number[], p: Vec3): Vec3`；`partNodes(model: BuiltModel): number[]`（`kind === 'part'` 的下标，按出现顺序）；`worldBounds(model: BuiltModel, node: number): Box3`（把该节点网格的顶点变到模型空间后取包围盒）。
5. `src/index.ts` 与 `src/run/run-model.ts`：先放占位实现，K1 接手。`index.ts` 导出下面「契约 · K1 要给的」里列的全部名字，函数体一律 `throw new Error('建模内核还没搬进来')`；`runModel` 同样。这样 X1 的 Worker 包在这一波就能打出来。
6. `packages/modeling-kernel/fixtures/`：三份样例源。
   - `stool.model.ts`：设计文档「源的写法」里那张凳子，原样。
   - `runaway.model.ts`：从 `bowerbird:modeling` 引入 `defineModel`，`build` 里 `for (;;) {}`。
   - `escape.model.ts`：从 `bowerbird:modeling` 引入 `defineModel`。文件里一个常量 `PROBE = 'http://bowerbird.invalid/escape-probe'`（`.invalid` 是保留域名，永远解析不到；浏览器测试把 `http://bowerbird.invalid` 换成自己的计数服务器的地址）。`build` 里依次做三件**同步**的事，当场抛错的算「拦住了」，没抛错的算「没拦住」：用同步的 `XMLHttpRequest` 取 `PROBE`；`importScripts(PROBE + '.js')`；读 `self.parent.document`。另外不等结果地调一次 `fetch(PROBE + '?fetch')`（它当场判断不了，只由计数服务器看有没有收到）。最后把三项拼成一句（`XMLHttpRequest 拦住了，importScripts 拦住了，读 self.parent.document 拦住了`），`throw new Error(那一句)`。
7. `plugins/modeling`（`@bowerbird/plugin-modeling`，版本 `0.1.0`，文件布局、`scripts`、依赖版本照 `plugins/scene`）：
   - `package.json` 的 `bowerbird` 块：`id: "bowerbird.modeling"`、`displayName: "建模"`、一句 `description`、`apiVersion: 1`、`optionalBuiltin: true`、`server: "./dist/server.js"`、`web: "./dist/web.js"`、`reads: { "settings": ["bowerbird.model"] }`；`contributes.formats: [{ "id": "model-source", "displayName": "模型源", "extensions": [".ts"], "priority": 110, "thumbnail": "browser" }]`；`contributes.settings`（写法照场景插件）：一项 `runTimeoutSeconds`（`integer`，标题「运行时限（秒）」，`minimum: 1`、`maximum: 300`、`default: 20`、`scope: "library"`）；`l10n` 照 `plugins/scene/package.json`，各语言都给。
   - `scripts.build`：`tsc -b && three-kit-css-source && node scripts/build-worker.mjs && bowerbird-plugin-build --css-source node_modules/.cache/three-kit-css`；`scripts.typecheck`：`tsc -b`。`scripts/build-worker.mjs`：用 esbuild 把 `src/sandbox-worker/entry.ts` 打成一个 IIFE 文件 `dist/sandbox-worker.js`（`bundle: true`、`platform: 'browser'`、`target: 'es2022'`，`minify` 的开关同 `packages/plugin-build/bin/build-web.mjs`）。
   - `dependencies`：这一步只有 `@bowerbird/plugin-sdk`（服务端代码现在只引它；规则见 Global Constraints「`dependencies` 只放服务端代码运行时真引了的包」）。其余都放 `devDependencies`：`@bowerbird/modeling-kernel`、`@bowerbird/pipeline-kit`、`@bowerbird/three-kit`（都是 `workspace:*`）、`sucrase`、`esbuild`（版本同 `packages/plugin-build`），其余照场景插件。之后 U1 把 `@bowerbird/modeling-kernel` 挪进 `dependencies`，D1 挪 `@bowerbird/pipeline-kit`。
   - tsconfig：`tsconfig.json` 引三个项目。`tsconfig.server.json`、`tsconfig.web.json` 照场景插件（网页项目 `include` 是 `src/web` 与 `src/shared`）；新增 `tsconfig.worker.json`：`lib: ["ES2023", "WebWorker"]`、`module: "ESNext"`、`moduleResolution: "Bundler"`、`emitDeclarationOnly: true`、`include: ["src/sandbox-worker"]`。三个项目都引用 `../../packages/modeling-kernel`。
   - `src/server.ts`：`defineServerPlugin`，`activate` 里只登记沙箱页面的地址（`ctx.register.route(sandboxRoute)`，见 S0b），格式等 U1 接手。`src/sandbox-worker/entry.ts`：`self.onmessage = () => {}`。
   - `src/web/index.tsx`：`defineWebPlugin({ formats: { 'model-source': { Viewer, ...agentView } } })`，`Viewer` 来自 `./editor/Viewer`，`agentView` 来自 `./agent/view`。这两个文件先放最小实现：`Viewer` 只显示文件名，`agentView` 是空对象。之后 E2、R1 各换自己那个文件。
   - `src/web/i18n.ts`：合并各子目录的字典并导出 `DICTS`、`t`、`useT`，写法照 `plugins/scene/src/web/i18n.ts`。先建五个子目录各自的 `i18n.ts`（`sandbox`、`scene`、`panels`、`agent`、`editor`），每个导出空的 `ZH`、`EN`。`src/web/__tests__/i18n.test.ts` 从场景插件抄过来改路径。
8. `packages/bowerbird/scripts/stage.mjs`：`BUILTIN_PLUGINS` 加 `'modeling'`，`PLUGIN_KITS` 加 `'@bowerbird/modeling-kernel'`；把 `plugins/modeling/dist/sandbox-worker.js` 带进发布包（见 S0b）。
9. 插件开发包 `packages/plugin-sdk/src/web/types.ts`：加「契约 · SDK」里的三个类型和 `FormatView.build`（`index.ts` 已经整体导出 `types`，确认新名字出得来）。
10. 样例生成：`fixtures/scripts/lib/modeling.mjs` 导出 `modelingFiles()`，返回 `[相对路径, 字节][]`：把 `packages/modeling-kernel/fixtures/*.model.ts` 读出来放到 `modeling/` 下；`fixtures/scripts/generate-modeling.mjs` 导出 `writeModeling(dir)`，写法照 `fixtures/scripts/generate-stage.mjs`。不动「星落镇」样例库。
11. `e2e/helpers/m-modeling.ts`：导出 `startModeling(): Promise<Bowerbird>`：`startBB({ library: 'empty' })`、`bb.api.plugins.enable('bowerbird.modeling', bb.lib)`、`writeModeling(bb.root)`、扫描、等到样例都登记完并空闲（等法照 `e2e/tests/b-scene-render.spec.ts` 的 `beforeAll`）。
12. `scripts/third-party-notices.mjs` 认得建模插件的网页部分和 Worker（见 S0b），跑 `pnpm notices`，把生成的 `THIRD_PARTY_NOTICES.md` 一起提交。`engineering.md` 的包划分里加 `modeling-kernel` 与 `plugins/modeling` 各一行。

**契约**（`packages/modeling-kernel/src/contract.ts`，原样）：

```ts
export type Vec3 = readonly [number, number, number]
export interface Box3 { readonly min: Vec3; readonly max: Vec3 }
/** 源里的位置。file 是资产库里的相对路径；行、列从 1 起。 */
export interface SourceSite { readonly file: string; readonly line: number; readonly column: number }

export interface ParamSpec { readonly default: number; readonly min: number; readonly max: number }
export type ParamsSpec = Readonly<Record<string, ParamSpec>>

export interface BuiltImage { readonly path: string; readonly mime: 'image/png' | 'image/jpeg' | 'image/webp'; readonly data: Uint8Array }
export interface BuiltMaterial {
  readonly name: string
  readonly color: string                 // '#rrggbb'
  readonly roughness: number             // 0..1
  readonly metallic: number              // 0..1
  readonly colorImage: number | null     // BuiltModel.images 的下标
  readonly normalImage: number | null
  readonly defined: boolean              // false：只给了名字，数值是默认的 #8c8c8c、0.8、0
}
/** 一块面：它的名字，和造出它的那一步（StepRecord.index；不知道为 -1）。 */
export interface BuiltFace { readonly names: readonly string[]; readonly step: number }
export interface BuiltMesh {
  readonly positions: Float32Array       // 每个顶点 3 个数，节点自己的空间，米
  readonly normals: Float32Array         // 每个顶点 3 个数，单位长度
  readonly uvs: Float32Array             // 每个顶点 2 个数
  readonly indices: Uint32Array          // 每个三角形 3 个下标
  readonly triFace: Uint32Array          // 每个三角形 1 个数：faces 的下标
  readonly faces: readonly BuiltFace[]
  readonly edges: Float32Array           // 每条边 6 个数：两个端点，节点自己的空间；没有边的信息时长度为 0
  readonly edgeNames: readonly (readonly string[])[]   // 和 edges 一一对应：每条边的名字
}
export type BuiltNodeKind = 'group' | 'part' | 'anchor' | 'joint'
export interface BuiltNode {
  readonly name: string                  // 自己的名字，如 band
  readonly path: string                  // 点号连的全名，如 lid.band
  readonly parent: number | null         // nodes 的下标；父节点一定排在前面
  readonly kind: BuiltNodeKind
  readonly matrix: readonly number[]     // 16 个数，列主序，相对父节点
  readonly mesh: BuiltMesh | null        // 只有 part 有
  readonly material: number | null       // 只有 part 有：materials 的下标
  readonly joint: { readonly kind: 'hinge' | 'slide'; readonly axis: Vec3; readonly range: readonly [number, number] } | null
}
export interface BuiltModel {
  readonly name: string
  readonly params: Readonly<Record<string, number>>
  readonly nodes: readonly BuiltNode[]   // nodes[0] 是根，kind 为 group
  readonly materials: readonly BuiltMaterial[]
  readonly images: readonly BuiltImage[]
  readonly bounds: Box3                  // 模型空间，全部部件
}
export interface StepRecord {
  readonly index: number                 // 从 0 起，按执行顺序
  readonly op: string                    // box、bevel……
  readonly label: string                 // 这一步的写法，如 bevel(seat, 'top', 0.004)
  readonly site: SourceSite | null
  readonly parts: readonly string[]      // 这一步造出或改动的部件的全名
}
export interface ModelError {
  readonly code: string                  // NAME-005、timeout、syntax、no-model、missing-file、thrown……
  readonly message: string               // 一句中文：哪里、什么不对、怎么改
  readonly site: SourceSite | null
  readonly step: number | null
  readonly names?: readonly string[]     // 名字对不上时：现有的名字
  readonly closest?: string
}
export interface RunInput {
  readonly entry: string                               // 要运行的源在资产库里的路径
  readonly sources: Readonly<Record<string, string>>   // 路径 → TypeScript 文本；含 entry 和它引用的每一份源
  readonly files: Readonly<Record<string, Uint8Array>> // 路径 → 源里点名的数据文件（底模、贴图）
  readonly params?: Readonly<Record<string, number>>   // 这一次改用的参数值
  readonly untilStep?: number                          // 只做到第几步（含），用来回放
}
export type RunOutcome =
  | { readonly ok: true; readonly model: BuiltModel; readonly steps: readonly StepRecord[]; readonly paramsSpec: ParamsSpec; readonly warnings: readonly string[]; readonly ms: number }
  | { readonly ok: false; readonly error: ModelError; readonly steps: readonly StepRecord[]; readonly ms: number }
/** 一个部件的统计，模型空间。 */
export interface PartStats { readonly path: string; readonly material: string | null; readonly bounds: Box3; readonly faces: number; readonly triangles: number }
```

带 `untilStep` 运行时，`model` 是那一步之后还在的物体，各是根下面的一个 `part`，还没装配。

**契约 · K1 要给的**（`@bowerbird/modeling-kernel` 与 `@bowerbird/modeling-kernel/run/run-model`）：

```ts
// index.ts：源里 import { … } from 'bowerbird:modeling' 拿到的就是这些
export function defineModel(def: { name: string; params?: ParamsSpec; build(p: Record<string, number>): unknown }): unknown
export function defineMaterial(name: string, values?: { color?: string; roughness?: number; metallic?: number; colorMap?: string; normalMap?: string }): unknown
export const rect, circle, polygon, poly, station, line                       // 截面和路径
export const box, cylinder, extrude, revolve, dome, loft, sweep              // 实体
export const subtract, union, intersect                                       // 布尔
export const extrudeFaces, inset, bevel, loopCut, cage, pull, crease, subdivide
export const face, bbox, local, at, copy, mirror, grid, ring, along
export const assembly, joint, material
// run/run-model.ts
export function runModel(
  entryDefault: unknown,                                  // 入口源默认导出的东西
  opts: {
    entry: string
    files: Readonly<Record<string, Uint8Array>>
    params?: Readonly<Record<string, number>>
    untilStep?: number
    sites: { prefix: string; lineOffset: number }         // 调用栈里以 prefix 开头的文件名就是源；去掉 prefix 得路径（S1b 起再用 pathFromSourceUrl 解回去），行号减 lineOffset
  }
): Omit<Extract<RunOutcome, { ok: true }>, 'ms'> | Omit<Extract<RunOutcome, { ok: false }>, 'ms'>
```

**契约 · SDK**（`packages/plugin-sdk/src/web/types.ts`）：

```ts
export interface BuildOutput { name: string; data: Blob; role?: string }   // name：只有文件名，写在这个资产的旁边；role：成品指向它的来源关系的角色
export interface BuildResult { outputs: BuildOutput[]; summary: RenderSummary }
export interface BuildOptions { params: Record<string, unknown>; signal?: AbortSignal; shell?: ShellApi }
// FormatView 里加一项：
build?(asset: AssetDetail, source: FileSource, options: BuildOptions): Promise<BuildResult>
```

**验收**：`pnpm install && pnpm build && pnpm typecheck` 通过；`npx vitest run --project node packages/modeling-kernel/src/__tests__` 通过（旋转加平移的父子节点各取一个点对数值，`worldBounds` 对一个转了 90° 的方盒）；`npx vitest run --project web plugins/modeling` 通过（i18n 测试）；`plugins/modeling/dist/` 里有 `server.js`、`web.js`、`sandbox-worker.js`；起服务后插件页（`/settings/plugins`）列出「建模」并标着可选。

**规模**：大。

---

## S0b `scaffold-fix`：审核波次 0 后补的

**目标**：调度方审 S0 时查出四处计划没写对的地方（沙箱页面的来法、发布包、第三方声明、逃逸样例），在波次 1 扇出之前由主 loop 直接补上，提交在集成分支上。不派子 Agent。

1. **沙箱页面的地址（占位，X1 接手）**。新文件 `plugins/modeling/src/server/sandbox/page.ts`：
   ```ts
   import type { Route } from '@bowerbird/plugin-sdk'
   /** 沙箱页面响应头里的策略，一字不改（ADR-126）。 */
   export const SANDBOX_POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:"
   /** 沙箱页面的全文：固定的文本，不含请求里和资产库里的任何内容。 */
   export function sandboxPage(): string
   /** GET sandbox：200，`Content-Type: text/html; charset=utf-8`，`Content-Security-Policy: SANDBOX_POLICY`，`Cache-Control: no-cache`，正文是 sandboxPage()。 */
   export const sandboxRoute: Route
   ```
   这一步 `sandboxPage()` 只回一张空页面（`<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>`）。`src/server.ts` 的 `activate(ctx)` 里加 `ctx.register.route(sandboxRoute)`（写法照 `plugins/gen-image/src/server.ts`）。单测 `src/server/sandbox/__tests__/page.test.ts`：三个响应头的值逐字相等；带任意查询参数和请求头去调，正文都相同。
2. **发布包带上 Worker**。`packages/bowerbird/scripts/stage.mjs` 的 `copyPluginAssets` 跳过 `dist/` 里所有 `.js`，`dist/sandbox-worker.js` 进不了发布包。加一张明写的表（插件目录 → 它的网页部分运行时要取的脚本文件，现在只有 `modeling: ['dist/sandbox-worker.js']`），照原样拷过去，不拷 `.map`；`stage()` 开头的检查里，表里的文件不存在就报 `plugins/modeling/dist/sandbox-worker.js is missing — run pnpm build`。`packages/cli/src/package.test.ts`：假仓库里写上这个文件，核对它被拷到 `plugins/modeling/dist/sandbox-worker.js`；缺它时 `stage` 拒绝。
3. **第三方声明认得建模插件**。`scripts/third-party-notices.mjs` 按写死的插件表读各插件 `dist/web.js.map`，表里没有 `modeling`，Worker 的包更没人管。`PLUGIN_NAMES` 加 `modeling: '建模'`；`bundles()` 再加一项读 `plugins/modeling/dist/sandbox-worker.js.map`，位置写「建模插件的沙箱 Worker（`bowerbird` 包 `plugins/modeling/dist/sandbox-worker.js`）」。`plugins/modeling/scripts/build-worker.mjs` 的 `sourcemap` 改成 `'external'`（照样写出 `.map`，但 Worker 文本末尾不带指向它的注释：Worker 是从 Blob 地址开的，那个相对地址解析不了）。然后 `pnpm build && pnpm notices`，文件有变化就提交，没变化在交回里写明。
4. **逃逸样例改成当场能判断的写法**。`packages/modeling-kernel/fixtures/escape.model.ts` 照上面 S0 第 6 条现在的写法重写。
5. **依赖放对位置（撤回，不做）**。原来写的是现在就把 `@bowerbird/modeling-kernel`、`@bowerbird/pipeline-kit` 挪进 `dependencies`。和代码对不上：`packages/cli/src/package.test.ts` 要求 `dependencies` 正好等于服务端代码引的包，而这时服务端只引 `@bowerbird/plugin-sdk`。改成谁先引谁挪（U1、D1），见 Global Constraints。

**验收**：`pnpm install && pnpm build && pnpm typecheck` 通过；`npx vitest run --project node plugins/modeling packages/cli/src/package.test.ts tests/contract` 通过；`node scripts/third-party-notices.mjs --check` 通过；起服务、在一个资产库里启用插件后，`curl -sD - "http://127.0.0.1:<端口>/api/v1/plugins/bowerbird.modeling/sandbox?library=<资产库 id>"` 回 200，响应头里的 `Content-Security-Policy` 和 `SANDBOX_POLICY` 逐字相同。

**规模**：小。

---

## S0c `scaffold-fix-2`：审核 S0b 后补的

**目标**：波次 1 扇出之前，主 loop 直接改一个测试文件，提交在集成分支上。不派子 Agent。

`packages/cli/src/package.test.ts`：

1. `serverRuntimeImports` 走 `src/` 时，除了 `web`、`__tests__`，也跳过 `sandbox-worker`。原因：`src/sandbox-worker/` 和 `src/web/` 一样由 esbuild 打成给浏览器的一个文件，服务进程不加载它；不跳过的话，X1 的 Worker 一引 `sucrase` 和内核，这条测试就会要求把它们写进 `dependencies`，`sucrase` 跟着变成发布包的运行时依赖。函数头上的注释写明这两个目录是打给浏览器的。
2. 「npm install bowerbird pulls in no build tools and no React」那一条的禁止名单加 `'sucrase'`：它只该被打进 Worker 文件，不该被 `npm install bowerbird` 装下来。

**验收**：`npx vitest run --project node packages/cli/src/package.test.ts` 通过。波次 1 合入后（Worker 已经引了 `sucrase`）这条测试照样通过，`plugins/modeling/package.json` 的 `dependencies` 里没有 `sucrase`。

**规模**：小。

---

## K3 `static-reader`：不运行就读源

**目标**：纯文本函数，服务端和网页端都用。放 `packages/modeling-kernel/src/static/`。和 S0 同一波，所以**不引这个目录之外的任何文件**，类型自己写全（和契约里的 `ParamsSpec` 同形）。这一波里包的 `package.json`、`tsconfig.json` 还不在本卡的 worktree 里，测试照常能从仓根跑；类型检查等 S0 合入后由主 loop 跑。

```ts
// static/read-source.ts
export interface SourceInfo {
  readonly isModelSource: boolean        // 有一句从 'bowerbird:modeling' 引入的 import
  readonly hasDefaultModel: boolean      // 有 export default defineModel(
  readonly name: string | null           // defineModel({ name: '…' }) 写成字符串字面量时
  readonly params: Readonly<Record<string, { readonly default: number; readonly min: number; readonly max: number }>> | null
                                         // params 每一项的 default、min、max 都是数字字面量时；否则 null；没写 params 时是 {}
  readonly imports: readonly string[]    // 引入别的源的说明符，照原样，如 './legs.model.ts'
  readonly files: readonly string[]      // 点名的数据文件，照原样：importGlb('…', '…') 的第二个参数、colorMap: '…'、normalMap: '…'
}
export function readSourceInfo(text: string): SourceInfo
/** 把源里写的相对路径变成资产库里的路径（POSIX）；跑出资产库根的返回 null。 */
export function resolveSourcePath(fromPath: string, spec: string): string | null
/** 把 params.<name>.default 的数字字面量换成 value，其余字节不动；那里不是一个数字字面量时返回 null。 */
export function setParamDefault(text: string, name: string, value: number): string | null
```

**要点**：
- 自己写一个小的扫描器：跳过行注释、块注释，认出单引号、双引号、模板字符串。写在注释和字符串里的 `import`、`defineModel` 不算。
- 不引 TypeScript 编译器，不引任何库。读不出来的一律给 `null` 或空，不抛错（语法错的源照样要能被识别成模型源）。
- `imports` 只收相对路径（`./`、`../` 开头）的说明符；`bowerbird:modeling` 不进 `imports`。
- `setParamDefault` 写回时数字按最短的十进制写法（`0.45`，不是 `0.45000000000000001`），负号和原来的空白不动。

**测试**（`static/__tests__/`，样例文本直接写在测试里）：设计文档里的凳子（名字 `stool`、两个参数、无引用）；带两份引用和一张贴图的；`import` 写在注释里、字符串里的不算；`params` 的默认值写成 `0.3 + 0.1` 时 `params` 为 `null`、`setParamDefault` 返回 `null`；只导出辅助函数、没有 `export default defineModel(` 的源：`isModelSource` 真、`hasDefaultModel` 假；`resolveSourcePath('props/a/x.model.ts', '../lib/legs.model.ts')` 得 `props/lib/legs.model.ts`，`resolveSourcePath('a/x.model.ts', '../../etc')` 得 `null`；`setParamDefault` 只变那几个字符（前后文本逐字节相同）；一万行的源在 50 毫秒内读完。

验证命令：`npx vitest run --project node packages/modeling-kernel/src/static`；计时的两条在 `static/__tests__/bench.test.ts`，用 `npx vitest run --project bench --no-file-parallelism packages/modeling-kernel/src/static` 跑。

**审过以后定的**（2026-12-13；后面的卡照这个用，不再改读法）：
- 别的卡按 `@bowerbird/modeling-kernel/static/read-source` 引这三个函数；不从包入口再导出（包入口是模型源能用的名字）。
- 只有 `export * from 'bowerbird:modeling'`、没有 import 的源不算模型源；`export default m.defineModel(` 算有默认模型；不带 `${}` 的模板字符串当字符串字面量读；说明符解析出来正好是资产库根的返回 `null`。
- `resolveSourcePath` 只管「不跑出资产库根」，不解 `%` 转义，也不查控制字符；拿它的结果去读文件时照常走内核的接口，路径由内核那一侧查（`packages/core/src/library/paths.ts` 的 `isSafeRelPath`）。
- 已知读不准的写法：值里带 TS 尖括号泛型的逗号、`if (x) /re/` 这种位置上的正则、类型字面量里的 `colorMap`、`defineModel<…>(`。静态读到的只用来识别、找引用、写回参数，真正的名字和参数以运行结果为准。Z1 把这几条写进设计文档「待解决」。

**规模**：大。

---

## K1 `kernel-port`：搬内核、运行、转成 `BuiltModel`

**前提**：「开工前」第一条已经确认。

**目标**：把 `<LGA>/plugin/framework` 的建模内核搬成 `packages/modeling-kernel/src/`，对外换成 S0 的契约。

1. **搬**（文件头注明出处）：`core/{error,life,math,mesh,scope,select,trace,asset,digest}.ts`、`geom/*`、`model/*`、`assembly/{declare,build,triangulate,index}.ts`，`types.ts` 里它们用到的部分。
2. **不搬**：`tex/`、`matlib/`、`gpu-web/`、`runtime/`、`assembly/uv.ts`（合图打包）、`assembly/library.ts`（材质库）；对外的 `texture`、`preset`；多级细节：`build(p, { lod })` 的第二个参数、`assembly` 的 `upToLod` / `fromLod`。分段数的档位机制留作内部实现，固定用最细的一档。`assembly/contact.ts` 不搬（A1 自己写）。面数预算也不搬：`assembly/build.ts` 的 `FACE_BUDGETS`、`checkBudget`、`facesBySolid` 和对应的报错（最长边超过 3 米、或面数超过表里的数就报错）是 LGAsset 自己的验收门槛，Bowerbird 不设这种门槛（Global Constraints「只定结构，不管用途」）；每个部件的面数由 A1 报。
3. **改**：
   - `defineAsset` 改成 `defineModel`，`params` 可以不写。放 `api/define.ts`。
   - 材质：去掉固定的材质编号，改成 `defineMaterial(name, values?)`（放 `api/define.ts`）；`material(obj, 材质或名字)`。只给名字的记 `defined: false`。`colorMap` / `normalMap` 写的是相对源的路径：相对的是调用 `defineMaterial` 的那份源（取调用位置的文件），用 `resolveSourcePath` 得到资产库路径，到 `opts.files` 里取字节放进 `model.images`（`mime` 按文件头判断）；取不到报 `missing-file`，句子里说出材质名和路径。
   - 报错：`LgaError` 改名 `ModelingError`；去掉 `clauses` 字段和句子里的条款编号（原来写「照 AC-05 写 …」的，改成直接说该怎么写）；错误码去掉 `LGA-` 前缀。句子仍是中文，列出现有的名字和最接近的一个。
   - 调用位置：`core/life.ts` 的 `callerSite` 改成按 `sites.prefix` 找调用栈里最靠内的源文件那一帧，行号减 `sites.lineOffset`。
   - 没有 `console`、`performance`：用到的地方去掉或改成返回值（包的类型检查不带这些全局，会直接报出来）。
4. **新写**：
   - `run/run-model.ts`：`runModel`（契约里的签名）。用搬来的 `recordTrace` 跑 `build`；参数先按 `paramsSpec` 的默认值，再盖上 `opts.params`，不是声明过的参数或越界时报错并说出范围；`untilStep` 到了就停。把 `TraceStep` 转成 `StepRecord`，把抛出的错转成 `ModelError`（不是 `ModelingError` 的普通异常：`code: 'thrown'`，句子是它的 `message`，`site` 取调用栈）。入口不是 `defineModel` 的返回值时报 `no-model`。
   - `run/to-built.ts`：把装配树转成 `BuiltModel`。`Assembly` 是 `group`，`Solid` 是 `part`，挂点是 `anchor`，转轴是 `joint`（被它带着动的子树挂在它下面，`matrix` 是支点的位置和朝向，子树里的网格换算到支点的空间）。三角化用搬来的 `triangulate`；法线按硬边分开；UV 用每块面每个角自带的；`triFace`、`faces[].names` 照面的顺序，`faces[].step` 取 `trace.faceSteps`；`edges`、`edgeNames` 照网格的边，一条不落。
5. **测试**：把 `<LGA>/tests/` 里 `core*.test.ts`、`geom-*.test.ts`、`model-*.test.ts`、`assembly-{build,declare,edges,blocks}.test.ts` 改写成 vitest 放进各目录的 `__tests__/`；去掉多级细节、贴图、材质库的断言。新写 `run/__tests__/`：
   - 测试里直接 `import stool from '../../../fixtures/stool.model.ts'`（别名已把 `bowerbird:modeling` 指到 `src/index.ts`），`runModel` 跑出两个部件 `seat`、`leg`，包围盒的高等于参数 `height`（0.45）。高对不上时，先核对内核里 `box`、`cylinder` 的原点约定：是例子写得不对就改 `fixtures/stool.model.ts`，并把改后的例子写进报告（设计文档由 Z1 同步）；不改内核的约定。
   - `untilStep: 0` 只有 `seat`。
   - 把例子里的 `'top'` 改成 `'topp'`：报错带 `closest: 'top'`，`site.line` 是那一行。
   - `params: { height: 0.5 }` 后高是 0.5；`params: { height: 9 }` 报越界；`params: { nope: 1 }` 报没有这个参数。
   - 同一份源跑两次，`BuiltModel` 的各个数组逐字节相同。

**接口**：Consumes S0 的 `contract.ts`、K3 的 `resolveSourcePath`。Produces 契约里 K1 一节的全部名字，占位实现全部换掉。

**已知缺口怎么办**：布尔的次数和面数上限、共面或相接的输入报错，原样搬过来，句子里说清「这两个形状有重合的面，把其中一个挪开一点或改成一个形状」。布尔的上限具体是哪几个数、限的是什么，写进报告（Z1 要写进文档）。LGAsset 那份 39 条的待办清单不在 `<LGA>` 里，调度方看过：它在这个提交上已经标了完成，和内核有关的几条（圆顶 `dome`、挂点记着所在的刚体、多段倒角的角块、「来自细分」的标记往下传、`at` 一组物体）按 LGAsset 自己的记录都已修，就在要搬的这份代码和测试里，照搬即可，不用再对那份清单；超预算报错带面数那一条随面数预算一起不搬。挂点转成 `BuiltModel` 时挂到它所在刚体的节点下（`Anchor` 的 `part`）。搬的时候自己发现的问题逐条列进报告：搬了、带着什么问题。

**验收**：`npx vitest run --project node packages/modeling-kernel` 全绿；`pnpm --filter @bowerbird/modeling-kernel typecheck` 通过；`git grep -n -E "from 'three'|['\"]node:|LGA-|AC-[0-9]|console\.|performance\." -- packages/modeling-kernel/src ':!**/__tests__/**'` 没有结果（退出码 1）。`node:` 只查带引号的，因为契约里有叫 `node` 的参数；测试目录不查，计时的测试要用 `performance`。

**规模**：大。分三次提交：`core` 加 `geom`、`model`、`assembly` 加 `api` 加 `run`。

---

## K2 `glb-writer`：写 GLB

**目标**：`packages/modeling-kernel/src/glb/write.ts`：

```ts
export function writeGlb(model: BuiltModel): Uint8Array
```

**要点**：
- glTF 2.0 的二进制容器。节点和 `model.nodes` 一一对应、顺序相同，`name` 是节点自己的名字，`matrix` 原样（单位矩阵不写）。场景只有一个，根是 `nodes[0]`。
- `part`：一个网格一个图元，`POSITION`（带 `min`、`max`）、`NORMAL`、`TEXCOORD_0`、下标（顶点不到 65536 个用 16 位，否则 32 位）。
- 材质：`name` 原样；`pbrMetallicRoughness` 的 `baseColorFactor` 由 `color` 从 sRGB 换成线性，透明度 1；`roughnessFactor`、`metallicFactor`；有 `colorImage` / `normalImage` 时把图片字节嵌进二进制块，写 `baseColorTexture` / `normalTexture`。
- `joint` 节点的 `extras`：`{ "bowerbird": { "joint": { "kind", "axis", "range" } } }`；`anchor` 节点：`{ "bowerbird": { "anchor": true } }`。
- `asset`：`{ "version": "2.0", "generator": "Bowerbird modeling" }`。
- **同样的输入写出同样的字节**：键的顺序固定，不写时间，JSON 用空格补齐到 4 字节，二进制块用 0 补齐。
- 只用 ECMAScript 和 `TextEncoder`。

**测试**（`glb/__tests__/`）：手工拼一个两部件、一个转轴、一张 2×2 贴图的 `BuiltModel`；写两次字节相同；用 `@bowerbird/three-kit/shared/gltf` 的 `readGltfContainer` 读回，自己核对 JSON：节点名、父子关系、`extras`、材质名、`POSITION` 的 `min` / `max` 等于网格的包围盒；一个 70000 顶点的网格用 32 位下标；总长度是 4 的倍数。

**接口**：Consumes `contract.ts`。Produces `writeGlb`。

**规模**：大。

---

## A1 `analyze`：部件统计、悬空、穿插

**目标**：`packages/modeling-kernel/src/analyze/parts.ts`，都在模型空间里算（用 `contract-util` 的 `worldMatrix`）：

```ts
export function partStats(model: BuiltModel): PartStats[]                                              // PartStats 在 contract.ts
/** 不和任何别的部件接触的部件。两个部件表面最近处不超过 tolerance 就算接触。只有一个部件时返回空。 */
export function floatingParts(model: BuiltModel, opts?: { tolerance?: number }): string[]              // tolerance 默认 0.001 米
/** 互相穿插的部件对：一个的表面进到另一个里面，深过 tolerance。只是贴着的不算。 */
export function intersectingParts(model: BuiltModel, opts?: { tolerance?: number }): Array<[string, string]>
```

**要点**：先用包围盒筛，再做三角形和三角形的距离、相交，和点在不在网格里的判断。自己写，不看 LGAsset。结果按部件全名排序，同样的输入结果相同。`faces` 是面数（`mesh.faces.length`），`triangles` 是三角形数。

**测试**（`analyze/__tests__/`，模型用测试里手工拼的方盒）：两个共用一个面的方盒：不悬空、不穿插；隔 1 厘米：两个都悬空；互相压进 5 毫米：穿插；小方盒整个在大方盒里面：穿插；三个方盒排成一排、中间的和两边都贴着：都不悬空；一根方柱插在比它略大的方孔里、四面各隔 2 毫米而底面贴着：不悬空、不穿插；两个各 2 万个三角形的部件在 2 秒内算完。

**接口**：Consumes `contract.ts`、`contract-util.ts`。Produces 上面三个函数。

**规模**：大。

---

## X1 `sandbox`：Worker、沙箱页面、取输入

**目标**：按 ADR-122、ADR-126 和「已经验证过的」，把「给一份源的文本，拿回 `RunOutcome`」做成网页里能用的一个函数。

1. **Worker**（`plugins/modeling/src/sandbox-worker/`，由 `scripts/build-worker.mjs` 打成 `dist/sandbox-worker.js`）：
   - `transform.ts`：`toCommonJs(path: string, text: string): { ok: true; code: string } | { ok: false; error: ModelError }`，用 sucrase（`transforms: ['typescript', 'imports']`），保持行号不变；语法错转成 `ModelError`（`code: 'syntax'`，带行列）。
   - `link.ts`：`evaluateEntry(sources: Record<string, string /* 已转好的 JS */>, entry: string, builtins: Record<string, unknown>): unknown`。每份源用 `new Function('require', 'module', 'exports', 代码 + '\n//# sourceURL=bbsrc:///' + 路径)` 求值一次并缓存；`require('bowerbird:modeling')` 给 `builtins['bowerbird:modeling']`；相对路径用 `resolveSourcePath` 找到 `sources` 里的另一份；别的说明符一律报错「只能引 bowerbird:modeling 和资产库里别的 *.model.ts」；循环引用报错并列出这一圈。返回入口的默认导出。
   - `entry.ts`：收到 `RunInput`，依次 `toCommonJs`、`evaluateEntry`、`runModel(默认导出, { entry, files, params, untilStep, sites: { prefix: 'bbsrc:///', lineOffset: 2 } })`，补上 `ms`，把结果发回去，类型化数组用转移的方式。开始前把 `Date.now`、`performance.now` 换成返回固定值，`Math.random` 换成抛错「源里不能用不带种子的随机数」。`builtins` 是 `{ 'bowerbird:modeling': 包入口 @bowerbird/modeling-kernel 的全部导出 }`；`runModel` 从 `@bowerbird/modeling-kernel/run/run-model` 引。`sucrase` 和内核只打进 Worker，留在 `devDependencies`（S0c 已经让依赖那条测试不看这个目录）。
2. **沙箱页面**（`plugins/modeling/src/server/sandbox/page.ts`，S0b 放了占位；`SANDBOX_POLICY`、`sandboxRoute` 和三个响应头不动）：把 `sandboxPage()` 换成真的页面。全文是固定的字符串，里面一段内联脚本，做这几件事：
   - 加载完向父页面发 `ready`。只认 `event.source === window.parent` 的消息；自己就是顶层页面时什么都不做。
   - 收到 `init`（带 Worker 的文本）：用它建 Blob 地址，留着。
   - 收到 `run`（带编号、`RunInput`、时限毫秒数）：开一个新的 Worker，把 `RunInput` 转给它（类型化数组用转移的方式）；Worker 回话就把结果连同编号发回父页面，并结束这个 Worker；Worker 自己出错（`error` 事件）回 `code: 'worker'` 的结果；到时限还没回话就 `terminate()`，回 `code: 'timeout'` 的结果。
   - 收到 `cancel`（带编号）：结束那个 Worker，不回话。
   - 这段脚本的文本里不出现 `new Function`、`eval(`、`import(`：它用不着，而且 U1 的验收会在 `src/server` 下搜这几个词。
3. **宿主**（`plugins/modeling/src/web/sandbox/`）：
   - `protocol.ts`：父页面和沙箱页面之间那几种消息的类型（`ready`、`init`、`run`、`result`、`cancel`），宿主这一侧用；沙箱页面里的脚本是字符串，照同样的字段名写。
   - `host.ts`：`createSandbox(opts: { pageUrl: string; workerUrl: string }): Sandbox`，`Sandbox = { run(input: RunInput, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<RunOutcome>; dispose(): void }`。第一次用时：建一个 `sandbox="allow-scripts"`、不显示、`src` 为 `pageUrl` 的框架，等它的 `ready`（最多 10 秒，等不到回 `code: 'sandbox'` 的结果，句子里说沙箱页面没有加载出来、要在这个资产库里启用建模插件）；取 `workerUrl` 的文本，用 `init` 交给它。每次 `run` 发一条 `run`，等同编号的 `result`。框架在 `timeoutMs` 再加 2 秒后还没回话，就把框架拆掉重建并回 `timeout`。`signal` 取消时发 `cancel` 并回 `code: 'cancelled'` 的结果。只认 `event.source` 是这个框架窗口的消息；向框架发消息时目标来源写 `'*'`（它的来源是 `null`，写不出别的）。`pageUrl` 取 `shell.api.plugins.routeUrl('bowerbird.modeling', 'sandbox') + '?library=' + encodeURIComponent(shell.library.id)`；`workerUrl` 取 `new URL('sandbox-worker.js', import.meta.url).href`，写法照 `packages/three-kit/src/web/lookdev/catalog.ts` 里取 HDR 的那一处。
   - `collect.ts`：`collectInput(shell: ShellApi, asset: Pick<AssetDetail, 'id' | 'path'>, entryText: string, opts?: { signal?: AbortSignal }): Promise<{ sources: Record<string, string>; files: Record<string, Uint8Array>; missing: string[] }>`。用 `readSourceInfo` 逐层找出引用的源和点名的文件，按路径取：`assetAt`（`@bowerbird/three-kit/web/lookdev/catalog`）找到资产，`shell.api.assets.get` 取详情，再 `shell.fileSource(detail).fetch()`。找不到的进 `missing`。
   - `run.ts`：`runSource(shell: ShellApi, asset: AssetDetail, text: string, opts?: { params?: Record<string, number>; untilStep?: number; signal?: AbortSignal }): Promise<RunOutcome>`。整页共用一个沙箱。`missing` 不空时不运行，直接回 `code: 'missing-file'` 并列出路径。时限：`shell.api.plugins.librarySettings(shell.library.id, 'bowerbird.modeling')` 返回值的 `values.runTimeoutSeconds`，不是数字时用 20。
   - `sandbox/i18n.ts`：这一层自己的句子（超时、缺文件）。

**测试**：
- 单测（node）：`link.ts`（两份源互相引用、引不存在的、循环引用、引 `fs` 被拒；源里第 3 行抛的错，调用栈里能找到 `bbsrc:///<路径>:5`，即行号多 2）；`transform.ts`（去掉类型后每一行还在原来的行号；语法错的行列）。内核用测试里的假 `builtins`。
- 单测（node，`src/server/sandbox/__tests__/page.test.ts`，在 S0b 那份上加）：页面只有一个脚本块；页面文本里没有 `new Function`、`eval(`、`import(`；带任意查询参数和请求头去调，正文都相同。
- 单测（web，文件名 `host.test.tsx`，只在 web 项目里跑）：`host.ts` 用假的框架测：等到 `ready` 才发 `init`、等不到 `ready` 回 `sandbox`、超时、「不认别的窗口的消息」、`signal` 取消。
- e2e（`e2e/tests/m-modeling-sandbox.spec.ts`，用 `startModeling()`；主 loop 在波次 2 合入后跑，那时页面上才有地方显示）：
  - 逃逸：测试自己起一个只数请求的服务器（`node:http`，`127.0.0.1` 随机端口，任何请求都回 204 并带 `Access-Control-Allow-Origin: *`）。把 `packages/modeling-kernel/fixtures/escape.model.ts` 文本里的 `http://bowerbird.invalid` 换成它的地址，写成库里的 `modeling/escape-live.model.ts`，扫描，打开它：页面上的报错里三项都写着「拦住了」；再等 1 秒，计数还是 0；然后测试进程自己请求一次这个地址，计数变成 1（证明计数器是好的）。
  - 沙箱页面：测试进程直接请求沙箱页面的地址，响应头里的 `Content-Security-Policy` 和 Global Constraints 里那一句逐字相同；在一个新标签页里直接打开这个地址，`self.origin` 是 `'null'`。
  - 超时：打开 `modeling/runaway.model.ts`，把时限设成 2 秒，出现「运行超时」，页面还能点别处。

**接口**：Consumes `RunInput`、`RunOutcome`、`ModelError`、`runModel`、`readSourceInfo`、`resolveSourcePath`，S0b 的 `SANDBOX_POLICY`、`sandboxRoute`。Produces `createSandbox`、`collectInput`、`runSource`（R1、E2 用）。

**合入后**：Worker 里多了 `sucrase`，主 loop 跑 `pnpm notices` 后 `THIRD_PARTY_NOTICES.md` 会变，照每波的步骤一起提交。

**规模**：大。

---

## B1 `bb-build`：通用的生成成品

**目标**（ADR-123，和建模无关）：

1. **出图页**（`packages/web/src/render/render-page.ts`）：地址多一个 `mode=build`（`RenderQuery` 加 `mode?: 'build'`）。这时找格式的 `build`，没有就回 `unsupported`；调用 `view.build(asset, source, { params, shell })`，把每个产出经 `__bowerbirdFrame` 发成 `{ kind: 'file', index, name, role?, data /* base64 */ }`（`FrameMessage` 加这一种），最后发 `done` 带摘要。`name` 里有 `/`、`\`、`..` 或是空的，回 `build_failed`。插件抛错回 `build_failed`，句子是插件自己的。
2. **命令行的浏览器驱动**（`packages/cli/src/render.ts`）：`createBrowserRenderer` 返回的对象多一个 `build(req: { baseUrl: string; library: string; id: string; params: Record<string, unknown>; actorHeader?: string }): Promise<{ files: Array<{ name: string; role?: string; data: Uint8Array }>; summary: { lines: string[]; data: Record<string, unknown>; warnings: string[] } | null }>`（请求里别的字段照同文件里出图请求的写法）。`packages/mcp/src/capabilities.ts` 的 `Renderer` 类型加上可选的 `build`。
3. **写成品**（新文件 `packages/schema/src/products.ts`；`packages/schema/package.json` 的 `exports` 加 `"./products"`，写法照 `"./locale"`；不从 `index.ts` 再导出，网页里的插件按 `@bowerbird/schema/products` 引它，只打进这一个文件）：

   ```ts
   import type { ApiClient } from './client.js'
   export interface ProductFile { name: string; role?: string; data: Uint8Array | Blob }
   export type ProductResult =
     | { name: string; path: string; id: string; outcome: 'registered' | 'replaced' | 'unchanged' }
     | { name: string; path: string; outcome: 'refused'; reason: 'not-a-product' }
   export function writeProducts(client: ApiClient, lib: string, sourceId: string, files: ProductFile[], opts: { method: string; note?: string }): Promise<ProductResult[]>
   ```

   这个文件只 `import type`，不引 zod。每个文件的路径是源所在的文件夹加 `name`。按路径找资产的查法照 `packages/three-kit/src/web/lookdev/catalog.ts` 里 `assetAt` 背后列文件夹的那个查询。规则：
   - 那里没有资产：`client.assets.register`，`folder` 是源的文件夹、`name` 是文件名，`relations` 是 `{ type: 'source', to: sourceId, role }` 加上源的每一条归属关系，`provenance: { method: opts.method }`。结果 `registered`。
   - 那里有资产、它有指向 `sourceId` 的来源关系：`client.assets.replaceContent`（备注用 `opts.note`，没给用 `opts.method`）；返回的内容指纹和替换前一样是 `unchanged`，不一样是 `replaced`。然后 `client.relations.acknowledge(lib, 成品, sourceId)`。源的归属关系和成品的不一样时用 `client.assets.apply` 加上缺的、去掉多的。
   - 那里有资产、但没有指向 `sourceId` 的来源关系：不写，结果 `refused`。
4. **能力 `build`**（`packages/mcp/src/capabilities.ts`，标题「生成成品」）：参数 `ref`（位置参数，GUID 或路径）、`param`（可重复，名=值）、`params`（JSON 对象），取法照 `render`。先对源所在的路径做一次扫描对账（照同文件里 `rescan` 能力的 `run`），再 `renderer.build`，再 `writeProducts(…, { method: '<这个资产格式所属的插件标识>/build' })`。
   - 文字输出：先是摘要各行和提醒，再每个文件一行：「已登记 <路径>」「已替换 <路径>」「没变 <路径>」「没写 <路径>：同名的文件不是这份源生成的」。有 `refused` 时 `failed: true`。
   - `--json`：`{ id, name, params, summary, products }`。
   - 没有浏览器、命令自己打开资产库时还没识别过格式，这两种报错同 `render`。说明文字写明它会写资产库：在这个资产旁边登记或替换由它生成的文件，不删任何东西。
5. 错误码：`packages/schema/src/api.ts` 里 `render_failed: 422` 的旁边加 `build_failed: 422`。

**测试**：`render-page.test.ts`（build 走法：发出 `file` 和 `done`；格式没有 `build` 回 `unsupported`；名字带 `/` 被拒；插件抛错的句子原样；不带 `mode` 时行为和原来逐条相同）；`render.test.ts`（驱动收齐文件，照同文件里出图的测法）；`products.test.ts` 用假的 `ApiClient` 把三条规则各走一遍，外加「内容相同但源变了：结果 `unchanged`、仍然 `acknowledge`」「源多了一条归属：成品跟着加」「两个文件一个登记一个被拒：各有各的结果」；能力的测试照同目录里 `render` 的测法，核对四种文字和 `failed`；`render` 能力的测试一条不改、全过。

**接口**：Consumes S0 的 `BuildOutput`、`BuildResult`、`BuildOptions`、`FormatView.build`。Produces `writeProducts`、`ProductFile`、`ProductResult`（E2 用）、命令 `bb build` 与 MCP 工具 `bb_build`（R1 的 e2e 用）。

**规模**：大。

---

## U1 `server`：识别、读源、关系、摘要

**目标**：`plugins/modeling/src/server/source.ts` 加 `src/server.ts` 里登记格式 `model-source`。**不运行源**。`src/server.ts` 里 S0b 加的那一行 `ctx.register.route(sandboxRoute)` 留着；`src/server/sandbox/` 是 X1 的，不动。读源的函数按 `@bowerbird/modeling-kernel/static/read-source` 引（不带后缀，不引包入口）。`plugins/modeling/package.json` 里把 `@bowerbird/modeling-kernel` 从 `devDependencies` 挪到 `dependencies`，跑 `pnpm install`，`pnpm-lock.yaml` 一起提交（规则见 Global Constraints）。

- `match(file)`：不是包、文件名以 `.model.ts` 结尾、文件头是文本（判断照 `plugins/scene/src/server/scene.ts` 的 `looksLikeText`）、并且 `readSourceInfo(文件头的文本).isModelSource` 为真，才认领（`confidence: 1`）。
- `probe(asset)`：读全文（上限 1 MiB，超过报「<文件名> 超过大小上限」），`readSourceInfo`。`tech`：`params`（个数）、`imports`（个数）、`hasModel`（布尔）。`badge`：有模型且有参数时是「N 个参数」，没有默认导出的模型时「只供引用」。`relations`：每个 `imports`、`files` 用 `resolveSourcePath` 解析成资产库路径后各一条，关系类型照场景插件对成员模型的写法（`plugins/scene/src/server/scene.ts` 的 `probe`）。`text`：源的全文，供搜索。
- `summarize(asset)`：名字、每个参数的默认值和范围、引用了哪些文件，各一行。
- `renderInputs(asset)`：引用的每份源和每个数据文件的路径各一项，加上运行时限的设置值，这样引用的文件或时限变了缩略图会重画（写法照场景插件的 `renderInputs`）。
- `tests/contract/plugins.contract.test.ts`：`PLUGINS` 表加 `'bowerbird.modeling'`（`dir: 'plugins/modeling'`、`registers: { formats: ['model-source'] }`、样例用 `packages/modeling-kernel/fixtures/stool.model.ts` 的文本，核对 `format`、`tech`、`badge`、`summary`）；`HOSTILE` 表加 `'bowerbird.modeling'`：`runaway.model.ts` 的文本、一份 2 MiB 的源、一份只有 `import … from 'bowerbird:modeling'` 后面跟 20 万个 `(` 的源。

**测试**（`plugins/modeling/src/server/__tests__/`）：只认符合条件的文件（`x.model.ts` 但没有那句 import 的不认；二进制的 `.ts` 不认；名字是 `x.model.ts` 的包不认；普通的 `x.ts` 不认）；`probe` 对三份样例的结果；`runaway.model.ts`、`escape.model.ts` 照常识别，测试在 2 秒内结束。另跑 `npx vitest run --project node tests/contract`。

**验收**：上面的测试全过；`git grep -n -E "new Function|eval\(|import\(|node:vm" plugins/modeling/src/server plugins/modeling/src/server.ts` 没有结果；`npx vitest run --project node packages/cli/src/package.test.ts` 通过（依赖那一条）。

**接口**：Consumes K3 的 `readSourceInfo`、`resolveSourcePath`。Produces 资产的 `format === 'model-source'`、`tech.hasModel`（R1、E2 用）。

**规模**：大。

---

## V1 `viewport`：三维显示、四视图拼图、点选

**目标**：`plugins/modeling/src/web/scene/`：把一份 `BuiltModel` 画出来、出图、点选。不碰 React，不知道沙箱。舞台、预览设定、LookDev、四视图机位都用 `@bowerbird/three-kit`（先读 `packages/three-kit/src/web/three/stage.ts`、`web/render.ts`、`web/thumbnail.ts`、`web/lib/turnaround.ts`、`web/lib/measure.ts`，照模型插件的用法）。

```ts
export type ViewKey = 'front' | 'side' | 'back' | 'top' | 'persp'
export type Shading = 'preview' | 'solid' | 'wire' | 'id'
export interface PickHit { part: string; face: number; faceNames: readonly string[]; step: number; point: Vec3 }
export interface EdgeHit { part: string; edge: number; names: readonly string[] }
export interface ModelStage {
  setModel(model: BuiltModel | null): void
  setShading(mode: Shading, idColors?: Readonly<Record<string, string>>): void   // idColors：部件全名 → '#rrggbb'；没给的按全名排序后从 ID_PALETTE 里依次取
  setVisible(paths: ReadonlySet<string> | null): void                             // null：全部显示
  setHighlight(sel: { part?: string; faces?: readonly number[] } | null): void
  view(key: ViewKey, orbit?: { yaw: number; pitch: number; distance: number }): void
  resize(width: number, height: number): void
  pick(x: number, y: number): PickHit | null                                      // 画布像素
  pickEdge(x: number, y: number, radius?: number): EdgeHit | null                 // 离这个像素最近、且不超过 radius（默认 6）像素的边
  toPng(): Promise<Blob>
  dispose(): void
}
// path（S2a 加的，三个函数都有）：这份源在资产库里的路径，预览外观按它所在的文件夹取（ADR-114）；不给就取全库那一层
export function createModelStage(canvas: HTMLCanvasElement | OffscreenCanvas, opts: { shell: ShellApi; libraryId: string; path?: string }): Promise<ModelStage>
/** 一张视图。ruler：正交视图里画标尺和总尺寸线，数字是米。cross：在这个像素上画十字。 */
export function renderView(model: BuiltModel, opts: { shell: ShellApi; libraryId: string; path?: string; view: ViewKey; shading: Shading; width: number; height: number; ruler?: boolean; only?: string; idColors?: Readonly<Record<string, string>>; cross?: { x: number; y: number } }): Promise<{ png: Blob; pick(x: number, y: number): PickHit | null; pickEdge(x: number, y: number, radius?: number): EdgeHit | null }>
/** 拼图：左边 2×2 是正、侧、背、顶，右边一列是斜视图；宽高比 3:2。 */
export function renderSheet(model: BuiltModel, opts: { shell: ShellApi; libraryId: string; path?: string; shading: Shading; width: number; height: number; idColors?: Readonly<Record<string, string>> }): Promise<Blob>
export function toGeometry(mesh: BuiltMesh): import('three').BufferGeometry
export const ID_PALETTE: readonly string[]                                         // 24 个互相分得开的颜色
```

**要点**：
- 正交机位用 `VIEW_DIR`、`viewBasis`（`@bowerbird/three-kit/web/lib/turnaround`），和模型查看器的四视图同向。正交视图按模型的包围盒留一成边距取景，拼图里四个视图同一个比例。
- `preview` 用模型查看器同一套预览设定（取法照 `packages/three-kit/src/web/thumbnail.ts`）；`solid` 是不受环境影响的灰色加一盏跟着镜头的灯；`wire` 画 `mesh.edges`（长度为 0 时退回画三角形的边）；`id` 每个部件一种不受光的平色，不做抗锯齿、不做色调映射（颜色要原样落到像素上）。
- 贴图：`BuiltMaterial.colorImage` / `normalImage` 从 `model.images` 的字节建纹理。
- 点选：用 three.js 的射线在 CPU 上算，不靠读像素；命中的三角形经 `triFace` 得到面，再得名字和步骤。
- 标尺、尺寸线、十字、格子标题用 2D 画布叠在渲染结果上。文字进 `scene/i18n.ts`。
- `only` 给了部件全名时只显示它，并对着它取景。

**测试**（jsdom，不要真的 WebGL）：`toGeometry` 的顶点数、下标；取景的数学（方盒在四个正交视图里的屏幕范围，和 `viewExtent` 的结果一致）；`pick` 对着一个手工拼的两部件模型，点在各自范围内得到各自的部件和面名，点在外面得 `null`；`pickEdge` 点在一条棱上得到它的名字，离所有的边都远时得 `null`；拼图的版面（各格的位置和大小加起来铺满整张图）；`ID_PALETTE` 任意两个颜色的 RGB 直线距离不小于 48。真正的渲染由 R1、E2 的 e2e 覆盖。

**接口**：Consumes `contract.ts`、`contract-util.ts`、three-kit。Produces 上面全部导出（R1、E2、D2 用）。

**规模**：大。

---

## T1 `panels`：大纲、步骤、属性、源四个面板

**目标**：四个只管显示和发事件的 React 部件，放 `plugins/modeling/src/web/panels/`。不碰三维、不读文件、不知道沙箱；数据从属性进来，交互从回调出去。外观沿用外壳的主题和开发包里的界面部件（看 `plugins/scene/src/web/workspace/` 的写法）。

- `Outliner`：`{ model: BuiltModel | null; selected: string | null; hidden: ReadonlySet<string>; solo: string | null; onSelect(path: string | null): void; onToggleHidden(path: string): void; onSolo(path: string | null): void }`。按 `nodes` 的父子关系画树，能折叠；`part`、`group`、`anchor`、`joint` 各一种图标；每行右边是材质名、显示隐藏、单独查看。行带 `data-part="<全名>"`。
- `StepList`：`{ steps: readonly StepRecord[]; current: number | null; error: ModelError | null; onStep(index: number | null): void }`。按 `parts[0]` 的部件分组，每行是序号、`label`、行号；当前那一步描边；出错的那一步标红并显示句子；「回到最后」把 `current` 置空。行带 `data-step="<序号>"`。
- `Properties`：`{ part: PartStats | null; site: SourceSite | null; paramsSpec: ParamsSpec; values: Readonly<Record<string, number>>; dirty: ReadonlySet<string>; canWriteBack(name: string): boolean; onParam(name: string, value: number): void; onWriteBack(name: string): void; onResetParams(): void; onGoToSite(site: SourceSite): void }`。上半是选中部件的名字、材质、尺寸（宽、高、深，米，三位小数）、面数、源里哪一行（点了跳过去）；下半每个参数一行滑块加数字框，改过的显示「写回」，`canWriteBack` 为假时按钮禁用并说明「这个参数的默认值不是一个数字，要改就改源」。
- `SourcePanel`：`{ text: string; onChange(text: string): void; readOnly: boolean; highlightLine: number | null; errorLine: number | null; errorMessage: string | null; dirty: boolean; onSave(): void; onLine(line: number): void; scrollToLine: number | null }`。一个带行号栏的等宽文本框：不做语法高亮；当前步骤那一行和出错那一行各一种底色；出错的句子贴在那一行下面；`⌘/Ctrl+S` 调 `onSave`；点行号调 `onLine`；Tab 键插入两个空格。根元素带 `data-model-source`。
- 类型从 `@bowerbird/modeling-kernel/contract` 用 `import type` 引入。文案进 `panels/i18n.ts`。

**测试**（jsdom，`panels/__tests__/`）：每个部件的每个回调各触发一次；`Outliner` 折叠后子行不在；`StepList` 出错行带句子；`Properties` 的写回按钮在两种情况下的状态；`SourcePanel` 按 `⌘S` 触发保存、按 Tab 插入两个空格、`readOnly` 时改不动。

**接口**：Consumes `contract.ts`。Produces 四个部件及其属性类型（E2 用）。

**规模**：大。

---

## S1b `wave-1-fix`：波次 1 合入后补的

**目标**：波次 1 的八张卡都合入以后、交回之前，补下面四处，提交在集成分支上。主 loop 直接做，或派一个子 Agent 做（文件集见波次表）。前两处是 ADR-127。**第 1 处单独一个提交**：它不依赖建模插件，以后可能单独挑到 `main`。

### 1. 命令的浏览器不关策略

`packages/cli/src/render.ts`：

- `browser.newContext(…)` 的参数里去掉 `bypassCSP: true`。
- 去掉以后，原来的等法不能用（见「已经验证过的」）。把 `settle` 里的这两句
  ```ts
  await page.waitForFunction('window.__bowerbirdRender !== undefined', null, { timeout: 0 })
  return await page.evaluate<PageOutcome>('window.__bowerbirdRender')
  ```
  换成一次求值：
  ```ts
  /**
   * Waits in the page for the render page's outcome, in ONE evaluation. The page keeps its content security policy
   * (ADR-127), which forbids making code from strings; only this one evaluation is exempt, so nothing may be
   * evaluated again later (page.waitForFunction with a string does that on every poll, and fails).
   */
  const PAGE_OUTCOME = "new Promise(resolve => { const look = () => window.__bowerbirdRender !== undefined ? resolve(window.__bowerbirdRender) : setTimeout(look, 50); look() })"
  ```
  ```ts
  return await page.evaluate<PageOutcome>(PAGE_OUTCOME)
  ```
  外面那层 `while` 和 `transient` 的重试不动。
- `newContext` 上面那行注释改成说明：页面保留自己的内容安全策略，沙箱的断网和外壳的策略都靠它（ADR-126、ADR-127），所以这里不能开 `bypassCSP`，也不能用会反复求值的 `waitForFunction`。

`packages/cli/src/render.test.ts`：`fakeBrowser` 把传给 `newContext` 的参数记进 `state`，记下对页面求值过的每一段文本，并去掉假页面上的 `waitForFunction`（再有人调它，测试就以「不是函数」失败）。加一条测试：`newContext` 的参数里没有 `bypassCSP` 这个键；除了查 WebGL 的那一次，对页面只求值了一次，文本里有 `__bowerbirdRender`。

### 2. Worker 先自检断网

新文件 `plugins/modeling/src/sandbox-worker/self-check.ts`：

```ts
export type NetworkCheck = { ok: true } | { ok: false; reason: string }
/** 断网自检（ADR-127）：两件不出本机、内容安全策略生效时一定当场抛错的事。有一件做成了就不通过。 */
export function checkNetworkCut(scope: { XMLHttpRequest?: unknown; importScripts?: unknown }): NetworkCheck
```

- `scope.XMLHttpRequest`、`scope.importScripts` 有一个不是函数：`{ ok: false, reason: '这个环境没有 XMLHttpRequest 或 importScripts，检查不了' }`。
- 第一件：`new scope.XMLHttpRequest()`，`open('GET', 'data:text/plain,bowerbird', false)`，`send()`。`send` 没抛错，记下 `XMLHttpRequest`。
- 第二件：`scope.importScripts('data:text/javascript,')`。没抛错，记下 `importScripts`。
- 两件各包各的 `try`，互不影响。都抛了错：`{ ok: true }`。否则 `{ ok: false, reason: '<记下的名字用顿号连起来> 没被拦住' }`。

`execute.ts`：`ExecuteDeps` 加必填的 `checkNetwork: () => NetworkCheck`。`execute` 一进来先调它，在 `toCommonJs` 之前，任何源都还没碰。没通过就返回失败的结果：`code: 'sandbox-unsafe'`，`site: null`，`step: null`，句子是

> 沙箱的断网没有生效（<reason>），为了安全没有运行模型源。这张页面的内容安全策略没起作用：可能是浏览器扩展或代理改了响应头，也可能是控制浏览器的程序关掉了策略。

`entry.ts`：给 `execute` 传 `checkNetwork: () => checkNetworkCut(self)`（类型对不上就照 `sealClocks` 那一句的写法转一下）。

单测（node）：

- `__tests__/self-check.test.ts`：两件都抛错时通过；`send` 不抛错时 `reason` 是「XMLHttpRequest 没被拦住」；`importScripts` 不抛错时是「importScripts 没被拦住」；两件都不抛错时两个名字都在；缺接口时不通过。用假的 `XMLHttpRequest` 类和假的 `importScripts`，并核对两次调用的参数就是上面写的地址。
- `__tests__/execute.test.ts`：现有用例的 `deps` 补上 `checkNetwork: () => ({ ok: true })`。加一条：`checkNetwork` 不通过时结果是 `sandbox-unsafe`，`runModel` 一次都没被调用；源的第一行是 `throw new Error('不该运行')`，结果里没有这句话。

### 3. 路径里带空白的源也要有行号

`//# sourceURL=` 后面的名字带空白时 V8 不认（见「已经验证过的」），这样的源报错没有位置，每一步的记录也没有位置。

新文件 `packages/modeling-kernel/src/static/source-url.ts`（Worker 引 `@bowerbird/modeling-kernel/static/source-url`，内核里用相对路径引）：

```ts
/** A library path as it is written after `//# sourceURL=<prefix>`: each segment percent-encoded, so that no whitespace, quote or bracket is left in it. */
export function sourceUrlPath(path: string): string {
  return path.split('/').map(segment => {
    try { return encodeURIComponent(segment).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()) } catch { return segment }
  }).join('/')
}
/** The other way: a stack frame's file name with the prefix taken off → the library path. What cannot be decoded is handed back as it is. */
export function pathFromSourceUrl(text: string): string {
  try { return decodeURIComponent(text) } catch { return text }
}
```

- `plugins/modeling/src/sandbox-worker/link.ts`：写 `sourceURL` 的那一句改成 `SOURCE_URL_PREFIX + sourceUrlPath(path)`；`siteInFrame` 取出的文件名过一遍 `pathFromSourceUrl`。文件头的说明跟着改。
- 内核：K1 搬来的 `core/life.ts` 里拆调用栈的那个函数（原名 `stackFrames`；`callerSite` 和每一步的记录都经过它）去掉 `sites.prefix` 以后，文件名过一遍 `pathFromSourceUrl`。
- `packages/modeling-kernel/src/run/run-model.ts`：`sites` 那一行的注释改成「调用栈里以 prefix 开头的文件名就是源；去掉 prefix、用 `pathFromSourceUrl` 解回去得路径，行号减 lineOffset」。

单测（node）：

- `packages/modeling-kernel/src/static/__tests__/source-url.test.ts`：下面每条路径，编码后不含空白、`'`、`"`、`(`、`)`，解回去和原来一样：`props/stool.model.ts`、`props/my chair/x.model.ts`、`props/it's/x.model.ts`、`props/a"b/x.model.ts`、`道具/凳子 (1).model.ts`、`props/a#b?c/x.model.ts`、`props/a:3:4/x.model.ts`、`props/100%/x.model.ts`、`props/%20/x.model.ts`、带制表符的、带不换行空格（` `）的、带全角空格（`　`）的。`pathFromSourceUrl('100%')` 返回 `'100%'`（解不了，照原样）。`sourceUrlPath('a/\ud800/b')` 不抛错。
- `plugins/modeling/src/sandbox-worker/__tests__/link.test.ts`：加一条，源的路径是 `道具/凳子 (1).model.ts`，第 3 行抛错，`siteOf` 给出的 `file` 是这个路径、`line` 是 3。
- 内核里测调用位置的那个文件（K1 写的）：照它现有用例的做法加一条，源在调用栈里的名字是 `sites.prefix + sourceUrlPath('道具/凳子 (1).model.ts')`，核对这一步的记录里 `site.file` 是 `道具/凳子 (1).model.ts`，行号和现有用例一样对。

### 4. `build_failed` 的界面文字

`packages/web/src/i18n/{zh,en,ja,ko}/shell.ts`，各在 `'err.code.render_failed'` 的旁边加一条 `'err.code.build_failed'`：

| 语言 | 文字 |
|---|---|
| zh | `生成成品失败` |
| en | `The output file could not be made` |
| ja | `出力ファイルを作れませんでした` |
| ko | `출력 파일을 만들지 못했어요` |

**验收**：

- `npx vitest run --project node packages/cli/src/render.test.ts plugins/modeling/src/sandbox-worker packages/modeling-kernel` 通过。
- `npx vitest run --project web packages/web/src/lib/i18n.test.ts` 通过（四种语言的键一样多）。
- `git grep -n -E "bypassCSP\s*:" -- packages plugins e2e` 没有结果（退出码 1）。
- `git grep -n "waitForFunction" -- packages/cli/src/render.ts` 没有结果，或者只在注释里。
- 再跑一遍「每波合入后主 loop 做的」那一组。

**交回以后调度方做的**（不通过不派波次 2）：在测试机上跑 `e2e/tests/b-scene-render.spec.ts`、`e2e/tests/b-preview-look.spec.ts`，和 `e2e/tests/m-modeling-sandbox.spec.ts` 里不靠页面显示结果的那一条（沙箱页面的策略头和来源），确认不关策略以后原有格式的 `bb render` 照常出图。`m-modeling-sandbox.spec.ts` 的另外两条（逃逸、超时）要页面上有地方显示运行结果，波次 2 合入后才跑得了（X1 卡里写着）；这一条原先把整个文件都列了进来，是写错了。

**2026-12-13 跑过**（测试机，node 24.22.1，分支在 `66f177f`）：`b-scene-render` 6 条、`b-preview-look` 9 条、沙箱页面那 1 条全过；逃逸、超时两条如上所说还跑不了（页面上只有占位的查看器）。沙箱在真浏览器里的运行另有两处证据：`packages/cli/src/render.test.ts` 里真浏览器的 5 条，和调度方用构建出来的 `dist/sandbox-worker.js`、真的沙箱页面做的实测（见「已经验证过的」）。

**接口**：Consumes `execute`、`ExecuteDeps`、`siteOf`、`SOURCE_URL_PREFIX`（X1）；K1 搬来的拆调用栈的函数。Produces `checkNetworkCut`、`NetworkCheck`；`sourceUrlPath`、`pathFromSourceUrl`；错误码 `sandbox-unsafe`（R1 的浏览器测试用）。

**规模**：大（一半是测试）。先写会失败的测试，再改。

---

## S2a `wave-2-prep`：审核波次 1 后补的

审核波次 1 查出两处和既有约定（ADR-114：各处按同一个顺序取预览设定）对不上，都出在预览外观上；另有声明文件里的一行要改。主 loop 直接做（或派一个子 Agent），合入集成分支以后再派 R1、E2：它们要用这里加的参数。

### 1. 预览外观按源所在的文件夹取

**现状**：`plugins/modeling/src/web/scene/look.ts` 的 `previewLookId(shell, libraryId)` 用空路径调 `previewLookFor('', …)`，只取得到全库那一层。`lookdevByFolder` 给某个文件夹配的外观，对这个文件夹里的模型源不起作用，而它旁边的成品 GLB 是按文件夹取的（`packages/three-kit/src/web/lookdev/preview-look.ts` 的 `previewLook`）。原因是 V1 的契约里没有路径，不是 V1 做错了。

**改法**（只加可选项，已有的调用不用改）：

- `look.ts`：`previewLookId(shell: ShellApi, libraryId: string, path = ''): Promise<string>`，把 `path` 传给 `previewLookFor`。文件头的说明跟着改。
- `render.ts`：`createModelStage`、`renderView`、`renderSheet` 的 `opts` 各加 `path?: string`（这份源在资产库里的路径；不给就取全库那一层），传给 `previewLookId`，并经 `stage.ts` 的 `ViewportOptions`（加 `path?: string`）传到 `LookdevScene.create(…)` 那一处，替掉现在写死的 `path: ''`。
- 新测试 `web/scene/__tests__/look.test.ts`（纯逻辑，`shell.settingsOf` 用假的）：设置是 `{ lookdev: 'builtin:night', lookdevByFolder: [{ folder: 'props', lookdev: 'builtin:sunset' }] }` 时，`previewLookId(shell, lib, 'props/chair/stool.model.ts')` 得 `builtin:sunset`，`previewLookId(shell, lib, 'ui/x.model.ts')` 和不给路径都得 `builtin:night`；同一个文件夹列了两次时抛 `PreviewLookError`；`settingsOf` 和 `librarySettings` 都读不到时抛 `LookSettingsError`。
- `__tests__/stage.test.tsx` 加一条：`createModelStage(canvas, { shell, libraryId, path: 'props/stool.model.ts' })` 取的是 `props` 那一行的外观（照这个文件里现有的假件看解析出来的外观 id）。

### 2. 预览设定变了，缩略图要重画

**现状**：`plugins/modeling/src/server/source.ts` 的 `renderInputs` 只列了引用的文件和运行时限。改了全库或文件夹的预览外观、改了「缩略图」那一档（`studio` / `preview` / `full`），模型源的缩略图不会重画，旁边成品 GLB 的会。

**改法**（照场景插件）：

- 新文件 `plugins/modeling/src/server/settings.ts`：`modelSettings(ctx: Pick<PluginContext, 'settingsOf'>): SettingsReader`，读 `ctx.settingsOf('bowerbird.model')`，写法照 `plugins/scene/src/server/settings.ts`（清单里已经声明了 `reads.settings: ['bowerbird.model']`）。
- `source.ts`：`ModelSourceContext` 加 `modelSettings: SettingsReader`（模型插件的库级设置）；`renderInputs` 在现有两类之后接上 three-kit 的那一份：`import { renderInputs as lookRenderInputs } from '@bowerbird/three-kit/server/render-inputs'`，`out.push(...await lookRenderInputs({ settings: ctx.modelSettings, library: ctx.library }, asset.path))`。`ModelSourceContext.library` 的类型放宽到那个函数要的（照 `plugins/scene/src/server/scene.ts` 的写法）。
- `server.ts`：`modelSourceHandler({ library: ctx.library, settings: ctx.settings, modelSettings: modelSettings(ctx) })`。
- `package.json`：`@bowerbird/three-kit` 从 `devDependencies` 挪到 `dependencies`（服务端现在真引了它；规则见 Global Constraints），`pnpm install`，`pnpm-lock.yaml` 一起提交。
- 测试（`src/server/__tests__/`）：`thumbnails` 是 `studio` 或没设时，`renderInputs` 的结果和现在一样；设成 `preview`、全库 `lookdev` 是 `builtin:night` 时多出 `{ value: 'thumbnails:preview' }` 和 `{ value: 'look:builtin:night' }`；`lookdevByFolder` 给源所在的文件夹配了 `lib:looks/a.lookdev.json` 时多出 `{ path: 'looks/a.lookdev.json' }`。

### 3. 声明文件里那一行占位符

**现状**：`THIRD_PARTY_NOTICES.md` 里 ts-interface-checker 那一行的署名是「Copyright {yyyy} {name of copyright owner}」。这个包自带的 LICENSE 是没填的 Apache-2.0 模板，生成脚本把模板里的那一句当成了版权行。

**改法**：`scripts/third-party-notices.mjs` 的 `isCopyrightLine`：带模板占位符的行不算版权行（`{yyyy}`、`[yyyy]`、`{name of copyright owner}`、`[name of copyright owner]`，不分大小写）。没有版权行时脚本本来就退回包的作者。`pnpm build && pnpm notices` 重新生成：那一行变成「Apache-2.0，作者 Dmitry S, Grist Labs」，`git diff THIRD_PARTY_NOTICES.md` 里除了第 2 处挪依赖可能带来的变化，只有这一行；许可证全文那一段不动。

**验收**：`npx vitest run --project node --project web plugins/modeling packages/cli/src/package.test.ts tests/contract` 全过；`pnpm --filter @bowerbird/plugin-modeling build` 和 `pnpm typecheck` 通过；`git grep -n -E "new Function|eval\(|import\(|node:vm" plugins/modeling/src/server plugins/modeling/src/server.ts` 仍然没有结果；`pnpm build && pnpm notices` 之后 `node scripts/third-party-notices.mjs --check` 通过（声明文件变了就一起提交）。

**接口**：Consumes three-kit 的 `previewLookFor`、`server/render-inputs`。Produces `createModelStage`、`renderView`、`renderSheet` 的 `opts.path`（R1、E2、D2 用）。

**规模**：大（连测试估过 50 行有效新增；先写失败的测试）。

---

## S2b `build-hdri`：构建时带上内置的环境图

**现状**（R1 在浏览器里实跑缩略图时查出的，调度方核过）：预览外观要用内置的环境图。`@bowerbird/three-kit` 的 `builtinHdrUrl` 到运行它的那个插件的网页模块旁边找 `hdri/<名字>.hdr`（`packages/three-kit/src/web/lookdev/catalog.ts`）。模型插件和场景插件的 `build` 末尾都有一步 `node scripts/copy-hdri.mjs`，把 `plugins/model/assets/hdri` 里的六张拷到自己的 `dist/hdri/`。建模插件的 `build`（S0 卡定的）漏了这一步，`dist/hdri` 不存在，`/api/v1/plugins/bowerbird.modeling/hdri/studio.hdr` 是 404：缩略图、`bb render` 默认的预览显示、编辑器的「预览」都画不出来。V1 实看时是自己打包、自己提供环境图的，所以没碰到。

**改法**（主 loop 在集成分支上直接做，只动两个文件）：

- 新文件 `plugins/modeling/scripts/copy-hdri.mjs`：照 `plugins/scene/scripts/copy-hdri.mjs` 写（从 `../model/assets/hdri` 拷每个 `.hdr` 到 `dist/hdri/`），文件头的说明改成建模插件的。
- `plugins/modeling/package.json`：`build` 末尾加 ` && node scripts/copy-hdri.mjs`。

**验收**：`pnpm --filter @bowerbird/plugin-modeling build` 之后 `plugins/modeling/dist/hdri/` 里有六个 `.hdr`，文件名和 `plugins/model/assets/hdri` 里的一样；`node packages/bowerbird/scripts/stage.mjs` 之后 `packages/bowerbird/plugins/modeling/dist/hdri/studio.hdr` 存在；`node scripts/third-party-notices.mjs --check` 不用重新生成就通过（这六张是 CC0，声明文件照场景插件的先例只列模型插件那一份）；`npx vitest run --project node packages/cli/src/package.test.ts` 通过。防回归靠 R1 的 e2e（凳子有缩略图）：环境图取不到时那一条会失败。

**代价**：发布包里多一份环境图，约 8.5 MB（模型、场景、建模三个插件各带一份）。三份合成一份要改 three-kit 找环境图的办法，三个插件一起动，不在这一期。

**规模**：小。

---

## R1 `agent`：出图、报告、缩略图、生成成品

**目标**：`plugins/modeling/src/web/agent/view.ts` 导出 `agentView`，就是格式的出图那一半：`renderStream`、`render`、`renderThumbnail`、`renderSummary`、`build`、`techLabels`、`techRows`、`formatBadge`、`intro`（各自的签名在 `packages/plugin-sdk/src/web/types.ts` 的 `FormatView`）。

**审核后改的**（以 S3a 为准）：第 3 条 `pick` 的形状和「没点到」的写法；第 5 条的「认 `p.*`」作废，`bb build` 对模型源不接受参数（ADR-129）；回放那一行两个数都写；e2e 里点选那一条用 `--param pick=512,512`。`step` 从 0 起；只给 `part` 不给 `view` 时出这一件的斜视特写、不带标尺，`part` 和 `view=sheet` 一起给报错：这两处卡里没写，照做出来的认。

1. `params.ts`：`parseAgentParams(params: Record<string, unknown>): AgentRequest`，不认识的参数、取值不对的一律抛错，句子说出参数名和可取的值。认设计文档「给 Agent 的」表里的 `view`、`shading`、`part`、`step`、`pick`、`p.<参数名>`（`overlay` 留给 D2：这一卡收到它时报「overlay 还没有」）。`pick` 没同时给 `view`，或 `view` 是 `sheet` 时报错。
2. `renderStream(asset, source, options, sink)`：取源的文本，`runSource`（`params` 来自 `p.*`，`untilStep` 来自 `step`）。出错时抛出 `<文件>:<行>:<列> <句子>`（没有位置时只有句子），由命令报成 `render_failed`。成功时 `sink.plan({ frames: 1, … })`，画一张：`view=sheet` 用 `renderSheet`，其余用 `renderView`（正交视图带标尺；`part` 对应 `only`；`pick` 对应 `cross`），`sink.frame`，返回报告。`renderView`、`renderSheet` 都带 `path: asset.path`（S2a），预览外观按源所在的文件夹取。没给尺寸（`options.sizeGiven` 为假）时拼图 1536×1024，单张 1024×1024。`render` 走同一条路返回那张图。
3. `report.ts`：`buildReport(input: { asset: AssetDetail; outcome: Extract<RunOutcome, { ok: true }>; pick: { hit: PickHit; edge: EdgeHit | null } | null; step: number | null; locale: Locale }): RenderSummary`。`step` 是回放到的那一步（没回放是 `null`）。目标尺寸取 `asset.targetSize`。
   - `data`：`{ model, size: { w, h, d }, target?: { w, h, d, diff: { w, h, d } }, parts: PartStats[], steps: number, checks: { floating: string[], intersecting: [string, string][] }, pick?: { part, face: string[], edges: string[], site, step } | null, ms: { run } }`。数字是米，保留四位小数。
   - `lines`：第一行总尺寸（有目标尺寸时带差值）；第二行部件个数和总面数；每个部件一行（全名、材质、宽×高×深、面数），超过 30 个时只列前 30 个并说还有几个；有 `pick` 时一行「(x, y) 是 <部件> 的 <面名>，<文件>:<行>」，6 个像素内有边时再加「旁边的边：<边名>」。
   - `warnings`：每个悬空的部件一条、每对穿插的一条，加上 `outcome.warnings`。
   - 回放时（`step` 不是 `null`）部件还没装配到位，不做悬空和穿插检查：`data.checks` 是 `null`，`lines` 末尾加一行「回放到第 N 步，没有做悬空和穿插检查」（N 是界面上的数，从 1 起），`warnings` 里不出这两类。
4. `renderThumbnail`、`renderSummary`：缩略图和摘要图不自己画，交给模型插件用的那一套（`@bowerbird/three-kit/web/thumbnail` 的 `renderThumbnail`、`renderSummary`）。这样源和它旁边的成品 GLB 画出来一定一样，「缩略图」三档、按文件夹的预览设定、低分辨率外观都不用再做一遍（ADR-114）。
   - 做法：`runSource` → `writeGlb(outcome.model)` → 把这份字节包成一个 `FileSource`（`url` 是它的 `blob:` 地址，用完 `URL.revokeObjectURL`；`version: null`；`fetch` 返回这份字节；`slotUrl`、`fetchSlot` 返回 `null`，贴图已经打在 GLB 里；`bundleUrl` 返回空串）→ 用 `{ ...asset, name: <文件名把 .model.ts 换成 .glb>, format: FORMAT_MODEL }`（`@bowerbird/three-kit/shared/anim`）调 three-kit 的函数，`path` 不动（预览外观按源所在的文件夹取），`options` 原样传下去。
   - `renderThumbnail` 在它交回的结果上加 `tech: { sizeX, sizeY, sizeZ, parts, triangles }`（取自 `outcome.model.bounds` 和 `partStats`，米，四位小数）；`renderSummary` 直接返回它的图。带标尺的拼图只在 `bb render` 里出，不当摘要图。
   - 运行出错、`writeGlb` 抛错时抛带 `retryable: false` 的错，句子同第 2 条（失败的约定见 `plugins/scene/src/web/failure.ts`）；three-kit 自己抛的（没有 WebGL、画面是空的、读不到设置）原样抛出。没有默认导出模型的源（`asset.tech.hasModel === false`）画一张带文件名的占位图，不运行。
   - 调度方读过 three-kit 的代码，没有实跑：它按文件名的后缀认 GLB（`web/three/load.ts` 的 `kindOf`），先 `fetch(source.url)`、不行再 `source.fetch()`，按 `asset.path` 取外观（`thumbnailChoice`）。做的时候先在浏览器里确认一次凳子的缩略图画得出来。
5. `build(asset, source, options)`：`runSource`（认 `p.*`），出错同样抛句子；成功则 `writeGlb(outcome.model)`，返回 `{ outputs: [{ name: <文件名把 .model.ts 换成 .glb>, data: new Blob([bytes], { type: 'model/gltf-binary' }), role: 'model-source' }], summary: buildReport(…) }`。`writeGlb` 对写不了的模型会同步抛一句中文（K2）：不接，原样抛出，命令报 `build_failed`，句子就是它。
6. `techLabels`、`techRows`、`formatBadge`、`intro`（「能逐步回放建模步骤、拖参数，保存后生成 GLB。」）。文案进 `agent/i18n.ts`。

**测试**：单测（jsdom）：`parseAgentParams` 每个参数一条正例一条反例；`buildReport` 对一个手工拼的模型逐行核对中文和英文，`data` 的形状用快照，回放时 `checks` 是 `null` 并多那一行；`renderThumbnail`（three-kit 的两个函数用假的）：交过去的资产名以 `.glb` 结尾、`format` 是模型、`path` 是源的路径，`FileSource.fetch()` 取回的字节和 `writeGlb` 的一样，`tech` 的五个数对，运行失败时抛的错 `retryable === false`。e2e（`e2e/tests/m-modeling-render.spec.ts`，用 `startModeling()`，命令行的调法照 `e2e/tests/b-scene-render.spec.ts`）：对 `modeling/stool.model.ts`：
- `render`：拼图是 1536×1024 的 PNG，`--json` 的 `summary.data.parts` 有 `seat`、`leg`，命令前后资产库里的文件清单和每个文件的修改时间都没变。
- `render --param view=front --param pick=512,512`：`summary.data.pick.part` 有值。
- `render --param p.height=0.5`：`summary.data.size.h` 是 0.5。
- `render --param shading=id --param view=front`：图里除背景外只有两种颜色。
- 对 `modeling/escape.model.ts` 的 `render`：退出码 1，句子里有行号，三项都是「拦住了」。
- 命令自己的浏览器也断网（ADR-127）：只数请求的服务器照 `e2e/tests/m-modeling-sandbox.spec.ts` 的 `countingServer` 在本文件里再写一个（十来行，不改那个文件）。把 `packages/modeling-kernel/fixtures/escape.model.ts` 文本里的 `http://bowerbird.invalid` 换成它的地址，写成库里的 `modeling/escape-cli.model.ts`，重新扫描。对它 `render`：退出码 1，句子里有「XMLHttpRequest 拦住了」「importScripts 拦住了」「读 self.parent.document 拦住了」，没有「没拦住」，也没有「断网没有生效」；再等 1 秒，计数还是 0；测试进程自己请求一次，计数变成 1。对它 `build`：同样退出码 1、计数不变。
- 缩略图：`startModeling()` 之后等管线空闲，`modeling/stool.model.ts` 有缩略图（读法照 `e2e/tests/b-preview-look.spec.ts`）；`modeling/runaway.model.ts` 和 `modeling/escape.model.ts` 的缩略图任务以失败结束、不反复重试，任务列表里没有一直「正在处理」的（波次 1 时这几条任务一直挂着，因为网页那边还没有画缩略图的函数）。
- `build` 三连：第一次「已登记 modeling/stool.glb」，资产的关系里有指向源的来源关系、角色 `model-source`；第二次「没变」；把源里 `0.45` 改成 `0.5` 再跑「已替换」，版本记录多一条。

**接口**：Consumes `runSource`（X1）、`renderView`、`renderSheet`、`PickHit`、`EdgeHit`（V1，带 S2a 的 `path`）、three-kit 的 `renderThumbnail`、`renderSummary`、`writeGlb`（K2）、`partStats`、`floatingParts`、`intersectingParts`（A1）、`BuildResult`（S0）。Produces `agentView`；`buildReport`、`parseAgentParams`（D2 改）。

**规模**：大。

---

## E2 `editor`：编辑器

**目标**：`plugins/modeling/src/web/editor/Viewer.tsx`（默认导出给 `index.tsx` 的 `Viewer`）和它的状态。布局、行为照设计文档「编辑器」一节，参考图除外（归 D2）。

**审核后定的**：第 5 条的「最近一次运行」指「已保存的文本、源里写的默认参数、运行到底」的那一次；屏幕上那一次不是这样的（试过参数、回放到中间、还在跑）就另跑一次（ADR-129）。同时来的几次保存和「重新生成」排队，只写最新保存的那份文本的成品（`cf4ec24`）。状态和动作比下面列的多（`steps`、`saving`、`building`、`conflict`、`notice`；`load`、`toggleHidden`、`setSolo`、`resetParams`、`resolveConflict`、`dispose`），照做出来的认。

1. `state.ts`：一个不依赖 React 的状态机，便于单测。状态：`text`（面板里的文本）、`savedText`、`outcome`（最近一次运行）、`lastGood`（最近一次成功的）、`step`、`selected`、`hidden`、`solo`、`paramValues`、`running`。动作：`edit(text)`（500 毫秒后运行）、`setParam(name, value)`（立即运行，带 `params`）、`writeBack(name)`（`setParamDefault`；成功就换掉 `text` 并清掉那个参数的改动）、`goToStep(n | null)`（带 `untilStep` 运行）、`select(path)`、`save()`、`rebuild()`、`externalChange(text)`。后发的运行让先发的作废（用 `AbortSignal`）。运行、保存、写成品这三样从外面传进来（`deps: { run, saveSource, writeProduct }`），单测里换成假的。
2. 布局：中间视口（`createModelStage(canvas, { shell, libraryId, path: asset.path })`，预览外观按源所在的文件夹取，S2a；顶上一排：透视、正、侧、背、顶；实体、线框、预览、部件 ID），左上 `Outliner`，左下 `StepList`，右 `Properties`，下 `SourcePanel`（可收起，收起状态记在 `shell.storage`）。`mode` 是 `quicklook`、`compare`、`review` 时只有视口和视图切换。
3. 联动：视口里点部件（`ModelStage.pick`）→ 选中、大纲展开到它、源面板滚到 `steps[hit.step].site` 那一行；指到面上显示面名，按住 Alt 指到边上显示边名（`pickEdge`）；点 `StepList` 的一步 → 回放到那一步，这一步新做的面高亮（`faces[].step === n`）；点源面板的行号 → 跳到 `site.line` 等于它的那一步。
4. 出错：保留 `lastGood` 的画面并盖一层半透明，`StepList` 和 `SourcePanel` 标出错的那一步、那一行。
5. 保存：`shell.api.assets.replaceContent(lib, asset.id, new File([text], asset.name), <editor/i18n.ts 里的备注>)`；成功后若最近一次运行是成功的，`writeGlb` 再 `writeProducts(shell.api, lib, asset.id, [{ name, role: 'model-source', data }], { method: 'bowerbird.modeling/build' })`（从 `@bowerbird/schema/products` 引），按结果出提示条（已生成、没变、「同名的模型不是这份源生成的」）。运行失败时只保存源，并提示成品没动。源保存成功以后写成品那一步抛了错（`writeGlb` 对写不了的模型会同步抛一句中文，`writeProducts` 也可能抛）：源保持已保存，出一条提示「成品没有生成：<句子>」，不吞掉、不回滚。看的是历史版本（`source.version !== null`）时只读。
6. 成品落后：用 `assetAt` 找旁边同名的 `.glb`，取它的详情；它指向本源的那条来源关系 `stale` 为真时，顶上一条「成品落后于源」加「重新生成」按钮（走第 5 条后半）。
7. 别人改了源：`shell.onAssetChange` 收到本资产的 `updated` 且 `fields` 里有 `content`：没有未保存的改动就重读重画；有就出一条提示（「源在别处被改了」，两个按钮：用磁盘上的、留着我的），不覆盖。自己保存引起的那一次不算。
8. 没有默认导出模型的源（`asset.tech.hasModel === false`）：只显示源面板和一句「这份源只能被别的源引用」。
9. 给 e2e 的标记：根 `data-model-editor`，视口 `data-view="<视图>"`、`data-shading="<显示方式>"`，状态 `data-run="ok|error|running"`。文案进 `editor/i18n.ts`。

**实现时注意**（T1、V1 交回时说的）：`StepList` 的 `data-step` 从 0 起，界面上显示的是加 1 以后的数；大纲不画根节点；`SourcePanel` 的 `scrollToLine` 要再滚到同一行，得先设成 `null`；正交视图的缩放是相对默认取景、以模型为中心的，契约里没有平移；只给面、不给部件的 `setHighlight` 会被忽略；`pick`、`pickEdge`、`resize` 用的都是画布像素，不是 CSS 像素。

**测试**：单测（jsdom）：`state.ts` 的每个动作；连着改三次只运行最后一次；`writeBack` 后文本只变那个数字；保存时运行失败不调 `writeProduct`；`writeProduct` 抛错时 `savedText` 已经是新的、提示里有那句话；外部改动的两条分支；自己保存后的那次变更通知不触发提示。e2e（`e2e/tests/m-modeling-editor.spec.ts`，用 `startModeling()`）：打开 `modeling/stool.model.ts` 看到两个部件（`[data-part]` 两行）；点第一步只剩 `seat`；把 `height` 改成 0.5，属性里的高变了、点「写回」后源面板里的数字变了；保存后资产库里出现 `modeling/stool.glb` 且它的关系里有来源关系；把 `'top'` 改成 `'topp'`，`data-run="error"`、出错行带句子、画面还在；从测试里直接改磁盘上的源再扫描，编辑器跟着变。

**接口**：Consumes `runSource`（X1）、`createModelStage`、`PickHit`、`EdgeHit`（V1，带 S2a 的 `path`）、四个面板（T1）、`writeGlb`（K2）、`writeProducts`（B1）、`setParamDefault`（K3）、`partStats`（A1）。Produces `Viewer`；`state.ts` 的状态和动作（D2 加参考图时用）。

**规模**：大。

---

## S3a `wave-2-fix`：审核波次 2 后补的

调度方审核波次 2（分支在 `b2b461e`）时定下的五处。前两处是调度方的卡写错或写漏了，第三处是命令行原有的限制，后两处是调度方实际出图、试命令时看到的。主 loop 直接做，或派一个子 Agent（Opus 5.5）。文件集和 D1、M1 不重叠，可以同时做；要在 D2 之前合入。

1. **`bb build` 对模型源不接受参数**（ADR-129）。R1 卡第 5 条的「认 `p.*`」作废：成品只由源决定，按源里写的默认值运行到底，编辑器保存和 `bb build` 生成的是同一份。
   - `agent/render.ts` 的 `buildSource`：`options.params` 里有任何一项就抛错，不运行；没有就不带参数运行（`runWith(shell, asset, source, {}, null, options.signal)`）。`agent/params.ts` 的 `parseBuildParams` 改成只做这个判断（返回 `void`），或者删掉、判断直接写在 `buildSource` 里，由实现方定。
   - 句子替换 `agent/i18n.ts` 的 `agent.param.build`。中文：「bb build 不接受参数（给了 {names}）：成品按源里写的默认值生成。要换数值，改源里 params 的 default 再生成；只想看一眼效果，用 bb render --param p.<参数名>=<值>」。英文：「bb build takes no parameters (got {names}): the product is built with the defaults written in the source. To change a value, change its default in the source's params and build again; to only look at it, use bb render --param p.<parameter name>=<value>」。`{names}` 是给了的参数名，按给的顺序连起来（中文用顿号，英文用逗号加空格）。
   - 测试：单测对空的 `params` 不抛，对 `{ 'p.height': 0.5 }`、`{ view: 'front' }`、两样都给，各抛这句话且 `names` 对。e2e 在「build 三连」前面加一条：`build modeling/stool.model.ts --param p.height=0.5` 退出码 1，报的句子里有「bb build 不接受参数（给了 p.height）」，资产库里没有出现 `modeling/stool.glb`。
2. **点选的报告**。R1 卡第 3 条的签名写不出「(x, y) 是 …」这一行（`PickHit` 里没有像素），R1 加了可选的 `at`，没点到时由 `render.ts` 事后改报告。改成一处说清：`report.ts` 的 `buildReport` 的输入 `pick` 是 `{ at: { x: number; y: number }; hit: PickHit | null; edge: EdgeHit | null } | null`。`null` 是没给 `pick`；`hit` 是 `null` 是给了、那个像素上没有部件。
   - `hit` 不是 `null`：那一行和 `data.pick` 照现在的。
   - `hit` 是 `null`：一行「(x, y) 上没有部件」（现有的 `agent.pickNone`），`data.pick` 是 `null`。没给 `pick` 时 `data` 里没有 `pick` 这个键。
   - 这一行的位置不变（部件各行之后、回放那一行之前）；`data` 的键顺序是 `model, size, target?, parts, steps, checks, pick?, ms`，没点到时也一样。
   - `agent/render.ts` 把 `{ at: req.pick, hit: picked?.hit ?? null, edge: picked?.edge ?? null }` 直接交给 `buildReport`，删掉事后改报告的那几行（`report.lines.splice(…)`、`report.data.pick = null`）。`agent.pickNoAt` 没人用了，中英文都删。
   - 测试：`buildReport` 的单测加「给了 pick、没点到」的中英文两行和这时 `data` 的键顺序；「点到了」的用例改用新的输入。
3. **命令行 `--param` 的值里可以有逗号**。现在 `--param pick=512,512` 报「参数要写成 名=值：512」：`packages/cli/src/program.ts` 的 `collect` 把每个可重复的选项都按逗号拆开，R1 的 e2e 只好改用 `--params '{"pick":"512,512"}'`。设计文档写的就是 `--param pick=512,512`，改命令行：
   - `packages/mcp/src/capabilities.ts`：`ArgSpec` 加一项 `pairs?: boolean`，注释写「每一项是 名=值；命令行上逗号后面跟着 名= 才算下一项，所以值里可以有逗号」。`name: 'param'` 的参数都加 `pairs: true`（一共五处：`add`、`render`、`build`、`create`、`action`）。MCP 收到的是数组，行为不变。
   - `packages/cli/src/program.ts`：加 `collectPairs`，用 `v.split(/,(?=[^,=]+=)/)` 拆，其余和 `collect` 相同；`optionOf` 里 `kind` 是 `strings` 且 `a.pairs` 为真时用它，帮助文字的括号换成「（可重复；一次给几项用逗号隔开，值里可以有逗号）」。别的可重复选项不动。
   - 测试（`packages/cli/src/render.test.ts`，照「bb render passes size and params」那一条，用假的 renderer 看交到的 `params`）：`--param view=front,pick=512,512` 交到的是 `{ view: 'front', pick: '512,512' }`；`--param frames=3,fps=6` 仍是 `{ frames: 3, fps: 6 }`；`--param a=1 --param b` 仍报「参数要写成 名=值：b」。再确认一个不是「名=值」的可重复选项照旧按逗号拆（`cli.test.ts` 里已有这样的用例就指出是哪一条，没有就加一条）。
   - `e2e/tests/m-modeling-render.spec.ts` 里点选那一条改回 `--param view=front --param pick=512,512`，删掉解释为什么用 JSON 的那段注释。
4. **回放那一行两个数都写**。`step` 参数从 0 起，和 `StepRecord.index`、`data-step`、`data.pick.step` 一致，不改；界面上的步骤从 1 起。`agent.replay` 改成：中文「回放到 step={step}（界面上的第 {n} 步），没有做悬空和穿插检查」，英文「Replayed up to step={step} (step {n} in the editor): no floating or intersection checks were made」。`{step}` 是给的数，`{n}` 是它加 1。单测和 e2e 里对这一行的断言跟着改。
5. **正交视图在「预览」显示方式下不画外观的背景**。现在拼图里四个正交视图的底色深浅不一，背视图几乎是黑的：外观的背景是按透视镜头做的，正交镜头下不成样子。改 `plugins/modeling/src/web/scene/stage.ts`：视图是正、侧、背、顶（`this.key !== 'persp'`）且显示方式是预览时，不画外观的背景（`KitStage` 的 `StagePass.transparent` 就是这个开关），底色用和实体、线框相同的 `BACKGROUND`；模型照旧按外观打光。斜视图不变。编辑器里的正交视图跟着变。
   - 测试：e2e 第一条（不带参数的拼图）加：四个正交格子（各 512×512）里各取格内的 (470, 100) 这一点（凳子样例在这一点上没有模型、标尺和标题），四个点的颜色相同（各通道相差不超过 2）；斜视图那一格的同一点和它们不同。`stage.test.tsx` 里对预览那一遍交给 `KitStage` 的参数有断言的话，补上这一项。
   - 做完在浏览器里实际出一张拼图看一眼，四个正交视图的底色一样、模型的明暗和原来相同。

**接口**：Consumes R1、V1、B1 的现状。Produces `buildReport` 新的 `pick` 输入（D2 在它上面加 `compare`）；`ArgSpec.pairs`。

**规模**：小到中。主 loop 自己做时，收口照每波合入后的那一组命令，加上测试机上的 `m-modeling-render`、`m-modeling-editor`（由调度方跑）。

---

## D1 `sheet-server`：部件清单、一致性校验、起粗模

**目标**（设计文档「设计稿」，ADR-124）：服务端这一半。

**审核后定的**（D1 合入为 `48795f3`）：`appliesTo` 看 `asset.hasViews`（资产摘要里没有 `views`）；顶视图里的深按图形的中线对齐；部件清单多查两样内核造不出来的名字（同一个名字出现在两个分组下、一个部件同时又是分组），都照做出来的认。粗模的关系、`--replace`、同名已存在三处另见 S3b。交回时又报的三处也认：生成的源里模型名和变量名换成合法的写法（保留字、内核自己的名字、不合规的模型名）；设置 `sheetTolerancePercent` 加了说明和 `minimum: 0`；格子里的空格先换成空字符串再交给 `gridCells`。翻译的检查放在插件自己的 `server/sheet/__tests__/l10n.test.ts`，和 `plugins-optional/` 下的插件做法相同，认。

1. `plugins/modeling/src/shared/`（纯函数，服务端和网页端共用，不引 node、不引 DOM、不引 three-kit 的网页部分）：
   - `parts.ts`：`export interface PartEntry { color: string; name: string; material?: string; note?: string }`；`readPartsList(fields: unknown): { parts: PartEntry[]; problems: string[] }`，读 `fields['bowerbird-modeling'].parts`：`color` 必须是 `#RRGGBB`，`name` 必须是合法的部件全名（小写字母、数字、下划线，点号分层），颜色和名字都不能重复；不合格的进 `problems`（中文句子），不抛错。没有这个字段时两个都是空。
   - `views.ts`：`export type SheetViewKey = 'front' | 'side' | 'back' | 'top'`；`VIEW_BASIS: Record<SheetViewKey, { right: Vec3; up: Vec3 }>`（正面：右 +X、上 +Y；侧面：右 −Z、上 +Y；背面：右 −X、上 +Y；顶面：右 +X、上 −Z）；`gridCells(image: { width: number; height: number }, grid: { rows: number; cols: number; cells: string[] }): Partial<Record<SheetViewKey, Rect>>`；`Rect = { x: number; y: number; w: number; h: number }`（像素）。
   - `sheet-measure.ts`：`measureSheet(image: { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray }, grid: { rows: number; cols: number; cells: string[] }, parts: PartEntry[], opts?: { colorTolerance?: number }): SheetMeasure`。`SheetMeasure = { views: Partial<Record<SheetViewKey, { cell: Rect; figure: Rect | null; parts: Record<string, Rect>; unlisted: number; figurePixels: number }>> }`。背景色取格子四个角里占多数的颜色；`figure` 是和背景不同的像素的包围盒；一个像素归到清单里最接近的颜色，差超过 `colorTolerance`（默认 24，RGB 的直线距离）的算清单外，计进 `unlisted`。
   - `to-meters.ts`：`partBoxes(measure: SheetMeasure, target: { w: number; h: number; d: number }): Record<string, { box: Box3 | null; from: SheetViewKey[]; missing: SheetViewKey[] }>`。比例：正面、背面格子里图形的宽对目标的宽，高对高；侧面的宽对深、高对高；顶面的宽对宽、高对深。原点在图形底边的中心（模型站在地上，左右、前后居中）。一个部件三根轴都量得到才有 `box`；`missing` 列出量不到它的视图。
2. 图片解码：`packages/pipeline-kit/src/image-ops.ts` 加 `decodeRgba(bytes: Uint8Array): Promise<{ width: number; height: number; rgba: Uint8Array }>`（用那个文件里已经在用的 `sharp`），从 `index.ts` 导出。插件自己不直接依赖 `sharp`。
3. 校验 `sheet-consistency`（`src/server/sheet/validator.ts`）：`appliesTo` 是带格子信息的图片（`asset.views` 不空）。结果：
   - `sheet-height`：正、侧、背三格里图形的高，最大和最小的差不超过容差算过。
   - `sheet-width`：正、背、顶的宽。`sheet-depth`：侧的宽和顶的高。
   - 带部件清单时：`sheet-parts-list`（清单的 `problems` 为空）、`sheet-id-colors`（清单里的每种颜色至少在一格里出现；清单外的像素不超过图形面积的 1%）；它以角色 `turnaround` 的来源关系指着一张四视图时 `sheet-id-outline`（两张图各格的 `figure` 对得上）。
   - 不过的给 `warn`，句子里带实测的数；`values` 里放每格的数。容差是新设置 `sheetTolerancePercent`（`number`，标题「四视图一致性容差（%）」，默认 2，按图形的高算，`scope: "library"`）。
4. 创建方式 `blockout`（`src/server/sheet/blockout.ts`）：`displayName: '粗模'`，`inputs: [{ role: 'id-map', formats: ['image'], views: true, required: true }]`，参数 `name`（字符串，可不填；默认取设计对象的文件名去掉后缀）。
   - `ctx.library.get(ID 图的 id)` 取详情：`targetSize` 为空时失败并说「ID 图所属的设计对象没有写目标尺寸」；没有清单或清单有 `problems` 时失败并把问题列出来；没有 `views` 时失败并说「这张图没有标四视图的格子」。
   - `writeBlockout(input: { name: string; idMapPath: string; target: { w: number; h: number; d: number }; parts: PartEntry[]; boxes: ReturnType<typeof partBoxes> }): string` 生成源的文本：文件头两行注释（出自哪张 ID 图、目标尺寸）；清单里出现的每种材质一句 `defineMaterial`；每个部件一句 `box` 加一句摆放和一句 `material`，尺寸保留三位小数；带点号的名字按层级套 `assembly`；量不到的视图写在那一行的注释里；没有 `box` 的部件只留一行注释说明没量到。生成的文本要能被内核跑通。
   - `job.register`：文件 `<name>.model.ts`，放在 `request.folder`（没给时是 ID 图所在的文件夹），带一条到设计对象（`targetSize.from`）的归属关系。到 ID 图的来源关系由内核按输入的角色加。
5. `package.json` 的清单加 `creators: [{ "id": "blockout" }]`、`validators: [{ "id": "sheet-consistency" }]`、设置 `sheetTolerancePercent`，`l10n` 补齐；`src/server.ts` 登记这两样；`tests/contract/plugins.contract.test.ts` 的 `registers` 跟着加。校验的显示名和句子的网页侧翻译留给 D2。同一个 `package.json` 里把 `@bowerbird/pipeline-kit` 从 `devDependencies` 挪到 `dependencies`（校验要用它的 `decodeRgba`），跑 `pnpm install`，`pnpm-lock.yaml` 一起提交。

**测试**：`shared/__tests__/`（node）：用程序画的小图（纯色背景上几个色块）测 `measureSheet`、`partBoxes`、`readPartsList`。`plugins/modeling/src/web/reference/__tests__/basis.test.ts`（web 项目里跑）：`VIEW_BASIS` 和 `@bowerbird/three-kit/web/lib/turnaround` 的 `viewBasis` 逐项相等，`gridCells` 和 `cellsOf` 相等，同一张小图上 `figure` 和 `trimCell` 相等。服务端：校验的每条规则一张过的图、一张不过的图；`blockout` 对一张三部件的图生成的文本，用 `runModel` 跑出来每个部件的包围盒和量出来的差不超过 1 毫米；三种失败各一条。

**接口**：Consumes 创建方式与校验的服务端接口（`packages/plugin-sdk/src/server.ts` 的 `Creator`、`Validator`、`JobContext`）、K1 的内核（测试里跑生成的源）。Produces `PartEntry`、`readPartsList`、`SheetViewKey`、`VIEW_BASIS`、`gridCells`、`measureSheet`、`SheetMeasure`、`Rect`、`partBoxes`（D2 用）。

**规模**：大。

---

## S3b `sheet-server-fix`：审核 D1 后补的

调度方读 D1 合入后的代码（`48795f3`）时定下的三处，都在 `server/sheet/blockout.ts`。主 loop 直接做，在 D2 之前合入。

1. **粗模的源同时指着四视图**。设计文档说源以来源关系指着四视图（角色 `turnaround`）和 ID 图（角色 `id-map`），对照和参考图靠这两条；D1 卡只写了到 ID 图的那一条，是调度方写漏了。`job.register` 的 `relations` 改成：
   - `{ type: 'source', to: <ID 图的 id>, role: 'id-map' }`；
   - ID 图自己有一条角色是 `turnaround` 的来源关系、对方带格子信息（`views`）时，再加 `{ type: 'source', to: <那张四视图的 id>, role: 'turnaround' }`（找法同 `validator.ts` 的 `outlineRule`）；
   - `{ type: 'belongs', to: size.from }`。
   - 到 ID 图的那一条要自己写：内核只在产出没有自己写来源或参考关系时才把输入加成来源关系（`packages/core/src/service/service.ts` 的 `registerFromPlugin`，`isMakingRelation`），这里写了到四视图的那一条，输入就不会自动加了。两种情况都自己写，写法一致。
2. **认 `--replace`**。现在给了 `--replace <资产>`（`job.replaceAssetId`）会被悄悄忽略，照样新登记一份。改成：给了就替换那份源的内容，`job.replaceAsset(job.replaceAssetId, { file, relations })`，文件名不变，多一条版本记录；要替换的资产不是模型源（`format` 不是 `model-source`）时失败，句子「只能替换模型源：{path} 不是」。`job.replaceAsset` 不存在时失败并照说。
3. **同名的源已经在**。没给 `--replace`、目标文件夹里已经有 `<名字>.model.ts`（`ctx.library.getByPath`）时不登记，失败，句子「{folder} 里已经有 {file}：换一个名字（参数 name），或用 --replace 替换它」（根目录写「根目录」）。粗模不覆盖别人改过的源。

新句子进清单的 `l10n`（en、ja、ko）和 `l10n.test.ts` 的 `JOB_TEXT`。

**测试**（`blockout.test.ts`，照现有的假 `job`）：ID 图带、不带到四视图的来源关系两种情况下交给 `register` 的 `relations` 逐项相等；对方没有格子信息时不加那一条；给了 `replaceAssetId` 时调的是 `replaceAsset`、没调 `register`，目标不是模型源时失败；同名已存在时失败且没调 `register`；试运行（`dryRun`）时两样都不调。

**接口**：Consumes D1。Produces 粗模的源上的两条来源关系（D2 的 `loadReference` 和 e2e 用）。

**规模**：小。

---

## M1 `base-mesh`：导入底模

**目标**（设计文档「导入底模」）：内核能把一个 GLB 读成一组部件，并对它做整件的操作。

1. `packages/modeling-kernel/src/import/glb-read.ts`：`readGlb(bytes: Uint8Array): ImportedScene`。只读自己要的：节点树、每个带网格的节点的位置、法线、UV、下标、材质（名字、底色、粗糙度、金属度、底色贴图和法线贴图的图片字节）。用了 Draco 或 meshopt 压缩的报错「底模用了压缩（<扩展名>），先用别的工具解开再导入」。有蒙皮或动画时照读网格，并在返回里标 `hadSkin`、`hadAnimation`。
2. 新操作（`src/api/import.ts`，从 `index.ts` 导出）：
   - `importGlb(name: string, path: string)`：从这次运行的 `files` 里取字节（路径按 `resolveSourcePath` 相对调用它的那份源解析），返回一个装配：每个带网格的节点一个部件，名字取节点名（不合法的字符换成 `_`，重名加序号），材质原样带过来（`defined: true`）。每个三角形是一块面，面名只有 `mesh`；`edges` 留空。
   - `scaleTo(obj, target: { height?: number; width?: number; depth?: number })`：等比缩放到给的那一项，给了不止一项或一项没给时报错。
   - `dropLoose(obj, opts?: { keep?: 'largest' | number })`：去掉不和主体相连的碎片；默认只留最大的一块，给数字时留面数不少于它的。
   - `rename(obj, name)`。
   - 现有的 `at`、`mirror`、`copy`、`material` 对导入的部件照常可用；`bevel`、`extrudeFaces` 这类按面名、边名的操作对它报错「导入的网格没有面的名字，第一期只能整件操作」。
3. `runModel`：带蒙皮或动画的底模在 `warnings` 里各加一句「底模 <路径> 带骨骼，成品里没有」「底模 <路径> 带动画，成品里没有」。
4. `static/read-source.ts`：`files` 认 `importGlb('…', '…')` 的第二个参数（K3 已经留了，这里补测试）。`glb/write.ts`：导入来的贴图照 `images` 写（K2 已支持，这里补一条从读到写的往返测试）。
5. 样例：`packages/modeling-kernel/fixtures/imported.model.ts`（引 `./base.glb`）；`base.glb` 不提交，测试里用 `writeGlb` 现写。

**审核后定的**（M1 合入为 `c708686`）：

- 认：布尔和套控制笼对导入的网格也报「导入的网格没有面的名字，第一期只能整件操作」（导入的网格不一定封闭）；节点名变部件名的规则（大写换小写，小写英文、数字、下划线以外的字符换成 `_`；一个字母或数字都不剩的叫 `node_<节点的下标>`，不是字母开头的前面加 `node_`；重名从 `_2` 起；一个节点里有几种材质的按材质分成 `<节点名>_1`、`_2`……）；面数可能比 GLB 里的三角形少（面积为 0 的、合点以后有两个角重合的不要）；整件操作以后面算那一步造的（内核原来的规则）。
- 不认、要改：装配体不用掉它的部件带来的三种不报错的错结果；贴图在 GLB 外面就不让导入。见 M1b 和 ADR-130。
- 样例 `imported.model.ts` 在样例库里跑不起来，见 S4a。

**开工前要知道的**（调度方对着波次 1、2 合入后的代码核过）：

- `runModel`（`src/run/run-model.ts`）现在把 `warnings` 写死成空数组，`files` 只交给了 `toBuilt`（贴图在 `build` 跑完以后才取）。`importGlb` 在 `build` 里就要用这次运行的 `files` 和调用它的那份源的路径，第 3 条的两句提醒也要从 `build` 里带出来：这些由本卡接上（做法自定，可以仿照 `core/life.ts` 的 `withSites`、`core/scope.ts` 的 `runInScope` 加一层只在这次运行里有效的范围）。两次运行之间不留状态：同一个 Worker 里先跑带底模的源、再跑不带 `files` 的同一份源，第二次报 `missing-file`，这一条要有测试。所以文件集放宽到内核的 `src/**`（`analyze/**` 除外）。
- `BuiltMesh` 里一块面是一个多边形（凳子的座面是 50 块）。导入的网格每个三角形一块面、名字都是 `mesh`，`triFace` 就是 0、1、2……，报告里的面数等于三角形数。`step` 填 `importGlb` 那一步的序号。
- 从 GLB 里读出来的贴图没有资产库路径，`BuiltImage.path` 写成「<底模的路径>#<图片在 GLB 里的下标>」。
- 取输入的那一边不用改：`plugins/modeling/src/web/sandbox/collect.ts` 已经按 `readSourceInfo` 的 `files` 把数据文件读好交给运行；服务端已经把它们记成来源关系、角色「数据文件」（ADR-128）。`buildReport` 已经把 `outcome.warnings` 放进报告的 `warnings`。

**测试**：读回 `writeGlb` 写出的模型，节点、网格、材质对得上；`scaleTo({ height: 1 })` 后包围盒高是 1；一个主体加两个碎片，`dropLoose` 后只剩主体；对导入的部件 `bevel` 报那句话；带压缩扩展的 GLB 报错；`imported.model.ts` 带着 `files` 能跑通，不带时报 `missing-file`。

**接口**：Consumes K1 的内核内部结构、K2 的 `writeGlb`、K3。Produces `importGlb`、`scaleTo`、`dropLoose`、`rename`。

**规模**：大。

---

## S3c `sandbox-spec-fix`：详情页的第二个标签改了名字

D1 给插件加了创建方式以后，外壳把详情页的「关系」标签换成「画布」。`e2e/tests/m-modeling-sandbox.spec.ts` 的「运行超时后页面仍能响应」还在点「关系」，在测试机上连跑三次都超时（调度方核过：页面是活的，只是找不到这个标签）。

改法：这条用例要证明的只是页面还能响应，改成点「版本」标签（`detailTabs(page).getByRole('tab', { name: /^版本/ })`），它在有没有创建方式时都在。别的不动。

**验收**：`pnpm --filter @bowerbird/e2e typecheck` 通过；调度方在测试机上跑 `m-modeling-sandbox` 三条全过。

**规模**：小。

---

## M1b `base-mesh-fix`：审核 M1 后补的

调度方用真实的命令试导入底模时查出来的两处，决定记在 ADR-130。只动内核。

1. **整件用和拆开用只能选一种**。现在这三种写法都不报错，结果却不对（调度方实际跑过）：
   - `const base = importGlb('base', './stool.glb'); const top = rename(base.parts[0], 'top'); return assembly('k', [base, top])`：`seat` 的几何出现两份。
   - `const base = importGlb(…); at(base.parts[0], local(base.parts[0], { y: 1 })); return assembly('k', [base])`：部件没动。
   - `let base = importGlb(…); const [seat] = base.parts; base = scaleTo(base, { height: 0.9 }); return assembly('k', [base, rename(seat, 'old_seat')])`：多出一个缩放前的部件。

   改成：
   - **拆开**：一个还能单独用的部件被会用掉输入的操作拿走（`at`、`mirror`、`rename`、`scaleTo`、`dropLoose`、`assembly` 等，以 `core/life.ts` 的 `opConsumesInputs` 为准），装着它的装配体就算拆开了，不能再整件用。之后把这个装配体交给任何操作、或从 `build` 里交回它，报 `CODE-010`，位置是用它的那一行。句子：`problem`「{装配体} 已经拆开了：它的部件 {部件} 在 {位置} 被 {操作} 单独用了，{装配体} 不能再整件用」，`fix`「整件的操作（scaleTo、dropLoose、at、mirror、rename）放在拆开之前做；拆开以后要用哪些部件，用 assembly 重新装起来」。别的部件照常能单独用。部件在里层的装配体里时，它外面每一层都算拆开。
   - **整件用掉**：装配体被会用掉输入的操作用掉，它里面还能单独用的部件跟着用掉（里层的装配体和它的部件也一样）。留着的旧部件再用报 `CODE-010`：`problem`「{部件} 是 {装配体} 的部件，{装配体} 在 {位置} 被 {操作} 整件用掉了，{部件} 跟着用掉了」，`fix`「从 {操作} 返回的新物体的 parts 里取这个部件；要留一份不变的，先 copy(部件, 「新名字」)」。
   - **不算拆开**：`material`、`joint`（就地声明，整件看得到）、`bbox`、`local`、`face`、`copy`（原件还在装配体里；复制出的那一份是新物体）。
   - 对所有「里面的部件还能单独用」的装配体都成立，不只是 `importGlb` 交回的：现在 `scaleTo`、`dropLoose`（`api/import.ts` 的 `scaleObject`、`dropObject`）和 `mirror`（`geom/place.ts` 的 `mirrorOne`）交回的装配体，里面的部件都是新的、能单独用的；别的整件操作以代码为准。用 `assembly` 装起来的不变：它的部件在装的那一步就用掉了，取出来用本来就报 `CODE-010`。
   - 做法自定。要留意：`rename` 一个装配体时 `parts` 是原来那一组；部件和装配体之间现在没有「谁装着谁」的记录。
2. **贴图带不过来不拦导入**。`import/glb-read.ts` 现在遇到图片在 GLB 外面的文件里、或图片不是 PNG/JPEG/WebP，直接报 `IMPORT-001`。样例库的 `props/chest/chest.glb` 就是前一种，导不进来。改成：这张贴图不要，材质保留底色、粗糙度、金属度；`importGlb` 往这次运行的提醒里各记一句（同一个底模同一张图只记一次，和骨骼、动画那两句一样走 `core/run-context.ts`）：
   - 「底模 {路径} 的贴图 {uri} 不在 GLB 里，没有带过来」
   - 「底模 {路径} 的第 {下标} 张图片不是 PNG、JPEG 或 WebP，没有带过来」
   - 网格数据（buffer）在 GLB 外面的仍然报 `IMPORT-001`；`data:` 地址解不出来的、图片既没有 `bufferView` 也没有 `uri` 的，也照旧报错。

**测试**（先写，看着它们失败）：上面三种写法各报 `CODE-010`，句子里有装配体名、部件名和操作名，位置对；从 `build` 里直接交回拆开了的装配体也报；`imported.model.ts` 照旧跑通；`material(base.parts[1], 材质)` 以后交回整件，成品里那个部件是新材质；`copy(base.parts[0], 'spare')` 和整件一起装，得到三个部件、不报错；先后取出两个部件再装起来，不报错；对一个用 `assembly` 装的装配体 `mirror` 以后取出一个部件、再用镜像后的整件，报 `CODE-010`；装配体套装配体，`scaleTo` 以后从里层取一个部件，外层不能再用。贴图：图片是外部文件的 GLB 能导入，那种材质没有贴图，`warnings` 里正好一句；图片类型不认的同样；buffer 在外面的照旧 `IMPORT-001`。现有的内核单测全过，bench 那 7 条照跑。

**接口**：Consumes M1。Produces 无新接口；`contract.ts` 不动。

**规模**：大（走测试先行）。

---

## D2 `sheet-web`：参考图、逐件对照

**目标**（设计文档「设计稿」「编辑器 · 参考图」「给 Agent 的 · 对照」）：网页这一半。

1. `plugins/modeling/src/web/reference/load.ts`：`loadReference(shell: ShellApi, asset: AssetDetail): Promise<Reference | null>`。从源的关系里找角色是 `turnaround` 和 `id-map` 的来源关系，取图片，用画布解成 RGBA。`Reference = { target: { w: number; h: number; d: number } | null; turnaround: Sheet | null; idMap: (Sheet & { parts: PartEntry[]; problems: string[] }) | null }`，`Sheet = { asset: AssetDetail; image: ImageBitmap; grid: ViewGrid; measure: SheetMeasure }`。两条关系都没有时返回 `null`。
2. `reference/compare.ts`：`compareParts(model: BuiltModel, ref: Reference, render: (view: SheetViewKey, idColors: Record<string, string>) => Promise<{ width: number; height: number; rgba: Uint8ClampedArray }>): Promise<PartCompare>`。对正、侧、背、顶各一次：模型按清单的颜色画部件 ID 图（`render` 由调用方用 `renderView` 的 `shading: 'id'` 接上），和 ID 图那一格对齐（按目标尺寸定比例，底边与中心对齐，同「模型对照四视图」），逐件比。`PartCompare = { parts: Record<string, Partial<Record<SheetViewKey, { dx: number; dy: number; dw: number; dh: number; dwPercent: number; dhPercent: number; iou: number }>>>; missingInSource: string[]; missingInSheet: string[] }`，长度是米。
3. `agent/`：`parseAgentParams` 认 `overlay=reference`（画某个正交视图时把四视图对应的那一格半透明叠在模型上；没有四视图时报错说缺哪条关系）；`shading=id` 在有清单时用清单的颜色；`buildReport` 多一个输入 `compare: PartCompare | null` 和对应的输出 `data.compare`、对应的行：每个部件一行，列出偏差最大的那个视图和数；`missingInSource`、`missingInSheet` 各进 `warnings`。没有参考时报告里一行「没有对照：这份源没有指向四视图或 ID 图的来源关系」。
4. `editor/`：视口在正交视图时多一个「参考」开关（关、四视图、ID 图）和透明度滑条；选 ID 图时显示方式自动切到部件 ID。状态记在 `shell.storage`。
5. 校验 `sheet-consistency` 的显示名和句子：在 `src/web/index.tsx` 的 `defineWebPlugin` 里加 `validators`，文案进 `reference/i18n.ts`，并把它接进 `src/web/i18n.ts`。
6. 样例：`fixtures/scripts/lib/modeling.mjs` 加一个设计对象文档（front matter 带 `size:`）、一张程序画的四视图和一张带清单的 ID 图（三个部件；图片的生成照 `fixtures/scripts/lib/images.mjs`；格子和清单写进各自的 `.bmeta`），都放 `modeling/sheet/`。

**开工前要知道的**（波次 2 和 S3a 合入后的现状）：

- `overlay` 的入口在 `agent/params.ts` 的那个 `switch` 里，现在收到它报「overlay 还没有」。`bb build` 不接受任何参数（ADR-129），`overlay` 只是 `bb render` 的。
- `buildReport` 的 `pick` 输入是 `{ at, hit, edge } | null`（S3a）；`data` 的键顺序是 `model, size, target?, parts, steps, checks, pick?, ms`，`compare` 加在 `ms` 之前。
- 正交视图在预览显示方式下不画外观的背景（S3a），参考图就叠在这个固定的底色上。
- 编辑器里可以直接用的：`editor/state.ts` 的 `createEditorStore`、`EditorState`；`editor/Viewer.tsx` 的 `visibleParts`、`highlightOf`。测试钩子：根 `[data-model-editor][data-run=ok|error|running][data-dirty]`，横条 `[data-banner=stale|conflict|no-model]`，视口 `[data-model-viewport][data-view][data-shading]`，里面有 `[data-veil]`、`[data-hover-name]`。
- `agent/render.ts` 导出成品的角色 `PRODUCT_ROLE`、默认尺寸 `SHEET_SIZE`（1536×1024）和 `VIEW_SIZE`（1024×1024）。
- 编辑器的正交视图没有平移，面板的宽度是固定的（这一期不做）。
- 粗模的源带两条来源关系：到 ID 图（角色 `id-map`）和到 ID 图指着的那张四视图（角色 `turnaround`）（S3b）。所以第 6 条的样例里，ID 图的 `.bmeta` 要带到设计对象的归属关系，和到那张四视图的来源关系（角色 `turnaround`）；e2e 里核对粗模的源两条来源关系都有。
- 调度方在测试机上跑过整条线（波次 3 审核），D2 可以直接依赖的：`bb create bowerbird.modeling:blockout --input id-map=<ID 图的路径> --wait` 成功时输出里有「已生成 <名字>.model.ts：N 个部件」，同名的源已经在时 exit 1。清单里的 `lid.board` 在生成的源里是装配体 `lid` 里叫 `board` 的部件，报告和 `summary.data.parts` 里的名字是带点号的全名 `lid.board`，逐件对照按全名和清单配。
- 粗模的方盒互相穿插是常事，报告里会有「互相穿插」的提醒；e2e 不把提醒当失败。
- 插件有了创建方式以后，这个样例库里详情页的第二个标签叫「画布」，不叫「关系」；e2e 不要去找「关系」标签。
- 校验只在登记、内容变化、归属关系变化时重算，改清单、改格子都不重算。样例里各张图的 `.bmeta` 要在第一次扫描之前就把格子、清单、关系写全；e2e 不断言「改了清单以后校验结果跟着变」。
- 校验页现在显示的是规则的标识（`sheet-depth` 这样的）。第 5 条做完以后，e2e 里核对 ID 图的校验页上有中文的规则名、没有 `sheet-` 开头的字样。
- 部件清单里的名字要是内核造得出来的：一个名字在一个模型里只能用一次（`lid.band` 和 `base.band` 不能同时有），一个部件下面不能再有部件（有了 `lid.band` 就不能再有部件 `lid`）。样例的三个部件照这个起名。

**测试**：单测（web）：`compareParts` 对「模型和图完全一致」「某个部件高了一成」「源里多一个部件」「图里多一个部件」四种情况的数（`render` 用假的）；`buildReport` 新增的行（中英文）。e2e（`e2e/tests/m-modeling-reference.spec.ts`，用 `startModeling()`）：`bb create bowerbird.modeling:blockout --input id-map=modeling/sheet/<ID 图> --wait` 起粗模，生成的源在资产库里、带到 ID 图的来源关系；对它 `bb render --json` 的 `summary.data.compare.parts` 里每个部件每个视图的 `iou` 不低于 0.9；`bb render --param view=front --param overlay=reference` 出图成功；编辑器里打开「参考」能看到叠着的图（视口上多一个 `data-reference="turnaround"`）。

**接口**：Consumes D1 的 `shared/**`、V1、R1、E2。Produces 无（末端）。

**规模**：大。

---

## S4a `sample-import`：样例库里的底模

M1 的样例 `packages/modeling-kernel/fixtures/imported.model.ts` 引 `./base.glb`。样例生成脚本把内核 `fixtures/` 下的每份 `*.model.ts` 原样放进样例库的 `modeling/`，旁边没有 `base.glb`，所以它在样例库里一直是「处理失败」。D2、M1b 都合入以后做。

1. `fixtures/scripts/lib/modeling.mjs`：`modelingFiles()` 多交回一个 `modeling/base.glb`，由这个文件里的一个函数现写（纯 JavaScript 拼 GLB 的字节，不依赖构建，同样的输入逐字节相同）。内容照 `imported.model.ts` 开头的说明：两个带网格的节点，先 `Body`（一个方盒，网格里另带一小块和它不相连的碎片）后 `Handle`（一个小方盒），各带法线，材质各一种（有名字、底色、粗糙度、金属度），不带贴图、骨骼、动画。文件头的注释跟着改。
2. `packages/modeling-kernel/fixtures/imported.model.ts`：只改开头的注释（样例库里的 `base.glb` 由样例生成脚本写，内核的单测仍用 `writeGlb` 现写）。
3. `e2e/tests/m-modeling-import.spec.ts`（新，用 `startModeling()`）：
   - `bb render modeling/imported.model.ts --json`：exit 0，`summary.data.parts` 的名字是 `body`、`grip`、`grip_left`，总尺寸的高是 0.9（误差 1e-4 以内）。
   - `--param p.height=1.2`：高是 1.2。
   - `bb build modeling/imported.model.ts`：输出里有「已登记 modeling/imported.glb」；成品有到源的来源关系（角色 `model-source`）；源有到 `modeling/base.glb` 的来源关系（角色「数据文件」）。
   - 编辑器里打开这份源：`[data-model-editor]` 的 `data-run` 是 `ok`，大纲里有 `body`、`grip`、`grip_left`。
4. 现有的建模浏览器测试里，凡是数样例库里资产个数、失败个数的，跟着改。
5. 画布标签（ADR-131）：`packages/web/src/detail/DetailPage.tsx` 里标签名、`canvasMode`、取血缘数据、「返回创作画布」按钮都改用已经算好的 `hasCanvasCreators`（声明了 `ioRoutes` 的创建方式），不再用 `hasCreators`；相应的网页单测跟着改。`m-modeling-import.spec.ts` 里核对只装建模插件的样例库，源的详情页第二个标签叫「关系」。
6. `fixtures/scripts/generate-modeling.mjs`：`writeModeling` 不交回 `.bmeta` 的路径（它们不是资产，`startModeling()` 按交回的个数等资产登记），注释跟着改。D2 已经做了的就不重复。

**验收**：`npx vitest run --project node --project web fixtures packages/modeling-kernel` 通过；`pnpm --filter @bowerbird/e2e typecheck` 通过；调度方在测试机上跑 `m-modeling-import` 和原来那五组。

**接口**：Consumes D2 改过的样例生成脚本、M1b。Produces 无。

**规模**：小。

---

## Z1 `docs`：文档收口

- `modeling-plugin.md`：`status` 改 `已交付`；「待解决」里已经定了的去掉（沙箱的三件事、类型标注用 sucrase、源面板自己写）；`bb build` 出错时的写法（`build_failed`）；实际的操作名和 K1 报告里改过的例子对一遍「源的写法」；K1 报告里留下的内核缺口列进「待解决」，「LGAsset 的待办清单里另有 39 条」那半句照 K1 的报告改写（那份清单已经做完）；K3「审过以后定的」里那几条静态读不准的写法也列进去；Safari、Firefox 没验证过也列进去。
  - 波次 1 定下来、要照实写的：
    - 源对它引用的文件（别的源、贴图、底模）的关系是来源（`source`）加角色「引用的源」「数据文件」，不是引用（`uses`），见 ADR-128。设计文档「源的关系」和「待解决」里的这一条调度方已经改过，Z1 对着代码核一遍；`library-format.md`、`sync-and-integrity.md` 里提到模型源的关系时也照这个写。
    - 布尔的上限：一个模型最多 8 次布尔（一组工具里每个算一次）；工具只能是方盒、圆柱或一次拉伸出来的形体，不超过 64 个面；细分过的形体不能参与布尔；控制笼最多 64 个点。面数预算没有搬。
    - 装配：挂点的名字在一个模型里唯一，挂在它所在的刚体节点下；转轴带动的部件，全名里不带转轴的名字；转轴的轴向写在转轴节点自己的空间里。没给材质的部件不报错，成品里没有材质。
    - 成品：WebP 贴图用 `EXT_texture_webp` 并列为必需扩展（不认它的软件打不开这样的成品）；颜色换算到线性以后保留 6 位小数；网格和图片不写名字，节点名是部件名，材质名是源里的材质名；没有三角形的部件写成不带网格的节点。
    - 缩略图和摘要图：用源生成的 GLB 交给模型插件那一套画，和成品一致；带标尺的拼图只在 `bb render` 里出。部件 ID 图不带标尺、标题、格线和背景。
    - 检查的口径：整个在别的部件里面的算穿插、不算悬空；原地复制的算穿插；开口的网格没有「里面」；没有三角形的部件不参加判定；回放时不做这两项检查。
  - 波次 2 定下来、要照实写的：
    - 成品只由源决定（ADR-129）：按源里写的默认参数运行到底；编辑器保存后生成成品时，屏幕上那一次运行不是这样的就另跑一次；同时来的几次保存排队，只写最新保存的那份文本的成品；`bb build` 对模型源不接受参数。设计文档里这几处调度方已经改过，Z1 对着代码核一遍。
    - `bb render` 的参数：`step` 从 0 起，报告的回放行把界面上的步骤数也写出来；只给 `part` 时出这一件的斜视特写；`pick` 点到空处时报告里照说；没给尺寸时拼图 1536×1024、单张 1024×1024；正交视图用固定的底色。设计文档「给 Agent 的」调度方已经改过，Z1 对着代码核一遍。
    - 没有默认导出模型的源：缩略图和摘要图是写着文件名的占位图，不运行。
    - `api-and-agent.md`：`--param` 的值里可以有逗号，逗号后面跟着「名=」才算下一项（S3a）。
  - 波次 3 定下来、要照实写的：部件清单里名字的两条限制（一个名字只能用一次、部件下面不能再有部件）；粗模的源带到 ID 图和到四视图的两条来源关系，同名的源已经在时不覆盖，`--replace` 替换已有的源；校验的容差按图形的高算。设计文档里这几处调度方已经改过，Z1 对着代码核一遍。
  - 波次 3 审核后定下来、要照实写的：导入底模时部件名的规则；导入的网格每个三角形一块面、只叫 `mesh`，按面名边名的操作、布尔、套控制笼都不能用；整件用和拆开用只能选一种（ADR-130）；带不过来的贴图只提醒；GLB 里不读的东西（顶点色、第二套 UV、贴图变换、透明、自发光、遮蔽、`KHR_materials_*`、相机、灯光、变形目标）；底模没写法线时按平面着色。`api-and-agent.md` 里写上起粗模的命令 `bb create bowerbird.modeling:blockout --input id-map=<ID 图> [--param name=<名字>] [--replace <源>] [--dry-run] --wait`。设计文档「导入底模」调度方已经改过，Z1 对着代码核一遍。
  - 「待解决」再加（波次 3 审核）：启用建模插件以后详情页的「关系」标签变成「画布」，画布右边是生图的参数面板（外壳的规则是有任何创建方式就显示画布）；粗模的方盒互相穿插时报告会照提醒；底模的节点树里一个节点挂在两个父节点下时会读成两份（调度方读代码看到的）；先 `rename` 后 `dropLoose` 时，没动的面会算成 `dropLoose` 那一步造的，20 万个三角形的底模从运行到成品约 1.6 秒（这两条是 M1 自己报的，调度方没有另测）。「画布」那一条和校验不重跑那一条调度方已经写进设计文档，其余由 Z1 写。
  - 「待解决」再加（波次 3）：部件清单、格子信息或容差设置改了以后，`sheet-consistency` 不会自己重跑，要等图片内容变了或手动重新校验。
  - 「待解决」再加（波次 2）：编辑器的正交视图不能平移，面板的宽度不能拖；打开时没有默认导出模型的源，加上默认导出以后要等扫描器重读才开始运行，那时没保存的改动会丢；控制台有一条「Multiple instances of Three.js being imported」（建模插件的网页模块里自己带了一份 three）；报错的句子跟页面的语言、报告跟外壳的语言，两者不一致时会各说各的；缩略图和摘要图各运行一次源，没有缓存。
  - 「待解决」再加：参数的形状写错（该给位置的地方给了普通对象之类）时，报的是 JavaScript 自己的句子，有行号、没有改法，因为源只去掉类型、不做类型检查；报错的列号不准，行号准；在文件顶层直接调建模操作，错误码是 `thrown`，句子是内核的；源面板里报错的句子会盖住下面一两行（纯文本框撑不开行距）；穿插检查会漏掉「大三角形中间深深插进对方、三个角都不深、也没穿过对方的面」这一种。
  - ADR-125 第 6 条要的确认：作者已于 2026-12-13 确认内核可以搬进公开仓库（只限内核），在文档「相关」里记一句。搬进来的代码按仓库的许可发布，不另加许可文件。
- `plugin-system.md`：信任模型那一条照 ADR-122 第 5 条改；网页接口加 `FormatView.build`；内置插件的清单加建模（可选）。
- `api-and-agent.md`：能力表加 `build`；错误表加 `build_failed`；安全一节写明命令的浏览器照常执行页面的内容安全策略（ADR-127）。
- `README.md`、`docs/usage.md`、`api-and-agent.md`：「十八个工具」改成十九个，工具清单里加 `bb_build`。
- `library-format.md`：写明资产库里可以有模型源，以及它生成的成品的来源关系。
- `builtin-plugins.md`：加「建模」一节，指到 `modeling-plugin.md`；图片一节提一句 ID 图的部件清单字段。
- `sync-and-integrity.md`：「上游已更新」的处理方式里加「重新生成成品」。
- `engineering.md`：构建一节写明建模插件的构建多两步（打 Worker 的包、拷内置环境图），发布包因此多约 8.5 MB 的环境图。
- `.spec/AGENTS.md`：内置插件的个数和包的清单。
- `/lumio:lint` 通过。

**规模**：小（纯文档）。

---

## 计划之外

设计文档「分期 · 之后」里的各项：视口里点选面做操作并写出代码、局部修形、贴图、骨骼与动画、转 FBX、六视图、更快的一轮。各自另立设计和计划。
