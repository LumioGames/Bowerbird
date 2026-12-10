/**
 * Version 1 / 2 → version 3 (scene-plugin.md「旧版本与升级」). The input is JSON the version 1/2 parser has already
 * accepted (plugins/model/src/shared/scene/format.ts, read only); this does not validate it again.
 * One pass makes the object tree, the origins (which v3 object came from which v2 entry, for writing back to the old
 * version) and the Chinese lines that `describeUpgrade` shows.
 */
import { BUILTIN_COMPONENTS } from './components.js'
import { isColor, parseSetPath, pathKey } from './setpath.js'
import { isClipTrack } from './types.js'
import type {
  ClipSegmentV3, DefaultsV3, KeyTrackV3, KeyV3, SceneComponents, SceneDocV3, SceneObject, SetValue, TrackV3, Vec3
} from './types.js'

export type LegacySceneJson = Record<string, unknown>

export type Origin =
  | { kind: 'item'; name: string; /** Position in `items` (names can repeat in version 2). */ index?: number }
  | { kind: 'camera'; name: string }
  | { kind: 'volume' }
  | { kind: 'light'; id: string; /** Position in the file's `lookdev.lights`; absent: made for a track or a shot's `set` on it. */ index?: number }
  | { kind: 'group' }

/**
 * Where a track of the converted file came from, one per entry of `doc.timeline.tracks`: a version 2 track (its index in
 * the file's `timeline.tracks`), or the `set` of the shots that set one LookDev path (each shot's index in
 * `timeline.shots` and the path as that shot spells it).
 */
export type TrackOrigin =
  | { kind: 'track'; index: number }
  | { kind: 'shots'; shots: Array<{ index: number; path: string }> }

/**
 * The field of the version 2 file a converted track's value comes from (errors name it as the file says it): its
 * track, or the `set` of the shot playing (`shot`: its index in `timeline.shots`; else the first shot that sets it).
 */
export function trackOriginField(o: TrackOrigin, shot: number | null = null): string {
  if (o.kind === 'track') return `timeline.tracks[${o.index}]`
  const s = o.shots.find(x => x.index === shot) ?? o.shots[0]!
  return `timeline.shots[${s.index}].set[${JSON.stringify(s.path)}]`
}

export interface ConvertResult {
  doc: SceneDocV3
  /** Keyed by object path in `doc`. */
  origins: Map<string, Origin>
  /** One per track of `doc.timeline.tracks`, in order (empty without a timeline). */
  tracks: TrackOrigin[]
}
export interface ConvertDetail extends ConvertResult {
  /** Chinese lines, one per thing that moved. */
  notes: string[]
  /**
   * What the conversion could not carry over with its meaning (Chinese, one per thing). Empty for every file the
   * version 1 / 2 checker accepts; `applyEdit` refuses to write version 3 while it is not.
   */
  lost: string[]
}

/** The properties a light component keys (`lights.<id>.<field>` of a version 2 file goes onto the light object for these). */
const LIGHT_KEYED = BUILTIN_COMPONENTS.find(d => d.type === 'light')!.animatable as Record<string, unknown>

/**
 * Where a LookDev path the timeline writes goes in version 3: `lights.<id>.<field>` for a field a light component
 * can key → the light object `<id>` under the global volume; any other path → the global volume itself.
 */
function lookTarget(path: string): { light: string; field: string } | null {
  const m = /^lights\.([A-Za-z0-9_-]+)\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(path)
  return m && Object.prototype.hasOwnProperty.call(LIGHT_KEYED, m[2]!) ? { light: m[1]!, field: m[2]! } : null
}

/** One spelling of a LookDev path (version 2 tells two lookdev tracks apart the same way). */
function canonPath(path: string): string {
  const segs = parseSetPath(path)
  return typeof segs === 'string' ? path : pathKey(segs)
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

export function convertToV3(legacy: LegacySceneJson, version: 1 | 2): ConvertResult {
  const { doc, origins, tracks } = convertDetailed(legacy, version)
  return { doc, origins, tracks }
}

/** Whether `v` fits a light property of this kind (else the value stays a LookDev path on the volume, as version 2 composed it). */
function fitsKind(kind: unknown, v: unknown): boolean {
  if (v === null) return true
  if (kind === 'number') return typeof v === 'number' && Number.isFinite(v)
  if (kind === 'vec3') return Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x))
  if (kind === 'color') return isColor(v)
  if (kind === 'boolean') return typeof v === 'boolean'
  return typeof v === 'string'
}

