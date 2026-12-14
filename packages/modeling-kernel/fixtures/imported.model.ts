// 导入底模的样例。底模 ./base.glb 不进仓库：两个带网格的节点 Body（网格里带一块悬空的碎片）和 Handle。
// 样例库里的 modeling/base.glb 由样例生成脚本写（fixtures/scripts/lib/modeling.mjs 的 baseGlb），内核的单测用 writeGlb 现写。
import { defineModel, defineMaterial, importGlb, dropLoose, scaleTo, rename, material, copy, mirror, assembly } from 'bowerbird:modeling'

const brass = defineMaterial('brass', { color: '#b5a642', roughness: 0.3, metallic: 1 })

export default defineModel({
  name: 'imported',
  params: {
    height: { default: 0.9, min: 0.3, max: 2 },
  },
  build(p) {
    let base = importGlb('base', './base.glb')          // 每个带网格的节点一个部件，材质原样带过来
    base = dropLoose(base)                               // 去掉不和主体相连的碎片
    base = scaleTo(base, { height: p.height })           // 等比缩放到给的高度
    const [body, handle] = base.parts
    material(handle, brass)                              // 换成源里定义的材质
    const grip = rename(handle, 'grip')
    const twin = mirror(copy(grip, 'grip_left'), 'x')    // 复制一份，镜像到另一边
    return assembly('imported', [body, grip, twin])
  },
})
