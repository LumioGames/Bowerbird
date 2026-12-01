// A rigged sample made from nothing but numbers (no third-party model, no three.js): a twelve-joint puppet with a
// skinned box mesh, animation clips sampled at 30 fps, and the same skeleton written as animation-only GLB and ASCII
// FBX files. Used by the model plugin's tests and the browser tests (fixtures/scripts/generate-rig.mjs).
//
// Several clips do not start in the rest pose and leave the rest bounding box (`lean` shifts the hips 0.4 m sideways
// and 0.15 m up, `jump` rises 0.6 m, `walk_off` walks 0.8 m away) — real character files do the same, and a viewer
// that frames the box it measured at load looks at the wrong place (ADR-085).

/* ───────────── skeleton ───────────── */

/** name, parent index, translation from the parent (metres, rest rotation is identity); `key` names the joint in CLIPS when the node name differs. */
export const JOINTS = [
  { name: 'root', parent: -1, t: [0, 0, 0] },
  { name: 'hips', parent: 0, t: [0, 0.5, 0] },
  { name: 'spine', parent: 1, t: [0, 0.06, 0] },
  { name: 'head', parent: 2, t: [0, 0.37, 0] },
  { name: 'arm_l', parent: 2, t: [-0.2, 0.31, 0] },
  { name: 'hand_l', parent: 4, t: [-0.28, 0, 0] },
  { name: 'arm_r', parent: 2, t: [0.2, 0.31, 0] },
  { name: 'hand_r', parent: 6, t: [0.28, 0, 0] },
  { name: 'leg_l', parent: 1, t: [-0.09, 0, 0] },
  { name: 'foot_l', parent: 8, t: [0, -0.46, 0] },
  { name: 'leg_r', parent: 1, t: [0.09, 0, 0] },
  { name: 'foot_r', parent: 10, t: [0, -0.46, 0] }
]
const J = Object.fromEntries(JOINTS.map((j, i) => [j.name, i]))

/** World rest position of every joint. */
export function restPositions(joints = JOINTS) {
  const out = []
  joints.forEach((j, i) => { const p = j.parent < 0 ? [0, 0, 0] : out[j.parent]; out[i] = [p[0] + j.t[0], p[1] + j.t[1], p[2] + j.t[2]] })
  return out
}

/** The mesh: one box per body part, in world rest coordinates, rigidly bound to one joint. [joint, cx, cy, cz, w, h, d] */
const PARTS = [
  ['hips', 0, 0.52, 0, 0.28, 0.1, 0.17],
  ['spine', 0, 0.75, 0, 0.3, 0.36, 0.18],
  ['head', 0, 1.03, 0, 0.2, 0.2, 0.2],
  ['arm_l', -0.34, 0.87, 0, 0.28, 0.08, 0.08],
  ['hand_l', -0.53, 0.87, 0, 0.1, 0.1, 0.1],
  ['arm_r', 0.34, 0.87, 0, 0.28, 0.08, 0.08],
  ['hand_r', 0.53, 0.87, 0, 0.1, 0.1, 0.1],
  ['leg_l', -0.09, 0.27, 0, 0.11, 0.46, 0.12],
  ['foot_l', -0.09, 0.02, 0.03, 0.11, 0.04, 0.2],
  ['leg_r', 0.09, 0.27, 0, 0.11, 0.46, 0.12],
  ['foot_r', 0.09, 0.02, 0.03, 0.11, 0.04, 0.2]
]

/** Rest bounding box of the mesh: min, max. */
export const REST_BOUNDS = (() => {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (const [, cx, cy, cz, w, h, d] of PARTS) {
    const c = [cx, cy, cz], s = [w, h, d]
    for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], c[a] - s[a] / 2); max[a] = Math.max(max[a], c[a] + s[a] / 2) }
  }
  return { min, max }
})()

/* ───────────── clips ───────────── */

const TAU = Math.PI * 2
/**
 * Every clip: duration (seconds) and the pose at time t — per joint an Euler XYZ rotation (radians) and / or a
 * translation from the parent (metres). Joints a clip never names keep their rest transform and get no track.
 */
