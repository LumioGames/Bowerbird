/**
 * Component gizmos (scene-plugin.md「组件扩展点」网页模块里的 `gizmo(fields)`): the helper shapes another plugin's
 * component returns — point, line, box, sphere, arrow, text — drawn by the scene viewer with its own three.js, in the
 * carrying object's local space, the selected object's in the highlight colour. They are drawn on top of the picture
 * in the stage's helper pass (with the transform gizmo), never inside the look, the bounds or the picking.
 *
 * `gizmoObject` turns shapes into three.js objects (tested on its own); `ComponentGizmos` keeps one group per object
 * carrying a component with a gizmo, rebuilt when the component's values change and placed where the object is.
 */
import * as THREE from 'three'
import type { Coordinates } from '@bowerbird/three-kit/shared/lookdev/format'
import { toThreePos } from '@bowerbird/three-kit/shared/lookdev/space'
import type { Vec3 } from '../../shared/v3/types'
import type { GizmoShape, SceneComponentView } from '../components'

/** Shapes that say no colour. */
export const GIZMO_COLOUR = '#F2B544'
/** Every shape of the selected object. */
export const GIZMO_SELECTED = '#3D8BFF'

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n))
const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)

function material(kind: 'line' | 'point', colour: string): THREE.LineBasicMaterial | THREE.PointsMaterial {
  const common = { color: new THREE.Color(colour), transparent: true, opacity: 0.95, depthTest: true, depthWrite: false, toneMapped: false }
  return kind === 'point' ? new THREE.PointsMaterial({ ...common, size: 8, sizeAttenuation: false }) : new THREE.LineBasicMaterial(common)
}

const geometryOf = (points: Vec3[]) => new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(p[0], p[1], p[2])))

/** A circle of `segments` points around `c` in the plane of axes `a` and `b` (0 x, 1 y, 2 z). */
function circle(c: Vec3, r: number, a: 0 | 1 | 2, b: 0 | 1 | 2, segments = 32): Vec3[] {
  const out: Vec3[] = []
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2
    const p: Vec3 = [c[0], c[1], c[2]]
    p[a] += Math.cos(t) * r
    p[b] += Math.sin(t) * r
    out.push(p)
  }
  return out
}

/** A text label as a sprite (its canvas texture when the page can draw one); `userData.text` holds the words. */
function label(text: string, colour: string): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({ color: new THREE.Color(colour), transparent: true, depthTest: false, depthWrite: false, toneMapped: false, sizeAttenuation: false })
  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null
  const g = canvas?.getContext?.('2d') ?? null
  if (canvas && g) {
    const px = 32
    g.font = `${px}px sans-serif`
    canvas.width = Math.max(1, Math.ceil(g.measureText(text).width) + 8)
    canvas.height = px + 8
    g.font = `${px}px sans-serif`
    g.fillStyle = '#FFFFFF'
    g.textBaseline = 'middle'
    g.fillText(text, 4, canvas.height / 2)
    mat.map = new THREE.CanvasTexture(canvas)
  }
  const s = new THREE.Sprite(mat)
  const h = 0.04
  s.scale.set(h * ((canvas?.width ?? text.length * 20) / (canvas?.height ?? 40)), h, 1)
  s.userData.text = text
  return s
}

/**
 * The shapes as three.js objects in a group, in three.js space (`coords`: the scene's coordinates the shapes are
 * written in). Each object's `userData.gizmo` is its kind and `userData.colour` its own colour; a shape that is not
 * well formed is left out.
 */
export function gizmoObject(shapes: readonly GizmoShape[], coords: Coordinates, selected = false): THREE.Group {
  const group = new THREE.Group()
  group.name = 'component-gizmo'
  const P = (v: Vec3): Vec3 => toThreePos(v, coords)
  /** A length in the scene's units, in three.js units. */
  const L = (n: number): number => Math.hypot(...P([n, 0, 0]))
  for (const s of Array.isArray(shapes) ? shapes : []) {
    if (!s || typeof s !== 'object') continue
    const own = isColour(s.color) ? s.color : GIZMO_COLOUR
    const colour = selected ? GIZMO_SELECTED : own
    let o: THREE.Object3D | null = null
    if (s.kind === 'point' && isVec3(s.at)) {
      o = new THREE.Points(geometryOf([P(s.at)]), material('point', colour))
    } else if (s.kind === 'line' && Array.isArray(s.points) && s.points.length >= 2 && s.points.every(isVec3)) {
      o = new THREE.Line(geometryOf(s.points.map(P)), material('line', colour))
    } else if (s.kind === 'box' && isVec3(s.size)) {
      const size = P(s.size).map(Math.abs) as Vec3
      const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size[0], size[1], size[2])), material('line', colour))
      const c = P(isVec3(s.center) ? s.center : [0, 0, 0])
      box.position.set(c[0], c[1], c[2])
      o = box
    } else if (s.kind === 'sphere' && typeof s.radius === 'number' && s.radius > 0) {
      const c = P(isVec3(s.center) ? s.center : [0, 0, 0])
      const r = L(s.radius)
      const g = new THREE.Group()
      for (const [a, b] of [[0, 1], [1, 2], [0, 2]] as const) g.add(new THREE.LineLoop(geometryOf(circle(c, r, a, b)), material('line', colour)))
      o = g
    } else if (s.kind === 'arrow' && isVec3(s.to)) {
      const from = new THREE.Vector3(...P(isVec3(s.from) ? s.from : [0, 0, 0]))
      const to = new THREE.Vector3(...P(s.to))
      const d = to.clone().sub(from)
      const len = d.length()
      if (len > 0) o = new THREE.ArrowHelper(d.normalize(), from, len, new THREE.Color(colour).getHex(), Math.min(len * 0.25, len), Math.min(len * 0.12, len))
    } else if (s.kind === 'text' && isVec3(s.at) && typeof s.text === 'string' && s.text) {
      const t = label(s.text, colour)
      const p = P(s.at)
      t.position.set(p[0], p[1], p[2])
      o = t
    }
    if (!o) continue
    o.userData.gizmo = s.kind
    o.userData.colour = own
    o.renderOrder = 10
    group.add(o)
  }
  return group
}

