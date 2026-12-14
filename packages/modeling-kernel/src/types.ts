// 出自 LGAsset plugin/framework/types.ts（feat/lga-v6 e1e41bd）
// 建模内核内部的类型：物体、网格、坐标框、报错、生成范围和各组操作的签名。只放类型，不放实现；
// geom/、model/、assembly/ 用 `satisfies` 对齐这里的操作接口。对外交出去的结果（BuiltModel、StepRecord、ModelError）在 contract.ts。
// 从 LGAsset 搬来时去掉了贴图画布、材质库、显卡、多级 LOD 和生成结果（BuiltAsset）那几部分；
// 固定编号的材质换成 defineMaterial 定义的有名字的材质（MaterialRef）。

import type { ParamsSpec, SourceSite } from "./contract.js";

export type { ParamSpec, ParamsSpec, SourceSite } from "./contract.js";

// ===================== 基础值 =====================

// 二维点，写成元组 [u, v]。轮廓的两个坐标叫 u、v：挤出时 u 落在坐标框的 X、v 落在 Z；旋转时 u 是半径、v 是沿轴的高度。
export type Vec2 = readonly [number, number];

// 三维点或方向，写成元组 [X, Y, Z]，单位米，右手系 +Y 朝上。
export type Vec3 = readonly [number, number, number];

// 一个或一组：任何收物体的地方都可以收一组。
export type Many<T> = T | readonly T[];

// 坐标轴方向写法。
export type Direction = "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z";

// bbox 的取点写法：一到三个方向，如 "+Y-Z"；同轴重复报 NAME-004。
export type BboxPoint = Direction | `${Direction}${Direction}` | `${Direction}${Direction}${Direction}`;

// 平移量，在给定框自己的轴上算，单位米。
export interface Offset3 {
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
}

// 旋转量，单位度，在给定框自己的轴上算。
export interface Rotation3 {
  readonly rx?: number;
  readonly ry?: number;
  readonly rz?: number;
}

// 物体名：小写英文加下划线，一个模型里不重复。
export type ObjectName = string;

// 面名或边名：普通名（`top`）或带物体名的写法（`lid.top`）。
export type Name = string;

// 选面：名字、方向，或一组（取并集）。
export type FaceSelector = Many<Name | Direction>;

// 选边：只写名字，或一组名字。
export type EdgeSelector = Many<Name>;

// sRGB 颜色，写成 `#RRGGBB`（六位十六进制）。
export type ColorHex = `#${string}`;

// ===================== 坐标框 =====================

// 坐标框的纯数据：原点和三根单位轴，都在父级空间里。
export interface FrameData {
  readonly origin: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly z: Vec3;
}

// 坐标框：一个原点加三根轴；是值，不会被用掉。
export interface Frame extends FrameData {
  // 沿这个框自己的轴平移，返回新框。
  move(offset: Offset3): Frame;
  // 绕这个框自己的轴转，角度用度数，返回新框。
  turn(rotation: Rotation3): Frame;
}

// ===================== 轮廓和路径 =====================

// 二维轮廓：记录构造它的那一步，不记采样点；坐标是 u、v（见 Vec2）；圆的分段数到造形时才定，造形操作显式写了就用写的，没写取内核的默认段数。
export type Profile =
  | { readonly kind: "rect"; readonly w: number; readonly d: number; readonly r: number }
  | { readonly kind: "circle"; readonly d: number }
  | { readonly kind: "polygon"; readonly n: number; readonly d: number }
  | { readonly kind: "poly"; readonly points: readonly Vec2[]; readonly fillet: number };

// 放在高度 y 的截面，给 loft 用。
export interface Station {
  readonly kind: "station";
  readonly y: number;
  readonly profile: Profile;
}

// 三维折线路径，给 sweep、along 用；是值，不会被用掉。
export interface Path {
  readonly kind: "line";
  readonly points: readonly Vec3[];
  readonly fillet: number;
}

// ===================== 网格数据 =====================