export const CLIPS = {
  // does not start in the rest pose: shifted sideways and up, bent forward (like a rowing pose)
  lean: { duration: 2, pose: t => ({ hips: { t: [0.4, 0.65, 0] }, spine: { r: [1 + 0.1 * Math.sin(TAU * t / 2), 0, 0] } }) },
  wave: { duration: 2, pose: t => ({ arm_r: { r: [0, 0, 1.2 + 0.4 * Math.sin(TAU * t)] }, hand_r: { r: [0, 0, 0.5 * Math.sin(TAU * t)] } }) },
  // root motion: ends 0.8 m from where it started, so it does not loop
  walk_off: { duration: 1, pose: t => ({ hips: { t: [0.8 * t, 0.5, 0] }, leg_l: { r: [0.5 * Math.sin(TAU * t), 0, 0] }, leg_r: { r: [-0.5 * Math.sin(TAU * t), 0, 0] } }) },
  bow: { duration: 1.5, pose: t => ({ spine: { r: [1.2 * Math.sin(Math.PI * t / 1.5), 0, 0] } }) },
  jump: { duration: 1, pose: t => ({ hips: { t: [0, 0.5 + 0.6 * Math.sin(Math.PI * t), 0] }, arm_l: { r: [0, 0, -1.1 * Math.sin(Math.PI * t)] }, arm_r: { r: [0, 0, 1.1 * Math.sin(Math.PI * t)] } }) },
  nod: { duration: 1, pose: t => ({ head: { r: [0.4 * Math.sin(TAU * t), 0, 0] } }) }
}
export const FPS = 30

function quat([x, y, z]) {
  // Euler XYZ → quaternion (three.js order 'XYZ')
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2), s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2)
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3]
}
const r6 = v => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r }

/** Sampled tracks of a clip: times and, per animated joint, rotations (Euler) and translations. */
function sample(name) {
  const def = CLIPS[name]
  if (!def) throw new Error(`no clip ${name}`)
  const steps = Math.round(def.duration * FPS)
  const times = Array.from({ length: steps + 1 }, (_, i) => i / FPS)
  const tracks = new Map()
  for (const t of times) {
    for (const [joint, v] of Object.entries(def.pose(t))) {
      if (!tracks.has(joint)) tracks.set(joint, { r: v.r ? [] : null, t: v.t ? [] : null })
      const tr = tracks.get(joint)
      if (v.r) tr.r.push(v.r)
      if (v.t) tr.t.push(v.t)
    }
  }
  return { name, duration: def.duration, times, tracks }
}

/* ───────────── GLB ───────────── */

function glbWriter(generator) {
  const json = { asset: { version: '2.0', generator }, scene: 0, scenes: [{ name: 'Scene', nodes: [] }], nodes: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }] }
  const chunks = []
  let offset = 0
  function accessor(typed, type, extra = {}) {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength)
    const pad = (4 - (offset % 4)) % 4
    if (pad) { chunks.push(new Uint8Array(pad)); offset += pad }
    chunks.push(bytes.slice())
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength })
    offset += bytes.byteLength
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type]
    const componentType = typed instanceof Float32Array ? 5126 : typed instanceof Uint16Array ? 5123 : 5121
    json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType, count: typed.length / size, type, ...extra })
    return json.accessors.length - 1
  }
  function minmax(arr, size) {
    const min = new Array(size).fill(Infinity), max = new Array(size).fill(-Infinity)
    for (let i = 0; i < arr.length; i++) { const k = i % size; min[k] = Math.min(min[k], arr[i]); max[k] = Math.max(max[k], arr[i]) }
    return { min: min.map(r6), max: max.map(r6) }
  }
  function finish() {
    const bin = new Uint8Array(offset + ((4 - (offset % 4)) % 4))
    let o = 0
    for (const c of chunks) { bin.set(c, o); o += c.length }
    json.buffers[0].byteLength = bin.length
    let jb = Buffer.from(JSON.stringify(json), 'utf8')
    const jpad = (4 - (jb.length % 4)) % 4
    if (jpad) jb = Buffer.concat([jb, Buffer.alloc(jpad, 0x20)])
    const total = 12 + 8 + jb.length + 8 + bin.length
    const out = Buffer.alloc(total)
    out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8)
    out.writeUInt32LE(jb.length, 12); out.writeUInt32LE(0x4e4f534a, 16); jb.copy(out, 20)
    const b0 = 20 + jb.length
    out.writeUInt32LE(bin.length, b0); out.writeUInt32LE(0x004e4942, b0 + 4); Buffer.from(bin).copy(out, b0 + 8)
    return out
  }
  return { json, accessor, minmax, finish }
}

