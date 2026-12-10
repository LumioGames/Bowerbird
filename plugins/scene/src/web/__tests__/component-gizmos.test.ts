/**
 * Component gizmos (「组件扩展点」网页模块里的 `gizmo(fields)`): each helper shape becomes the three.js object the viewer
 * draws — in the scene's coordinates turned into three.js space, in its own colour or the highlight when selected —
 * and `ComponentGizmos` keeps one group per object carrying such a component, placed where the object is.
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { ComponentGizmos, GIZMO_COLOUR, GIZMO_SELECTED, gizmoObject, paintGizmo, type GizmoScene } from '../viewer/gizmos'
import type { GizmoShape, SceneComponentView } from '../components'

// jsdom draws no canvas (it says so on the console); the label is then a plain sprite
if (typeof HTMLCanvasElement !== 'undefined') HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext

const hex = (o: THREE.Object3D): string => {
  let c: THREE.Color | null = null
  o.traverse(x => { const m = (x as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined; if (!c && m?.color) c = m.color })
  return '#' + (c as THREE.Color | null)!.getHexString().toUpperCase()
}
const points = (o: THREE.Object3D): number[][] => {
  const a = ((o as THREE.Line).geometry.getAttribute('position') as THREE.BufferAttribute)
  return Array.from({ length: a.count }, (_, i) => [a.getX(i), a.getY(i), a.getZ(i)].map(n => Math.round(n * 1e6) / 1e6 + 0))
}

describe('gizmoObject', () => {
  const shapes: GizmoShape[] = [
    { kind: 'point', at: [1, 2, 3] },
    { kind: 'line', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], color: '#FF0000' },
    { kind: 'box', size: [2, 4, 6], center: [0, 1, 0] },
    { kind: 'sphere', radius: 1.5, center: [0, 0, 2] },
    { kind: 'arrow', to: [0, 3, 0] },
    { kind: 'text', at: [0, 2, 0], text: 'spawn' }
  ]

  it('turns each shape into the matching three.js object, in its colour', () => {
    const g = gizmoObject(shapes, 'gltf')
    expect(g.children.map(c => c.userData.gizmo)).toEqual(['point', 'line', 'box', 'sphere', 'arrow', 'text'])
    const [point, line, box, sphere, arrow, text] = g.children as THREE.Object3D[]
    expect(point).toBeInstanceOf(THREE.Points)
    expect(points(point!)).toEqual([[1, 2, 3]])
    expect(line).toBeInstanceOf(THREE.Line)
    expect(points(line!)).toEqual([[0, 0, 0], [1, 0, 0], [1, 1, 0]])
    expect(hex(line!)).toBe('#FF0000')
    expect(box).toBeInstanceOf(THREE.LineSegments)
    expect(box!.position.toArray()).toEqual([0, 1, 0])
    const bb = new THREE.Box3().setFromBufferAttribute((box as THREE.LineSegments).geometry.getAttribute('position') as THREE.BufferAttribute)
    expect(bb.getSize(new THREE.Vector3()).toArray()).toEqual([2, 4, 6])
    // a sphere is three rings around its centre
    expect(sphere!.children).toHaveLength(3)
    expect(sphere!.children.every(c => c instanceof THREE.LineLoop)).toBe(true)
    const ring = new THREE.Box3().setFromBufferAttribute((sphere!.children[0] as THREE.LineLoop).geometry.getAttribute('position') as THREE.BufferAttribute)
    expect(ring.getCenter(new THREE.Vector3()).z).toBeCloseTo(2)
    expect(ring.getSize(new THREE.Vector3()).x).toBeCloseTo(3)
    expect(arrow).toBeInstanceOf(THREE.ArrowHelper)
    expect(arrow!.position.toArray()).toEqual([0, 0, 0])
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(arrow!.quaternion).toArray().map(n => Math.round(n * 1e6) / 1e6 + 0)).toEqual([0, 1, 0])
    expect((arrow as THREE.ArrowHelper).line.scale.y + (arrow as THREE.ArrowHelper).cone.scale.y).toBeCloseTo(3)
    expect(text).toBeInstanceOf(THREE.Sprite)
    expect(text!.userData.text).toBe('spawn')
    expect(text!.position.toArray()).toEqual([0, 2, 0])
    for (const o of [point, box, sphere, arrow, text]) expect(hex(o!)).toBe(GIZMO_COLOUR)
  })

  it('is in the highlight colour when its object is selected, and goes back to its own', () => {
    const g = gizmoObject(shapes, 'gltf', true)
    for (const o of g.children) expect(hex(o)).toBe(GIZMO_SELECTED)
    paintGizmo(g, false)
    expect(hex(g.children[1]!)).toBe('#FF0000')
    expect(hex(g.children[0]!)).toBe(GIZMO_COLOUR)
  })

  it('reads the shapes in the scene\'s coordinates (Z up in blender, centimetres in unreal)', () => {
    const [p] = gizmoObject([{ kind: 'point', at: [1, 2, 3] }], 'blender').children
    // blender (x, y, z) → three.js (x, z, −y)
    expect(points(p!)).toEqual([[1, 3, -2]])
    const [u] = gizmoObject([{ kind: 'sphere', radius: 100 }], 'unreal').children
    const ring = new THREE.Box3().setFromBufferAttribute((u!.children[0] as THREE.LineLoop).geometry.getAttribute('position') as THREE.BufferAttribute)
    expect(ring.getSize(new THREE.Vector3()).toArray().sort()[2]).toBeCloseTo(2)
  })

  it('leaves out a shape that is not well formed', () => {
    const bad = [
      { kind: 'point', at: [1, 2] }, { kind: 'line', points: [[0, 0, 0]] }, { kind: 'sphere', radius: -1 },
      { kind: 'arrow', to: [0, 0, 0] }, { kind: 'text', at: [0, 0, 0], text: '' }, { kind: 'cone' }, null
    ] as unknown as GizmoShape[]
    expect(gizmoObject(bad, 'gltf').children).toHaveLength(0)
  })
})

describe('ComponentGizmos', () => {
  function sceneOf(values: Record<string, unknown>) {
    const node = new THREE.Group()
    node.position.set(5, 0, 0)
    node.updateMatrixWorld(true)
    const rt: GizmoScene = {
      doc: { coordinates: 'gltf' },
      index: {
        order: ['tree', 'rock'],
        get: (p: string) => (p === 'tree' ? { object: { components: { 'acme.fx:wind': values } } } : { object: { components: { model: {} } } })
      },
      objectOf: (p: string) => (p === 'tree' ? node : undefined),
      valuesAt: () => ({ 'acme.fx:wind': values })
    }
    return { rt, node }
  }
  const calls: unknown[] = []
  const views = new Map<string, SceneComponentView>([['acme.fx:wind', {
    type: 'acme.fx:wind',
    gizmo: fields => { calls.push(fields); return [{ kind: 'arrow', to: [Number(fields.gust ?? 1), 0, 0] }] }
  }]])

  it('one group per object carrying the component, where the object is; built again only when its values change', () => {
    calls.length = 0
    const g = new ComponentGizmos(views)
    const { rt, node } = sceneOf({ gust: 2 })
    g.update(rt, 0)
    expect(g.count).toBe(1)
    const group = g.root.children[0] as THREE.Group
    expect(group.matrix.elements[12]).toBe(5)
    expect(calls).toEqual([{ gust: 2 }])
    node.position.set(7, 0, 0)
    g.update(rt, 0.5)
    expect(g.root.children[0]).toBe(group)
    expect(group.matrix.elements[12]).toBe(7)
    expect(calls).toHaveLength(1)
    g.select('tree')
    expect(hex(group.children[0]!)).toBe(GIZMO_SELECTED)
    g.update(sceneOf({ gust: 4 }).rt, 1)
    expect(calls).toHaveLength(2)
    // built again, still selected
    expect(hex(g.root.children[0]!.children[0]!)).toBe(GIZMO_SELECTED)
    g.select(null)
    expect(hex(g.root.children[0]!.children[0]!)).toBe(GIZMO_COLOUR)
  })

  it('a gizmo that throws draws nothing; without views there is nothing to draw', () => {
    const g = new ComponentGizmos(new Map([['acme.fx:wind', { type: 'acme.fx:wind', gizmo: () => { throw new Error('boom') } }]]))
    g.update(sceneOf({}).rt, 0)
    expect(g.root.children[0]!.children).toHaveLength(0)
    const none = new ComponentGizmos()
    none.update(sceneOf({}).rt, 0)
    expect(none.count).toBe(0)
  })
})