// 多边形网格的一个面：顶点下标从外面看逆时针；每个角一个 UV，单位米。
export interface MeshFace {
  readonly verts: readonly number[];
  readonly uvs: readonly Vec2[];
  // 这块面的名字集合：普通名和带物体名的写法都在里面，按字典序排好。
  readonly names: readonly Name[];
}

// 网格的一条边：a < b；名字集合按字典序排好；hard 为假时法线在这条边两侧平滑过渡；crease 是控制笼的硬度，0 到 1。
export interface MeshEdge {
  readonly a: number;
  readonly b: number;
  readonly names: readonly Name[];
  readonly hard: boolean;
  readonly crease: number;
}

// 只读多边形网格：Solid 和 ControlCage 内部都是它，geom、model、assembly 共用。
// 坐标在物体自己的空间里；edges 列出全部边，按 (a, b) 排序。
export interface MeshData {
  readonly positions: readonly Vec3[];
  readonly faces: readonly MeshFace[];
  readonly edges: readonly MeshEdge[];
  // 导入的网格（importGlb）才有，见 ImportedMesh；内核自己造的网格没有这一项。
  readonly imported?: ImportedMesh;
}

// 导入的网格带着的东西：底模自己的法线，每块面每个角一条（和 faces[i].verts 一一对应），物体自己的空间里，单位长度。
// 有它就是导入的网格：每块面是一个三角形，面名只有 mesh，边没有名字。按面名、边名、朝向选面选边的操作见到它就报 IMPORT-003
// （第一期只能整件操作）；交出去时法线用它、不按软硬边重算，也不交出边。
export interface ImportedMesh {
  readonly normals: readonly (readonly Vec3[])[];
}

// ===================== 物体 =====================

// 一次操作的记录：哪个操作、在哪一行；用掉输入的报错和回放都用它。
export interface OpRecord {
  readonly op: OpName;
  readonly site: SourceSite | null;
}

// 物体身上的声明：material、joint 写这里，不用掉物体；copy、mirror、at、分布器的副本带着它。
// 字段可写，只由内核的声明操作写；源代码不碰。
export interface ObjectDecl {
  material: MaterialRef | null;
  joint: Joint | null;
}

// 物体的生命状态：被哪个操作用掉了；用掉后再用就报 CODE-010。字段只由内核写。
export interface ObjectLife {
  consumedBy: OpRecord | null;
}

// 物体共有的部分：名字、在父级里的摆放、声明、生命状态、造出它的那一步。
export interface ObjectBase {
  readonly name: ObjectName;
  // 物体自己的框在父级空间里的位置；at 改的是它。
  readonly placement: FrameData;
  readonly decl: ObjectDecl;
  readonly life: ObjectLife;
  readonly createdBy: OpRecord;
}

// 建模对象：带有名字的面和边，一种材质。
export interface Solid extends ObjectBase {
  readonly kind: "solid";
  readonly mesh: MeshData;
  // UV 块的归属：copy、mirror、分布器的副本和原件共用同一块，取原件的物体名。
  readonly uvKey: ObjectName;
}

// 控制笼：粗的多边形网格，推拉点后细分成光滑的 Solid；最多 64 个点。
export interface ControlCage extends ObjectBase {
  readonly kind: "cage";
  readonly mesh: MeshData;
  readonly uvKey: ObjectName;
}

// 部件、挂点、转轴的集合。
export interface Assembly extends ObjectBase {
  readonly kind: "assembly";
  readonly parts: readonly (Solid | Assembly)[];
  readonly anchors: readonly AnchorDecl[];
}

// 能摆放、能取框的物体。
export type Placeable = Solid | ControlCage | Assembly;

// 能做传统建模编辑的物体：收哪种返回同一种。
export type Editable = Solid | ControlCage;

// 装配体上声明的挂点：名字和坐标框（在这个装配体自己的空间里）；它跟着哪个刚体动要到装配时才定（转轴可以在 assembly 之后才声明）。
export interface AnchorDecl {
  readonly name: Name;
  readonly frame: FrameData;
}

