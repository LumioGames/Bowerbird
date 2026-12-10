/**
 * Version 1 / 2 → version 3 (scene-plugin.md「旧版本与升级」). The input is JSON the version 1/2 parser has already
 * accepted (plugins/model/src/shared/scene/format.ts, read only); this does not validate it again.
 * One pass makes the object tree, the origins (which v3 object came from which v2 entry, for writing back to the old
 * version) and the Chinese lines that `describeUpgrade` shows.
 */
import { isClipTrack } from './types.js'
import type {
  ClipSegmentV3, DefaultsV3, KeyV3, SceneComponents, SceneDocV3, SceneObject, SetValue, TrackV3, Vec3
} from './types.js'

export type LegacySceneJson = Record<string, unknown>

export type Origin =
  | { kind: 'item'; name: string; /** Position in `items` (names can repeat in version 2). */ index?: number }
  | { kind: 'camera'; name: string }
  | { kind: 'volume' }
  | { kind: 'light'; id: string }
  | { kind: 'group' }

export interface ConvertOptions {
  /**
   * The value a LookDev path has in the base file. Needed only to turn a shot's `set` into step keys on the global
   * volume (the value to go back to after the shot); `lookdev` is null when the scene has no look (the default preview
   * settings). A path it cannot answer is listed in `unresolved`.
   */
  baseValue?: (lookdev: string | null, path: string) => SetValue | undefined
}

export interface ConvertResult {
  doc: SceneDocV3
  /** Keyed by object path in `doc`. */
  origins: Map<string, Origin>
}
export interface ConvertDetail extends ConvertResult {
  /** Chinese lines, one per thing that moved. */
  notes: string[]
  /** Shot `set` paths that could not become step keys because the base value is unknown (the shot's change is then not carried over). */
  unresolved: string[]
}

type Obj = Record<string, unknown>
const asObj = (v: unknown): Obj => (v ?? {}) as Obj
const GROUP_NAME = '镜头'
const VOLUME_NAME = '画面'