function addSkeleton(w, joints) {
  joints.forEach((j, i) => {
    const node = { name: j.name }
    if (j.t.some(v => v !== 0)) node.translation = j.t
    const kids = joints.map((c, k) => (c.parent === i ? k : -1)).filter(k => k >= 0)
    if (kids.length) node.children = kids
    w.json.nodes.push(node)
  })
  w.json.scenes[0].nodes.push(...joints.map((j, i) => (j.parent < 0 ? i : -1)).filter(i => i >= 0))
}

function addAnimations(w, names, joints) {
  const index = Object.fromEntries(joints.map((j, i) => [j.key ?? j.name, i]))
  w.json.animations = names.map(name => {
    const s = sample(name)
    const input = w.accessor(new Float32Array(s.times), 'SCALAR', { min: [0], max: [r6(s.times[s.times.length - 1])] })
    const samplers = [], channels = []
    for (const [joint, tr] of s.tracks) {
      if (index[joint] === undefined) continue
      if (tr.r) {
        samplers.push({ input, output: w.accessor(new Float32Array(tr.r.flatMap(quat)), 'VEC4'), interpolation: 'LINEAR' })
        channels.push({ sampler: samplers.length - 1, target: { node: index[joint], path: 'rotation' } })
      }
      if (tr.t) {
        samplers.push({ input, output: w.accessor(new Float32Array(tr.t.flat()), 'VEC3'), interpolation: 'LINEAR' })
        channels.push({ sampler: samplers.length - 1, target: { node: index[joint], path: 'translation' } })
      }
    }
    return { name, samplers, channels }
  })
}

/** Box geometry in world rest coordinates, every vertex bound to `joint`. */
function partGeometry() {
  const pos = [], nor = [], uv = [], joints = [], weights = [], idx = []
  for (const [joint, cx, cy, cz, w, h, d] of PARTS) {
    const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2, z0 = cz - d / 2, z1 = cz + d / 2
    const faces = [
      [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]],
      [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]],
      [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]],
      [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]],
      [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]],
      [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]]
    ]
    for (const f of faces) {
      const b = pos.length / 3
      for (let k = 0; k < 4; k++) { pos.push(...f[k]); nor.push(...f[4]); joints.push(J[joint], 0, 0, 0); weights.push(1, 0, 0, 0) }
      uv.push(0, 1, 1, 1, 1, 0, 0, 0)
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3)
    }
  }
  return { pos, nor, uv, joints, weights, idx }
}

/**
 * The puppet as a GLB: twelve joints, one skinned mesh (11 boxes, 132 triangles, 264 vertices), one material, and
 * the named clips in the order given.
 */
export function puppetGlb({ clips = ['lean', 'wave', 'walk_off'], name = 'puppet', color = [0.36, 0.55, 0.82, 1], generator = 'Bowerbird fixtures generator' } = {}) {
  const w = glbWriter(generator)
  addSkeleton(w, JOINTS)
  const g = partGeometry()
  const rest = restPositions()
  const ibm = new Float32Array(JOINTS.length * 16)
  rest.forEach((p, i) => ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1], i * 16))
  w.json.materials = [{ name: `M_${name}`, pbrMetallicRoughness: { baseColorFactor: color, metallicFactor: 0, roughnessFactor: 0.7 } }]
  w.json.meshes = [{
    name,
    primitives: [{
      attributes: {
        POSITION: w.accessor(new Float32Array(g.pos), 'VEC3', w.minmax(g.pos, 3)),
        NORMAL: w.accessor(new Float32Array(g.nor), 'VEC3'),
        TEXCOORD_0: w.accessor(new Float32Array(g.uv), 'VEC2'),
        JOINTS_0: w.accessor(new Uint8Array(g.joints), 'VEC4'),
        WEIGHTS_0: w.accessor(new Float32Array(g.weights), 'VEC4')
      },
      indices: w.accessor(new Uint16Array(g.idx), 'SCALAR'),
      material: 0
    }]
  }]
  w.json.skins = [{ name: 'Armature', joints: JOINTS.map((_, i) => i), inverseBindMatrices: w.accessor(ibm, 'MAT4') }]
  w.json.nodes.push({ name, mesh: 0, skin: 0 })
  w.json.scenes[0].nodes.push(w.json.nodes.length - 1)
  if (clips.length) addAnimations(w, clips, JOINTS)
  return w.finish()
}