// 挂点：有名字的坐标框，+Y 是往外、往上；frame 是静止姿态下模型空间里的坐标框，
// part 是它跟着动的刚体：声明它的装配体最近的带转轴的那一层的子物体名，没有就是不动的那部分（""）。
export interface Anchor extends AnchorDecl {
  readonly part: string;
}

// 转轴种类：hinge 绕轴转（范围是度），slide 沿轴滑（范围是米）。
export type JointKind = "hinge" | "slide";

// 转轴范围 [下限, 上限]，必须包含 0，上限大于下限。
export type JointRange = readonly [number, number];

// 转轴：名字、子部件、支点、轴、范围。
export interface Joint {
  readonly name: Name;
  readonly child: ObjectName;
  readonly pivot: FrameData;
  readonly kind: JointKind;
  // 父级空间里的方向。
  readonly axis: Direction;
  readonly range: JointRange;
}

// ===================== 材质 =====================

// defineMaterial 的第二个参数：不写的取默认值；colorMap、normalMap 是相对调用 defineMaterial 的那份源的路径。
export interface MaterialValues {
  readonly color?: string;
  readonly roughness?: number;
  readonly metallic?: number;
  readonly colorMap?: string;
  readonly normalMap?: string;
}

// 一种有名字的材质：defineMaterial 的结果（defined 为真），或 material(物体, "名字") 只给了名字（defined 为假，数值取默认）。
// values、stack 原样记下，到用的时候（material 那一步、装配成 BuiltModel 时）才检查，报错指回 defineMaterial 那一行。
export interface MaterialRef {
  readonly kind: "material";
  readonly name: string;
  readonly defined: boolean;
  readonly values: MaterialValues;
  // 调用 defineMaterial 时的调用栈文字；只给名字的没有。底模带来的材质是调用 importGlb 时的。
  readonly stack: string | null;
  // 底模（importGlb）带来的材质才有，见 ImportedMaterialSource。
  readonly imported?: ImportedMaterialSource;
}

// 底模带来的材质从哪来：底模在资产库里的路径，和它自己的贴图。这种材质的 colorMap、normalMap 写的是
// 「<底模的路径>#<图片在 GLB 里的下标>」，不是相对源的路径：贴图的字节就在 images 里，不去这次运行的 files 里找。
export interface ImportedMaterialSource {
  readonly glb: string;
  readonly images: Readonly<Partial<Record<"colorMap" | "normalMap", EmbeddedImage>>>;
}

// 底模里的一张图片：PNG、JPEG 或 WebP 的字节。
export interface EmbeddedImage {
  readonly mime: "image/png" | "image/jpeg" | "image/webp";
  readonly data: Uint8Array;
}

// ===================== 模型定义 =====================

// build 收到的参数值。
export type ParamValues = Readonly<Record<string, number>>;

// defineModel 收的定义：模型名、参数表（可以不写）、build。
export interface ModelDef {
  readonly name: string;
  readonly params?: ParamsSpec;
  build(p: Record<string, number>): unknown;
}

// defineModel 的结果，模型源的默认导出。定义原样记下，到 runModel 才检查。
export interface Model {
  readonly kind: "model";
  readonly def: unknown;
  // 调用 defineModel 时的调用栈文字。
  readonly stack: string | null;
}

// ===================== 报错 =====================