function stem(file: string): string {
  const base = file.split('/').pop() ?? file
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}
const clean = (s: string): string => s.replace(/\//g, '-').trim() || '物体'

function free(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}${n}`)) return `${base}${n}`
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable((v as Obj)[k])}`).join(',')}}`
  return JSON.stringify(v)
}

export function convertToV3(legacy: LegacySceneJson, version: 1 | 2, opts: ConvertOptions = {}): ConvertResult {
  const { doc, origins } = convertDetailed(legacy, version, opts)
  return { doc, origins }
}

export function convertDetailed(legacy: LegacySceneJson, version: 1 | 2, opts: ConvertOptions = {}): ConvertDetail {
  const notes: string[] = [`version ${version} → 3`]
  const unresolved: string[] = []
  const origins = new Map<string, Origin>()
  const rawItems = (Array.isArray(legacy.items) ? legacy.items : []) as Obj[]
  const rawCameras = asObj(legacy.cameras)
  const cameraKeys = Object.keys(rawCameras)
  const timeline = version === 2 && legacy.timeline ? asObj(legacy.timeline) : null
  const rawTracks = (timeline && Array.isArray(timeline.tracks) ? timeline.tracks : []) as Obj[]
  const rawShots = (timeline && Array.isArray(timeline.shots) ? timeline.shots : []) as Obj[]
  const ld = version === 2 && legacy.lookdev !== undefined
    ? (typeof legacy.lookdev === 'string' ? { base: legacy.lookdev, set: {} as Record<string, SetValue>, lights: [] as Obj[] } : (() => {
        const l = asObj(legacy.lookdev)
        return { base: l.base as string, set: (l.set ?? {}) as Record<string, SetValue>, lights: (l.lights ?? []) as Obj[] }
      })())
    : null

  /* names: items first (they are the members and keep their names), then the two names this upgrade adds */
  const itemBase = rawItems.map((it, i) => clean(typeof it.name === 'string' ? it.name : (stem(String(it.file)) || `#${i + 1}`)))
  const taken = new Set(itemBase)
  const firstSeen = new Set<string>()
  const itemNames = itemBase.map(b => {
    if (!firstSeen.has(b)) { firstSeen.add(b); return b }
    const n = free(b, taken)
    taken.add(n)
    return n
  })
  const itemByRawName = new Map<string, string>()
  rawItems.forEach((it, i) => {
    const raw = typeof it.name === 'string' ? it.name : (stem(String(it.file)) || `#${i + 1}`)
    if (!itemByRawName.has(raw)) itemByRawName.set(raw, itemNames[i]!)
  })
  const renamedItems = rawItems.map((it, i) => ({ it, i })).filter(({ it, i }) => (typeof it.name === 'string' ? it.name : '') !== '' && it.name !== itemNames[i])
  const volumeName = free(VOLUME_NAME, taken)
  taken.add(volumeName)
  const groupName = free(GROUP_NAME, taken)
  taken.add(groupName)
  if (volumeName !== VOLUME_NAME && (ld || rawShots.length)) notes.push(`名字「${VOLUME_NAME}」已被成员用掉，升级后的画面物体叫「${volumeName}」`)
  if (groupName !== GROUP_NAME && cameraKeys.length) notes.push(`名字「${GROUP_NAME}」已被成员用掉，升级后的镜头分组叫「${groupName}」`)

  const camTaken = new Set<string>()
  const camNames = new Map<string, string>()
  for (const k of cameraKeys) { const n = free(clean(k), camTaken); camTaken.add(n); camNames.set(k, n) }
  const itemPath = (raw: string): string => itemByRawName.get(raw) ?? raw
  const cameraPath = (raw: string): string => `${groupName}/${camNames.get(raw) ?? raw}`

  /* the look → one global volume object, lights as children */
  let volume: SceneObject | null = null
  const ensureVolume = (): SceneObject => {
    if (!volume) {
      volume = { name: volumeName, components: { volume: {} } }
      origins.set(volumeName, { kind: 'volume' })
    }
    return volume
  }
  const lightChild = (id: string): SceneObject => {
    const v = ensureVolume()
    v.children ??= []
    let child = v.children.find(c => c.name === id)
    if (!child) {
      child = { name: id, components: { light: {} } }
      v.children.push(child)
      origins.set(`${volumeName}/${id}`, { kind: 'light', id })
    }
    return child
  }
  if (ld) {
    const v = ensureVolume()
    v.components!.volume = { lookdev: ld.base, ...(Object.keys(ld.set).length ? { set: structuredClone(ld.set) } : {}) }
    notes.push(`lookdev「${ld.base}」→ 物体「${volumeName}」，挂 volume 组件（lookdev 写底子${Object.keys(ld.set).length ? `，set 的 ${Object.keys(ld.set).length} 项照搬` : ''}）`)
    for (const light of ld.lights) {
      const { id, position, ...rest } = light as Obj & { id: string }
      const child = lightChild(id)
      if (position !== undefined) child.position = position as Vec3
      child.components!.light = structuredClone(rest) as SceneComponents['light']
      notes.push(`lookdev.lights「${id}」→ 物体「${volumeName}/${id}」的 light 组件（${position !== undefined ? '位置成为物体位置，' : ''}只写改了的字段）`)
    }
  }

  /* members */
  const animatorItems = new Set(rawTracks.filter(t => t.item !== undefined && t.actions !== undefined).map(t => itemPath(String(t.item))))
  const objects: SceneObject[] = []
  rawItems.forEach((it, i) => {
    const name = itemNames[i]!
    const o: SceneObject = { name }
    if (it.position !== undefined) o.position = it.position as Vec3
    if (it.rotation !== undefined) o.rotation = it.rotation as Vec3
    if (it.scale !== undefined) o.scale = it.scale as number | Vec3
    if (it.visible === false) o.visible = false
    if (Array.isArray(it.tags) && it.tags.length) o.tags = [...(it.tags as string[])]
    const components: SceneComponents = { model: { file: it.file as string } }
    if (it.clip !== undefined) components.animator = { clip: it.clip as string, ...(it.clipFile !== undefined ? { clipFile: it.clipFile as string } : {}) }
    else if (animatorItems.has(name)) components.animator = {}
    o.components = components
    objects.push(o)
    origins.set(name, { kind: 'item', name: typeof it.name === 'string' ? it.name : name, index: i })
    notes.push(`items「${typeof it.name === 'string' ? it.name : name}」→ 物体「${name}」：变换、visible、tags 在物体上，file 是 model 组件${components.animator ? '，另挂 animator 组件' : ''}`)
  })
  for (const { it, i } of renamedItems) notes.push(`成员名字「${String(it.name)}」不能直接当物体名（含 "/" 或同层重名），升级后叫「${itemNames[i]}」`)

  /* a camera's shots with one and the same `set` → a volume on the camera; the rest → step keys on the global volume */
  const shotsOf = (cam: string): Obj[] => rawShots.filter(s => s.camera === cam)
  const cameraSet = new Map<string, Record<string, SetValue>>()
  for (const cam of cameraKeys) {
    const shots = shotsOf(cam)
    if (!shots.length) continue
    const sets = shots.map(s => asObj(s.set))
    if (sets.every(s => Object.keys(s).length > 0) && new Set(sets.map(stable)).size === 1) cameraSet.set(cam, sets[0] as Record<string, SetValue>)
  }

  /* cameras */
  if (cameraKeys.length) {
    const children: SceneObject[] = cameraKeys.map(k => {
      const c = asObj(rawCameras[k])
      const { position, target, projection, fov, height, near, far } = c
      const inferred = height !== undefined && fov === undefined ? 'ortho' : 'persp'
      const camera: NonNullable<SceneComponents['camera']> = {
        projection: (projection ?? inferred) as 'persp' | 'ortho',
        ...(fov !== undefined ? { fov: fov as number } : {}),
        ...(height !== undefined ? { height: height as number } : {}),
        ...(near !== undefined ? { near: near as number } : {}),
        ...(far !== undefined ? { far: far as number } : {}),
        ...(target !== undefined ? { target: target as Vec3 } : {})
      }
      const comps: SceneComponents = { camera }
      const set = cameraSet.get(k)
      if (set) comps.volume = { set: structuredClone(set) }
      const name = camNames.get(k)!
      origins.set(`${groupName}/${name}`, { kind: 'camera', name: k })
      notes.push(`cameras「${k}」→ 物体「${groupName}/${name}」：position 成为物体位置，其余是 camera 组件`)
      return { name, ...(position !== undefined ? { position: position as Vec3 } : {}), components: comps }
    })
    origins.set(groupName, { kind: 'group' })
    notes.push(`新建分组物体「${groupName}」，所有镜头放在它下面`)
    objects.push({ name: groupName, children })
  }

  /* timeline */
  let timelineOut: SceneDocV3['timeline']
  if (timeline) {
    const tracks: TrackV3[] = []
    for (const t of rawTracks) {
      if (t.item !== undefined && t.actions !== undefined) {
        tracks.push({ object: itemPath(String(t.item)), component: 'animator', clips: structuredClone(t.actions) as ClipSegmentV3[] })
        notes.push(`动作轨道 item「${String(t.item)}」→ 物体 ${itemPath(String(t.item))} 的 animator 动作轨道`)
      } else if (t.item !== undefined) {
        tracks.push({ object: itemPath(String(t.item)), property: t.property as string, ...(t.interp !== undefined ? { interp: t.interp as KeyV3['interp'] } : {}), keys: structuredClone(t.keys) as KeyV3[] })
        notes.push(`轨道 item「${String(t.item)}」.${String(t.property)} → 物体 ${itemPath(String(t.item))} 的 ${String(t.property)}`)
      } else if (t.camera !== undefined) {
        const object = cameraPath(String(t.camera))
        const position = t.property === 'position'
        tracks.push({ object, ...(position ? {} : { component: 'camera' }), property: t.property as string, ...(t.interp !== undefined ? { interp: t.interp as KeyV3['interp'] } : {}), keys: structuredClone(t.keys) as KeyV3[] })
        notes.push(`轨道 camera「${String(t.camera)}」.${String(t.property)} → 物体 ${object} 的 ${position ? '' : 'camera.'}${String(t.property)}`)
      } else if (t.lookdev !== undefined) {
        const path = String(t.lookdev)
        const m = /^lights\.([A-Za-z0-9_-]+)\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(path)
        const interp = t.interp !== undefined ? { interp: t.interp as KeyV3['interp'] } : {}
        if (m) {
          lightChild(m[1]!)
          tracks.push({ object: `${volumeName}/${m[1]}`, component: 'light', property: m[2]!, ...interp, keys: structuredClone(t.keys) as KeyV3[] })
          notes.push(`轨道 lookdev「${path}」→ 物体「${volumeName}/${m[1]}」的 light.${m[2]}`)
        } else {
          ensureVolume()
          tracks.push({ object: volumeName, component: 'volume', property: path, ...interp, keys: structuredClone(t.keys) as KeyV3[] })
          notes.push(`轨道 lookdev「${path}」→ 物体「${volumeName}」的 volume 属性「${path}」`)
        }
      }
    }
    const shots = rawShots.map(s => ({ name: s.name as string, camera: cameraPath(String(s.camera)), from: s.from as number, to: s.to as number }))

    // shots whose `set` did not move onto the camera → step keys on the global volume
    const viaKeys = new Map<string, Array<{ from: number; to: number; value: SetValue; shot: string }>>()
    for (const s of rawShots) {
      const set = asObj(s.set) as Record<string, SetValue>
      if (!Object.keys(set).length) continue
      if (cameraSet.has(String(s.camera))) {
        notes.push(`分镜「${String(s.name)}」的 set → ${cameraPath(String(s.camera))} 上的 volume`)
        continue
      }
      for (const [p, value] of Object.entries(set)) {
        const list = viaKeys.get(p) ?? []
        list.push({ from: s.from as number, to: s.to as number, value, shot: String(s.name) })
        viaKeys.set(p, list)
      }
    }
    for (const [p, list] of viaKeys) {
      list.sort((a, b) => a.from - b.from)
      const base = ld?.set[p] ?? opts.baseValue?.(ld?.base ?? null, p)
      const clash = tracks.some(t => !isClipTrack(t) && t.object === volumeName && t.component === 'volume' && t.property === p)
      if (base === undefined || clash) {
        unresolved.push(p)
        notes.push(`分镜「${list.map(l => l.shot).join('、')}」的 set「${p}」${clash ? '和已有的画面轨道冲突' : '不知道底子里的值，变回去的那一帧写不出来'}，这一项没有带过去`)
        continue
      }
      const keys: KeyV3[] = []
      const put = (t: number, value: SetValue): void => {
        const last = keys[keys.length - 1]
        if (last && last.t === t) last.value = value
        else keys.push({ t, value })
      }
      if (list[0]!.from > 0) put(0, base)
      for (const e of list) { put(e.from, e.value); put(e.to, base) }
      ensureVolume()
      tracks.push({ object: volumeName, component: 'volume', property: p, interp: 'step', keys })
      notes.push(`分镜「${list.map(l => l.shot).join('、')}」的 set「${p}」→ 物体「${volumeName}」上的 step 关键帧（分镜开始时变、结束时变回）`)
    }
    if (cameraSet.size) notes.push('按分镜出的图逐帧相同；唯一的差别：查看器里转到自由镜头看那一段时，挂在镜头上的改动不再生效')
    timelineOut = { duration: timeline.duration as number, fps: (timeline.fps ?? 30) as number, tracks, shots }
  }

  /* defaults */
  let defaults: DefaultsV3 | undefined
  if (version === 2 && legacy.defaults !== undefined) {
    const d = asObj(legacy.defaults)
    defaults = {}
    if (typeof d.camera === 'string') { defaults.camera = cameraPath(d.camera); notes.push(`defaults.camera「${d.camera}」→「${defaults.camera}」`) }
    if (d.time !== undefined) defaults.time = d.time as number
    if (d.range !== undefined) defaults.range = d.range as [number, number]
    if (d.size !== undefined) defaults.size = d.size as [number, number]
  }

  const all = volume ? [volume as SceneObject, ...objects] : objects
  const doc: SceneDocV3 = {
    bowerbird: 'scene',
    version: 3,
    ...(typeof legacy.name === 'string' && legacy.name ? { name: legacy.name } : {}),
    coordinates: (legacy.coordinates ?? 'gltf') as SceneDocV3['coordinates'],
    ...(defaults ? { defaults } : {}),
    objects: all,
    ...(timelineOut ? { timeline: timelineOut } : {})
  }
  return { doc, origins, notes, unresolved }
}