/**
 * Animation only: the skeleton's nodes and the named clips — no mesh, no skin, no material. `joints` may be another
 * skeleton (other names) for files that match no model.
 */
export function animationGlb({ clips = ['bow'], joints = JOINTS, generator = 'Bowerbird fixtures generator' } = {}) {
  const w = glbWriter(generator)
  addSkeleton(w, joints)
  addAnimations(w, clips, joints)
  return w.finish()
}

/** A valid GLB with nothing in it — no node, no mesh, no clip: there is nothing a thumbnail could show (ADR-087). */
export function emptyGlb({ generator = 'Bowerbird fixtures generator' } = {}) {
  return glbWriter(generator).finish()
}

/** The same skeleton under other node names (a different rig): nothing of the puppet matches it. */
export const OTHER_JOINTS = JOINTS.map(j => ({ ...j, key: j.name, name: 'crane_' + j.name }))

/* ───────────── ASCII FBX (animation only) ───────────── */

const KTIME = 46186158000
const num = v => String(r6(v))

/**
 * Animation only as ASCII FBX 7.4: LimbNode models (centimetres), one stack per clip with Lcl Rotation /
 * Lcl Translation curves, a Definitions section — no Geometry. three's FBXLoader reads it as bones and clips.
 */
export function animationFbx({ clips = ['bow'], joints = JOINTS, creator = 'Bowerbird fixtures generator', definitions = true } = {}) {
  let nextId = 2000000
  const id = () => ++nextId
  const objects = [], conns = []
  const modelId = joints.map(() => id())
  const counts = { Model: joints.length, AnimationStack: 0, AnimationLayer: 0, AnimationCurveNode: 0, AnimationCurve: 0 }
  const arr = (name, values, ind) => `${'\t'.repeat(ind)}${name}: *${values.length} {\n${'\t'.repeat(ind + 1)}a: ${values.join(',')}\n${'\t'.repeat(ind)}}`
  joints.forEach((j, i) => {
    const props = j.t.some(v => v !== 0) ? [`\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",${j.t.map(v => num(v * 100)).join(',')}`] : []
    objects.push([`\tModel: ${modelId[i]}, "Model::${j.name}", "LimbNode" {`, '\t\tVersion: 232', '\t\tProperties70:  {', ...props, '\t\t}', '\t}'].join('\n'))
    conns.push(`\tC: "OO",${modelId[i]},${j.parent < 0 ? 0 : modelId[j.parent]}`)
  })
  const index = Object.fromEntries(joints.map((j, i) => [j.key ?? j.name, i]))
  let stop = 0
  for (const name of clips) {
    const s = sample(name)
    const times = s.times.map(t => Math.round(t * KTIME))
    stop = Math.max(stop, times[times.length - 1])
    const stack = id(), layer = id()
    counts.AnimationStack++; counts.AnimationLayer++
    objects.push([`\tAnimationStack: ${stack}, "AnimStack::${name}", "" {`, '\t\tProperties70:  {',
      `\t\t\tP: "LocalStop", "KTime", "Time", "",${times[times.length - 1]}`, `\t\t\tP: "ReferenceStop", "KTime", "Time", "",${times[times.length - 1]}`, '\t\t}', '\t}'].join('\n'))
    objects.push(`\tAnimationLayer: ${layer}, "AnimLayer::BaseLayer", "" {\n\t}`)
    conns.push(`\tC: "OO",${layer},${stack}`)
    for (const [joint, tr] of s.tracks) {
      const ji = index[joint]
      if (ji === undefined) continue
      for (const [attr, prop, rows] of [['R', 'Lcl Rotation', tr.r?.map(e => e.map(v => v * 180 / Math.PI))], ['T', 'Lcl Translation', tr.t?.map(p => p.map(v => v * 100))]]) {
        if (!rows) continue
        const cn = id()
        counts.AnimationCurveNode++
        objects.push([`\tAnimationCurveNode: ${cn}, "AnimCurveNode::${attr}", "" {`, '\t\tProperties70:  {',
          ...['X', 'Y', 'Z'].map((ax, k) => `\t\t\tP: "d|${ax}", "Number", "", "A",${num(rows[0][k])}`), '\t\t}', '\t}'].join('\n'))
        conns.push(`\tC: "OO",${cn},${layer}`, `\tC: "OP",${cn},${modelId[ji]}, "${prop}"`)
        ;['X', 'Y', 'Z'].forEach((ax, k) => {
          const cv = id()
          counts.AnimationCurve++
          objects.push([`\tAnimationCurve: ${cv}, "AnimCurve::", "" {`, `\t\tDefault: ${num(rows[0][k])}`, '\t\tKeyVer: 4009', arr('KeyTime', times, 2), arr('KeyValueFloat', rows.map(r => num(r[k])), 2),
            arr('KeyAttrFlags', [24840], 2), arr('KeyAttrDataFloat', [0, 0, 255790911, 0], 2), arr('KeyAttrRefCount', [times.length], 2), '\t}'].join('\n'))
          conns.push(`\tC: "OP",${cv},${cn}, "d|${ax}"`)
        })
      }
    }
  }
  const defs = definitions
    ? ['Definitions:  {', '\tVersion: 100', `\tCount: ${Object.values(counts).reduce((a, b) => a + b, 0)}`,
        ...Object.entries(counts).flatMap(([type, n]) => [`\tObjectType: "${type}" {`, `\t\tCount: ${n}`, '\t}']), '}', '']
    : []
  return Buffer.from([
    '; FBX 7.4.0 project file',
    '; Generated by the Bowerbird fixtures generator (fixtures/scripts). Original content, MIT licensed.',
    '',
    'FBXHeaderExtension:  {', '\tFBXHeaderVersion: 1003', '\tFBXVersion: 7400', `\tCreator: "${creator}"`, '}',
    'GlobalSettings:  {', '\tVersion: 1000', '\tProperties70:  {',
    '\t\tP: "UpAxis", "int", "Integer", "",1', '\t\tP: "UpAxisSign", "int", "Integer", "",1',
    '\t\tP: "FrontAxis", "int", "Integer", "",2', '\t\tP: "FrontAxisSign", "int", "Integer", "",1',
    '\t\tP: "CoordAxis", "int", "Integer", "",0', '\t\tP: "CoordAxisSign", "int", "Integer", "",1',
    '\t\tP: "UnitScaleFactor", "double", "Number", "",1',
    '\t\tP: "TimeMode", "enum", "", "",6',
    `\t\tP: "TimeSpanStop", "KTime", "Time", "",${stop}`,
    '\t}', '}', '',
    ...defs,
    'Objects:  {', ...objects, '}', '', 'Connections:  {', ...conns, '}', ''
  ].join('\n'), 'utf8')
}