// 错误码。CODE、NAME、GEOM、MODEL、ASM、CORE 几组沿用 LGAsset 的号（去掉前缀）；MAT 是材质；
// IMPORT 是底模：001 读不了（不是 GLB、数据坏了、引用了外部文件、贴图不是 PNG/JPEG/WebP、没有网格），
// 002 用了压缩，003 导入的网格只能整件操作；
// 后面几个是运行一份源时的码，和 contract.ts 的 ModelError.code 同一套。
export type ModelingErrorCode =
  | "CODE-001"
  | "CODE-002"
  | "CODE-004"
  | "CODE-006"
  | "CODE-010"
  | "CODE-012"
  | "NAME-001"
  | "NAME-002"
  | "NAME-003"
  | "NAME-004"
  | "NAME-005"
  | "NAME-006"
  | "GEOM-001"
  | "GEOM-002"
  | "GEOM-003"
  | "GEOM-004"
  | "GEOM-005"
  | "GEOM-006"
  | "GEOM-007"
  | "GEOM-008"
  | "MODEL-001"
  | "MODEL-002"
  | "MODEL-003"
  | "MODEL-004"
  | "MODEL-005"
  | "MODEL-007"
  | "ASM-001"
  | "ASM-002"
  | "ASM-003"
  | "ASM-004"
  | "ASM-005"
  | "ASM-008"
  | "MAT-001"
  | "MAT-002"
  | "IMPORT-001"
  | "IMPORT-002"
  | "IMPORT-003"
  | "CORE-001"
  | "CORE-002"
  | "CORE-003"
  | "CORE-004"
  | "no-model"
  | "missing-file"
  | "bad-step";

// ModelingError 的构造参数，按句子里的顺序：错误码、位置、物体和这一步、问题（实际值和范围）、合法名字和最接近的一个、下一步怎么改。
export interface ModelingErrorInit {
  readonly code: ModelingErrorCode;
  readonly site?: SourceSite;
  readonly object?: ObjectName;
  // 这一步的写法，如 `bevel(base, 'sides')`。
  readonly step?: string;
  readonly problem: string;
  readonly actual?: string | number;
  readonly allowed?: string;
  readonly validNames?: readonly string[];
  readonly closest?: string;
  readonly fix: string;
}

// 带错误码的报错：内核一律抛它，message 是一句中文（不含错误码和位置，那两样在字段里）。
export interface ModelingErrorShape extends Error, ModelingErrorInit {
  readonly name: "ModelingError";
}

// ModelingError 类的构造签名；类本身在 core/error.ts。
export type ModelingErrorConstructor = new (init: ModelingErrorInit) => ModelingErrorShape;

// ===================== 生成范围 =====================

// 由档位决定的旋钮：一整圈的分段数、控制笼细分级数、倒角段数（null 是照代码写的）。
export interface LodKnobs {
  readonly circleSegments: number;
  readonly subdivisionLevels: number;
  readonly bevelSegments: number | null;
}

// 当前这次运行的范围：档位和它的旋钮；源代码的操作不带 ctx，只能从这里取。
export interface BuildScope {
  readonly lod: number;
  readonly knobs: LodKnobs;
}

// 生成范围的入口：runModel 用 runInScope 包住 build，造形和细分操作用 currentScope 取分段数；实现在 core/scope.ts。
export interface ScopeOps {
  currentScope(): BuildScope;
  runInScope<T>(scope: BuildScope, fn: () => T): T;
}

// ===================== 操作接口（实现模块用 satisfies 对齐） =====================

// at 的四种收法：一个物体放到一个框；一个物体按一组框各放一份（副本叫 `<物体名>_<序号>`，序号按框的先后从 1 起）；一组物体放到同一个框；一组物体加一组框，等于逐个物体按这组框各放一份，结果按物体、再按框的先后排。
export interface AtFn {
  <T extends Placeable>(obj: T, frame: Frame, offset?: Offset3): T;
  <T extends Placeable>(obj: T, frames: readonly Frame[], offset?: Offset3): T[];
  <T extends Placeable>(objs: readonly T[], frame: Frame, offset?: Offset3): T[];
  <T extends Placeable>(objs: readonly T[], frames: readonly Frame[], offset?: Offset3): T[];
}

// copy 的两种收法：一个物体加新名字，或一组物体加同样个数的一组新名字；新名字必填，不用掉原物体。
export interface CopyFn {
  <T extends Placeable>(obj: T, name: ObjectName): T;
  <T extends Placeable>(objs: readonly T[], names: readonly ObjectName[]): T[];
}

// mirror 的两种收法：以父级空间的 X=0 或 Z=0 平面镜像，带着转轴一起翻；沿用输入物体的名字，用掉输入。
export interface MirrorFn {
  <T extends Placeable>(obj: T, plane: "x" | "z"): T;
  <T extends Placeable>(objs: readonly T[], plane: "x" | "z"): T[];
}

