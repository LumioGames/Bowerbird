# ADR-078：模型插件内置六张真实的 CC0 HDR 环境图，取代代码生成的环境

状态：Accepted
日期：2026-11-28

## 背景

[ADR-056](ADR-056-model-plugin-details.md)「环境」一段定了内置环境在代码里生成，不带 HDRI 文件。现在的四种（工作室、日落、阴天、夜晚）是一个渐变天空加几块发光板。当初这样做是为了不带第三方文件。

这样生成的光比较假，和 Blender、SP 里看到的差得远。[ADR-075](ADR-075-library-looks-and-custom-shaders.md) 的默认 LookDev 要参考这两个工具，它们自带的都是真实拍摄的 HDR。

## 决策

- 模型插件内置六张 Poly Haven 的 HDR，分辨率 1K：工作室（默认）、室内、室外晴天、阴天、日落、夜晚。插件因此大约多十来 MB。
- Poly Haven 的资源是 CC0（公有领域），可以随插件分发，不用署名。Blender 自带的 LookDev 环境图也来自这里。
- 每张对应一份内置 LookDev，名字是 `builtin:studio`、`builtin:interior`、`builtin:outdoor`、`builtin:overcast`、`builtin:sunset`、`builtin:night`。
- 具体用哪几张，实现时挑，挑的标准是：
  - 光的方向清楚，看得出模型的体积；
  - 颜色不过分偏，适合检查贴图。
- 挑定后，文件名和出处页面记进 `THIRD_PARTY_NOTICES.md`（虽然 CC0 不要求署名）。
- 原来代码生成的四种环境去掉。资产库设置里存过的 `defaultEnvironment` 按名字对到同名的内置 LookDev（ADR-075）。
- 缩略图的默认环境换成新的「工作室」后，所有模型的缩略图会按新键重新懒渲染一次（插件版本也会变）。

## 替代方案与否决理由

- **保留代码生成的环境**：不加体积，但光假，达不到「参考 Blender、SP」的默认效果。
- **带 2K 或 4K 的 HDR**：作为光源 1K 已经够，背景还可以模糊；更大的分辨率让插件多几十 MB。
- **不内置，第一次用时从网上下载**：要联网，离线用不了；也违背「打开就能用」。

## 兼容影响

- ADR-056「环境」一段中「内置的环境在代码里生成……不带 HDRI 文件」由本条取代；ADR-056 其余不变。
- knowledge/features/builtin-plugins.md：查看器功能表的「环境」一行、缩略图的默认环境、设置。
- THIRD_PARTY_NOTICES.md：列出六张 HDR。