/* ───────────── the sample folder ───────────── */

/**
 * The files of the rig sample, by library-relative path:
 *   rig/puppet.glb            model: skinned mesh, clips lean (not the rest pose at frame 0), wave, walk_off
 *   rig/puppet@bow.glb        animation only, one clip — pairs with puppet.glb by name and skeleton
 *   rig/puppet@moves.glb      animation only, two clips (jump, nod)
 *   rig/loose/crane@swing.glb animation only, another skeleton, no model next to it
 *   rig/loose/crane@turn.fbx  animation only, ASCII FBX
 *   rig/loose/nothing.glb     an empty scene: its thumbnail has nothing to show and fails
 */
export function rigFiles() {
  return new Map([
    ['rig/puppet.glb', puppetGlb()],
    ['rig/puppet@bow.glb', animationGlb({ clips: ['bow'] })],
    ['rig/puppet@moves.glb', animationGlb({ clips: ['jump', 'nod'] })],
    ['rig/loose/crane@swing.glb', animationGlb({ clips: ['wave'], joints: OTHER_JOINTS })],
    ['rig/loose/crane@turn.fbx', animationFbx({ clips: ['nod', 'bow'], joints: OTHER_JOINTS })],
    ['rig/loose/nothing.glb', emptyGlb()]
  ])
}