// 带圆的造形操作可以显式写一整圈的分段数（不小于 3 的整数）；圆角、倒圆按它们占一整圈的比例取段数。不写取默认段数。
export interface SegmentsOption {
  readonly segments?: number;
}

// 几何内核的操作：轮廓和路径、造形、布尔、摆放和重复；实现在 geom/。
export interface GeomOps {
  // 矩形，中心在原点，可带圆角半径。
  rect(w: number, d: number, options?: { readonly r?: number }): Profile;
  // 圆，直径 d。
  circle(d: number): Profile;
  // 正 n 边形，外接圆直径 d，第一个角在 +X。
  polygon(n: number, d: number): Profile;
  // 折线围成的轮廓，点写成元组 [u, v]；fillet 是每个拐角的倒圆半径（米），默认 0。
  poly(points: readonly Vec2[], options?: { readonly fillet?: number }): Profile;
  // 放在高度 y 的截面。
  station(y: number, profile: Profile): Station;
  // 三维折线路径，点写成元组 [X, Y, Z]；fillet 是每个拐角的倒圆半径（米），默认 0。
  line(points: readonly Vec3[], options?: { readonly fillet?: number }): Path;
  // 轮廓的 u、v 落在 X、Z 上，从 Y=0 往 +Y 挤出高 h；面 top/bottom/side，边 top/bottom/side。
  extrude(name: ObjectName, profile: Profile, h: number, options?: SegmentsOption): Solid;
  // 同 extrude(名, rect(w, d), h)。
  box(name: ObjectName, w: number, h: number, d: number): Solid;
  // 同 extrude(名, circle(d), h, options)。
  cylinder(name: ObjectName, d: number, h: number, options?: SegmentsOption): Solid;
  // 轮廓的 u 是半径、v 是沿轴（+Y）的高度，绕 Y 轴转，angle 默认 360；segments 管转一整圈的段数，也管轮廓里的圆。
  revolve(name: ObjectName, profile: Profile, options?: { readonly angle?: number } & SegmentsOption): Solid;
  // 圆顶：底面是直径 d 的圆、在 Y=0，上面是高 h 的球冠，顶点在 (0, h, 0)；面 bottom/side，边 bottom（硬边），球冠各圈之间是软边；
  // segments 管一圈的段数、rings 管从底到顶几圈，不写取默认（rings 按球冠的圆弧占一整圈的比例）；h 不是正数或大于半径报 GEOM-002。
  dome(name: ObjectName, d: number, h: number, options?: { readonly segments?: number; readonly rings?: number }): Solid;
  // 两个以上截面放样；面 side/start/end，边 seam/start/end。
  loft(name: ObjectName, stations: readonly Station[], options?: SegmentsOption): Solid;
  // 轮廓沿路径扫掠，名字同 loft；segments 也管路径的倒圆。
  sweep(name: ObjectName, profile: Profile, path: Path, options?: SegmentsOption): Solid;
  // 从目标里挖掉工具；用掉目标和工具。
  subtract(target: Solid, ...tools: readonly Many<Solid>[]): Solid;
  // 合成一个物体。
  union(target: Solid, ...others: readonly Many<Solid>[]): Solid;
  // 留共同的部分。
  intersect(target: Solid, tool: Solid): Solid;
  // 取面上的框：原点在面中心，+Y 是外法线；不用掉物体。
  face(obj: Editable, selector: FaceSelector): Frame;
  // 取包围盒上的框；不用掉物体。
  bbox(obj: Placeable, point: BboxPoint): Frame;
  // 取物体自己空间里的一点，按给的角度转；不用掉物体。
  local(obj: Placeable, at?: Offset3 & Rotation3): Frame;
  // 把物体的原点放到框上。
  at: AtFn;
  // 一份独立的副本，带着声明；必须起新物体名。
  copy: CopyFn;
  // 镜像。
  mirror: MirrorFn;
  // 父级 XZ 平面上 nx × nz 的网格，间距 px、pz，中心在原点。
  grid(nx: number, nz: number, px: number, pz: number): Frame[];
  // XZ 平面上半径 r 的圆上均分 n 个，第一个在 +X，每个框的 +X 朝外。
  ring(n: number, r: number): Frame[];
  // 沿路径等距排，按个数或按间距；框的轴和父级相同。
  along(path: Path, spacing: { readonly count: number } | { readonly pitch: number }): Frame[];
}