export function convertDetailed(legacy: LegacySceneJson, version: 1 | 2): ConvertDetail {
  const notes: string[] = [`version ${version} → 3`]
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
  const lightChild = (id: string, index?: number): SceneObject => {
    const v = ensureVolume()
    v.children ??= []
    let child = v.children.find(c => c.name === id)
    if (!child) {
      child = { name: id, components: { light: {} } }
      v.children.push(child)
      origins.set(`${volumeName}/${id}`, { kind: 'light', id, ...(index !== undefined ? { index } : {}) })
    }
    return child
  }
  /**
   * A key track on a LookDev path: on the light object for a light field it keys — when the file's own
   * `lookdev.lights` patches that light and every value is of that field's kind — else on the global volume, as the
   * LookDev path version 2 composed. A light the file does not patch may be missing from the base drawn (a library's
   * preview look, for a scene without a look of its own): as a light object it would be refused at every moment; as a
   * path only while it is set (a shot's moments), as in version 2. A value of another kind is likewise a LookDev value
   * the composition refuses at its moment.
   */
  const ownLights = new Set((ld?.lights ?? []).map(l => String((l as Obj).id)))
  const lookTarget2 = (path: string, keys: readonly KeyV3[]): ReturnType<typeof lookTarget> => {
    const at = lookTarget(path)
    return at && ownLights.has(at.light) && keys.every(k => fitsKind(LIGHT_KEYED[at.field], k.value)) ? at : null
  }
  const lookTrack = (path: string, rest: Pick<KeyTrackV3, 'interp' | 'keys'>): KeyTrackV3 => {
    const at = lookTarget2(path, rest.keys)
    const head = at ? { object: `${volumeName}/${at.light}`, component: 'light', property: at.field } : { object: volumeName, component: 'volume', property: path }
    if (at) lightChild(at.light)
    else ensureVolume()
    return { ...head, ...(rest.interp !== undefined ? { interp: rest.interp } : {}), keys: rest.keys }
  }
  if (ld) {
    const v = ensureVolume()
    v.components!.volume = { lookdev: ld.base, ...(Object.keys(ld.set).length ? { set: structuredClone(ld.set) } : {}) }
    notes.push(`lookdev「${ld.base}」→ 物体「${volumeName}」，挂 volume 组件（lookdev 写底子${Object.keys(ld.set).length ? `，set 的 ${Object.keys(ld.set).length} 项照搬` : ''}）`)
    ld.lights.forEach((light, li) => {
      const { id, position, ...rest } = light as Obj & { id: string }
      const child = lightChild(id, li)
      if (position !== undefined) child.position = position as Vec3
      child.components!.light = structuredClone(rest) as SceneComponents['light']
      notes.push(`lookdev.lights「${id}」→ 物体「${volumeName}/${id}」的 light 组件（${position !== undefined ? '位置成为物体位置，' : ''}只写改了的字段）`)
    })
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
  const trackOrigins: TrackOrigin[] = []
  let carried = { tracks: 0, shotPaths: 0 }
  let shotPaths = 0
  if (timeline) {
    const tracks: TrackV3[] = []
    rawTracks.forEach((t, ti) => {
      const before = tracks.length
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
        tracks.push(lookTrack(path, { ...(t.interp !== undefined ? { interp: t.interp as KeyV3['interp'] } : {}), keys: structuredClone(t.keys) as KeyV3[] }))
        const at = lookTarget2(path, t.keys as KeyV3[])
        notes.push(at ? `轨道 lookdev「${path}」→ 物体「${volumeName}/${at.light}」的 light.${at.field}` : `轨道 lookdev「${path}」→ 物体「${volumeName}」的 volume 属性「${path}」`)
      }
      if (tracks.length > before) trackOrigins.push({ kind: 'track', index: ti })
    })
    const shots = rawShots.map(s => ({ name: s.name as string, camera: cameraPath(String(s.camera)), from: s.from as number, to: s.to as number }))

    // a shot's `set` → step keys (version 2: the values apply while the shot plays, whichever camera draws): the
    // value at the shot's start, `null` at its end (the timeline sets nothing; the look's own value applies again).
    // Shots back to back share the time: the later shot's value wins there. A lookdev track on the same path wins over
    // every shot `set` at every moment in version 2 (evaluateScene: track values go in after the shot's), so such a
    // shot `set` changed nothing and is not carried over.
    // One track per value: shots that spell one path two ways (`post.steps[1].ev`, `post.steps[01].ev`) share it, under
    // the first spelling; each shot keeps its own for the errors that name it.
    const lookTracks = new Set(rawTracks.filter(t => t.lookdev !== undefined).map(t => canonPath(String(t.lookdev))))
    const viaKeys = new Map<string, { path: string; list: Array<{ from: number; to: number; value: SetValue; shot: string; index: number; path: string }> }>()
    rawShots.forEach((s, si) => {
      for (const [p, value] of Object.entries(asObj(s.set) as Record<string, SetValue>)) {
        const c = canonPath(p)
        const group = viaKeys.get(c) ?? { path: p, list: [] }
        group.list.push({ from: s.from as number, to: s.to as number, value, shot: String(s.name), index: si, path: p })
        viaKeys.set(c, group)
      }
    })
    const shotTracks: TrackV3[] = []
    const shotOrigins: TrackOrigin[] = []
    for (const { path: p, list } of viaKeys.values()) {
      shotPaths++
      const names = list.map(l => l.shot).join('、')
      if (lookTracks.has(canonPath(p))) {
        shotPaths--
        notes.push(`分镜「${names}」的 set「${p}」被同一项的 lookdev 轨道盖住（version 2 里也不起作用），不带过去`)
        continue
      }
      list.sort((a, b) => a.from - b.from)
      const keys: KeyV3[] = []
      const put = (t: number, value: SetValue | null): void => {
        const last = keys[keys.length - 1]
        if (last && last.t === t) last.value = value
        else keys.push({ t, value })
      }
      if (list[0]!.from > 0) put(0, null)
      for (const e of list) { put(e.from, e.value); put(e.to, null) }
      shotTracks.push(lookTrack(p, { interp: 'step', keys }))
      shotOrigins.push({ kind: 'shots', shots: list.map(l => ({ index: l.index, path: l.path })) })
      const at = lookTarget2(p, keys)
      notes.push(`分镜「${names}」的 set「${p}」→ 物体「${at ? `${volumeName}/${at.light}` : volumeName}」上的 step 关键帧（分镜开始时设，结束时写 null：交回画面自己的值）`)
    }
    // before the lookdev tracks: where two spellings name one value, version 2 put the track's in after the shot's
    const firstLook = tracks.findIndex(t => !isClipTrack(t) && (t.object === volumeName || t.object.startsWith(`${volumeName}/`)))
    tracks.splice(firstLook < 0 ? tracks.length : firstLook, 0, ...shotTracks)
    trackOrigins.splice(firstLook < 0 ? trackOrigins.length : firstLook, 0, ...shotOrigins)
    carried = { tracks: rawTracks.length + shotTracks.length, shotPaths: shotTracks.length }
    if (viaKeys.size) notes.push('分镜的画面改动在分镜播放时生效，不管用哪个镜头出图，和 version 2 一样')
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
  /* a check on the above: everything of the old file has its place (nothing is listed for a file the checker accepts) */
  const flat: SceneObject[] = []
  const walk = (list: SceneObject[]): void => { for (const o of list) { flat.push(o); if (o.children) walk(o.children) } }
  walk(all)
  const lost: string[] = []
  const models = flat.filter(o => o.components?.model).length
  if (models !== rawItems.length) lost.push(`items 有 ${rawItems.length} 个，升级后带 model 的物体只有 ${models} 个`)
  const cams = flat.filter(o => o.components?.camera).length
  if (cams !== cameraKeys.length) lost.push(`cameras 有 ${cameraKeys.length} 个，升级后带 camera 的物体只有 ${cams} 个`)
  const lightIds = new Set((volume as SceneObject | null)?.children?.map(c => c.name) ?? [])
  for (const l of ld?.lights ?? []) if (!lightIds.has(String((l as Obj).id))) lost.push(`lookdev.lights「${String((l as Obj).id)}」`)
  if (timeline && (timelineOut?.tracks.length ?? 0) !== carried.tracks) lost.push(`timeline.tracks 有 ${rawTracks.length} 条，升级后对不上`)
  if (carried.shotPaths !== shotPaths) lost.push(`分镜的 set 有 ${shotPaths} 项要带过去，只带过去 ${carried.shotPaths} 项`)
  if (trackOrigins.length !== (timelineOut?.tracks.length ?? 0)) lost.push('轨道的来处对不上')
  return { doc, origins, tracks: trackOrigins, notes, lost }
}
