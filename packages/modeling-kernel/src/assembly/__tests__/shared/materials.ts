// build.test.ts 用的另一份「源」：在子目录里定义的材质，贴图路径相对这份源（shared/），不是相对入口。
import { defineMaterial } from "../../../index.js";

export const brass = defineMaterial("brass", { color: "#b5a642", metallic: 1, roughness: 0.3, colorMap: "../tex/brass.png" });