// pull 的两种推法：平移选中面上的点，或以这块面的中心缩放。
export type PullMove = Offset3 | { readonly scale: number };

// 传统建模和控制笼的操作；实现在 model/。
export interface ModelOps {
  // 选的面沿各自法线挤出，距离为负往里压；新侧墙默认叫 extrude。
  extrudeFaces<T extends Editable>(obj: T, faces: FaceSelector, distance: number, options?: { readonly as?: Name }): T;
  // 选的面向内收一圈，那圈默认叫 inset。
  inset<T extends Editable>(obj: T, faces: FaceSelector, width: number, options?: { readonly as?: Name }): T;
  // 选的边倒角，segments 默认 1，倒角面默认叫 bevel。
  bevel<T extends Editable>(
    obj: T,
    edges: EdgeSelector,
    width: number,
    options?: { readonly segments?: number; readonly as?: Name },
  ): T;
  // 选的四边形面带加 count 圈线，count 默认 1，新线默认叫 loop。
  loopCut<T extends Editable>(obj: T, faces: FaceSelector, options?: { readonly count?: number; readonly as?: Name }): T;
  // 粗的 Solid 变成控制笼。
  cage(obj: Solid): ControlCage;
  // 平移或缩放选中面上的点。
  pull(cage: ControlCage, faces: FaceSelector, move: PullMove): ControlCage;
  // 给边设硬度，0 到 1。
  crease(cage: ControlCage, edges: EdgeSelector, hardness: number): ControlCage;
  // Catmull-Clark 细分，名字传下去。
  subdivide(cage: ControlCage): Solid;
}

// 装配和声明的操作；实现在 assembly/。
export interface AssemblyOps {
  // 声明材质：defineMaterial 的结果或只给名字；一个 Solid 只有一种材质，在复制、分布之前声明。
  material(obj: Many<Solid>, material: MaterialRef | string): void;
  // 把部件收成一个 Assembly，anchors 是「挂点名 → 框」。
  assembly(
    name: ObjectName,
    parts: readonly Many<Solid | Assembly>[],
    options?: { readonly anchors?: Readonly<Record<Name, Frame>> },
  ): Assembly;
  // 声明转轴；子部件先用同一个框 at 好。
  joint(
    name: Name,
    child: Solid | Assembly,
    pivot: Frame,
    options: { readonly kind: JointKind; readonly axis: Direction; readonly range: JointRange },
  ): void;
}

// scaleTo 的目标：高（Y）、宽（X）、深（Z）里正好给一项，米。
export interface ScaleTarget {
  readonly height?: number;
  readonly width?: number;
  readonly depth?: number;
}

// 导入底模和整件的操作；实现在 api/import.ts。
export interface ImportOps {
  // 把这次运行的 files 里的一个 GLB（路径相对调用它的那份源）读成一个装配：每个带网格的节点一个部件，材质原样带过来。
  importGlb(name: ObjectName, path: string): Assembly;
  // 以物体自己的原点等比缩放，让它在自己空间里的高、宽或深等于给的那一项。
  scaleTo<T extends Placeable>(obj: T, target: ScaleTarget): T;
  // 去掉不和主体相连的碎片：默认只留面数最多的一块，keep 给数字时留面数不少于它的；装配体对每个部件各做一次。
  dropLoose<T extends Placeable>(obj: T, opts?: { readonly keep?: "largest" | number }): T;
  // 换一个物体名。
  rename<T extends Placeable>(obj: T, name: ObjectName): T;
}

// 源代码里能用的操作名（记录、报错用）。
export type OpName = keyof GeomOps | keyof ModelOps | keyof AssemblyOps | keyof ImportOps;
