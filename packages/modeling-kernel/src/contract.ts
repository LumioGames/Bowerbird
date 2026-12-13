/**
 * What running a model source hands back (modeling-plugin.md, plan 2026-12-13 card S0「契约」): the built model, the
 * steps that made it, its parameter table, and the one error when it fails. Every other card lines up on these types;
 * change them only through the plan.
 *
 * 带 untilStep 运行时，model 是那一步之后还在的物体，各是根下面的一个 part，还没装配。
 */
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