/** Every material colour of a gizmo group: the highlight when selected, else each shape's own. */
export function paintGizmo(group: THREE.Object3D, selected: boolean): void {
  for (const shape of group.children) {
    const colour = new THREE.Color(selected ? GIZMO_SELECTED : String(shape.userData.colour ?? GIZMO_COLOUR))
    shape.traverse(o => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
      for (const one of Array.isArray(m) ? m : m ? [m] : []) {
        const c = (one as THREE.MeshBasicMaterial).color
        if (c) c.copy(colour)
      }
    })
  }
}

function disposeGroup(g: THREE.Object3D): void {
  g.traverse(o => {
    const any = o as THREE.Mesh
    any.geometry?.dispose?.()
    const m = any.material as THREE.Material | THREE.Material[] | undefined
    for (const one of Array.isArray(m) ? m : m ? [m] : []) { (one as THREE.SpriteMaterial).map?.dispose(); one.dispose() }
  })
}

/** What the gizmos read of the runtime. */
export interface GizmoScene {
  readonly index: { order: readonly string[]; get(path: string): { object: { components?: Record<string, unknown> } } | undefined }
  readonly doc: { coordinates: Coordinates }
  objectOf(path: string): THREE.Object3D | undefined
  valuesAt(t: number, path: string): Record<string, Record<string, unknown>>
}

/**
 * The gizmos of a scene: one group per (object, component type with a gizmo), under `root`. `update(t)` builds again
 * the groups whose values changed at `t` and puts every group where its object is (its world matrix); `select(path)`
 * paints the selected object's in the highlight colour.
 */
export class ComponentGizmos {
  readonly root = new THREE.Group()
  private entries = new Map<string, { path: string; type: string; key: string; group: THREE.Group }>()
  private selected: string | null = null

  constructor(private views: ReadonlyMap<string, SceneComponentView> = new Map()) { this.root.name = 'component-gizmos' }

  get count(): number { return this.entries.size }

  setViews(views: ReadonlyMap<string, SceneComponentView>): void { this.views = views; this.clear() }

  /** The objects and component types that have a gizmo in `rt`. */
  private carriers(rt: GizmoScene): Array<{ path: string; type: string }> {
    const out: Array<{ path: string; type: string }> = []
    if (!this.views.size) return out
    for (const path of rt.index.order) {
      for (const type of Object.keys(rt.index.get(path)?.object.components ?? {})) if (this.views.get(type)?.gizmo) out.push({ path, type })
    }
    return out
  }

  update(rt: GizmoScene, t: number): void {
    const seen = new Set<string>()
    for (const { path, type } of this.carriers(rt)) {
      const id = `${path}\u0000${type}`
      seen.add(id)
      let values: Record<string, unknown>
      try { values = rt.valuesAt(t, path)[type] ?? {} } catch { values = {} }
      const key = JSON.stringify(values)
      let e = this.entries.get(id)
      if (!e || e.key !== key) {
        let shapes: GizmoShape[] = []
        try { shapes = this.views.get(type)!.gizmo!(Object.freeze({ ...values })) ?? [] } catch { shapes = [] }
        const group = gizmoObject(shapes, rt.doc.coordinates, this.selected === path)
        group.matrixAutoUpdate = false
        if (e) { this.root.remove(e.group); disposeGroup(e.group) }
        e = { path, type, key, group }
        this.entries.set(id, e)
        this.root.add(group)
      }
      const node = rt.objectOf(path)
      if (node) {
        node.updateWorldMatrix(true, false)
        e.group.matrix.copy(node.matrixWorld)
        e.group.visible = (() => { for (let at: THREE.Object3D | null = node; at; at = at.parent) if (!at.visible) return false; return true })()
      } else e.group.visible = false
      e.group.matrixWorldNeedsUpdate = true
    }
    for (const [id, e] of this.entries) if (!seen.has(id)) { this.root.remove(e.group); disposeGroup(e.group); this.entries.delete(id) }
  }

  select(path: string | null): void {
    this.selected = path
    for (const e of this.entries.values()) paintGizmo(e.group, e.path === path)
  }

  clear(): void {
    for (const e of this.entries.values()) { this.root.remove(e.group); disposeGroup(e.group) }
    this.entries.clear()
  }
}
