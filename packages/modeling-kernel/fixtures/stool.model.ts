import { defineModel, defineMaterial, box, cylinder, bevel, material, at, local, assembly } from 'bowerbird:modeling'

const oak = defineMaterial('oak', { color: '#8a5a2b', roughness: 0.7 })

export default defineModel({
  name: 'stool',
  params: {
    height: { default: 0.45, min: 0.3, max: 0.6 },
    seat: { default: 0.32, min: 0.2, max: 0.5 },
  },
  build(p) {
    let seat = cylinder('seat', p.seat, 0.03)            // 一行一步：一个叫 seat 的圆柱
    seat = bevel(seat, 'top', 0.004)                      // 按名字选边，倒角
    material(seat, oak)
    const leg = box('leg', 0.03, p.height - 0.03, 0.03)
    material(leg, oak)
    seat = at(seat, local(leg, { y: p.height - 0.03 }))   // 摆在腿的顶面上
    return assembly('stool', [seat, leg])
  },
})
