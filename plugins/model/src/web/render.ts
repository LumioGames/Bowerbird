/**
 * `bb render` for models (ADR-077): one picture with the viewer's code, in a headless browser. Parameters:
 *   lookdev     built-in name, library path or plugin preset; default the library's default
 *   view        front | three-quarter | side | back | top (default three-quarter)
 *   projection  ortho | persp (default: ortho for front / side / back / top, persp for three-quarter)
 *   clip, time  animation clip (its name in the file, its display name, or its index) and time in seconds
 *               (default: none for a model, the middle of the first clip for an animation)
 *   channel     a channel key (default full render)
 *   background  lookdev (default) | transparent
 * The camera frames the pose that is drawn (ADR-085). Pixel ratio 1; waits for the model, its textures and every file of the LookDev. A bad parameter or a LookDev that
 * does not load throws a sentence saying what is wrong.
 */
import * as THREE from 'three'
import type { AssetDetail } from '@bowerbird/schema'
import type { FileSource, RenderOptions } from '@bowerbird/plugin-sdk/web'
import { getHub, canvasToBlob } from './three/hub'
import { prepare, frame } from './thumbnail'
import { framed } from './three/bounds'
import { clipNotes } from './anim/clips'
import { HOME } from './three/orbit'
import { VIEW_DIR, viewExtent } from './lib/turnaround'
import { CHANNEL_ORDER } from './lib/channels'
import { LookdevScene } from './lookdev/runtime'
import { lookdevStore } from './lookdev/store'
import { rememberShell } from './lookdev/shell'
import { describeLookdevError } from './lookdev/errors'
import { settingToId } from '../shared/lookdev/builtin'
import { loadSettings } from './settings'
import { NoWebGLError } from './failure'
import { t } from './i18n'

const VIEWS = ['front', 'three-quarter', 'side', 'back', 'top'] as const
type View = (typeof VIEWS)[number]

export class RenderParamError extends Error { constructor(m: string) { super(m); this.name = 'RenderParamError' } }

function oneOf<T extends string>(v: unknown, name: string, list: readonly T[], def: T): T {
  if (v === undefined || v === null || v === '') return def
  if (typeof v !== 'string' || !list.includes(v as T)) throw new RenderParamError(t('render.badParam', { name, allowed: list.join(', ') }))
  return v as T
}

export async function renderModel(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob> {
  const hub = getHub()
  if (!hub) throw new NoWebGLError()
  const shell = options.shell ?? null
  if (shell) { rememberShell(shell); lookdevStore.attach(shell) }
  const pr = options.params
  const known = ['lookdev', 'view', 'projection', 'clip', 'time', 'channel', 'background']
  for (const k of Object.keys(pr)) if (!known.includes(k)) throw new RenderParamError(t('render.unknownParam', { name: k, allowed: known.join(', ') }))
  const view = oneOf(pr.view, 'view', VIEWS, 'three-quarter')
  const projection = oneOf(pr.projection, 'projection', ['ortho', 'persp'] as const, view === 'three-quarter' ? 'persp' : 'ortho')
  const background = oneOf(pr.background, 'background', ['lookdev', 'transparent'] as const, 'lookdev')
  const channel = typeof pr.channel === 'string' && pr.channel ? pr.channel : 'full'
  if (!CHANNEL_ORDER.includes(channel.split(/[.:@]/)[0] as never)) throw new RenderParamError(t('render.badParam', { name: 'channel', allowed: CHANNEL_ORDER.join(', ') }))
  const time = pr.time === undefined ? 0 : Number(pr.time)
  if (!Number.isFinite(time) || time < 0) throw new RenderParamError(t('render.badParam', { name: 'time', allowed: '≥ 0' }))
  const W = Math.max(1, Math.round(options.width)), H = Math.max(1, Math.round(options.height))

  const p = await prepare(source, asset, options.signal, shell)
  let look: LookdevScene | null = null
  try {
    /* animation */
    const clips = p.stage.clips
    if (pr.clip !== undefined && pr.clip !== '') {
      const want = String(pr.clip)
      const notes = clipNotes(asset.fields)
      const byName = clips.findIndex(c => c.name === want)
      const byTitle = byName >= 0 ? byName : clips.findIndex(c => !!c.name && notes[c.name]?.title === want)
      const idx = byTitle >= 0 ? byTitle : /^\d+$/.test(want) ? Number(want) : -1
      if (idx < 0 || idx >= clips.length) throw new RenderParamError(t('render.noClip', { clip: want, clips: clips.map(c => c.name || '—').join(', ') || t('none') }))
      p.stage.pose(idx, time)
      p.shot = framed(p.stage.bounds())
      p.stage.focus = p.shot
    } else if (pr.time !== undefined && clips.length && p.stage.entries[0]) {
      // a time without a clip: the first clip at that time
      p.stage.pose(0, time)
      p.shot = framed(p.stage.bounds())
      p.stage.focus = p.shot
    }
    p.stage.setDisplay({ ground: background !== 'transparent' && projection === 'persp' })
    /* LookDev */
    const s = shell ? await loadSettings(shell).catch(() => null) : null
    const id = typeof pr.lookdev === 'string' && pr.lookdev ? settingToId(pr.lookdev) : s?.lookdev ?? 'builtin:studio'
    try {
      const r = await lookdevStore.get(shell ?? ({ library: { id: '' }, api: { search: () => Promise.reject(new Error(id)), assets: { fileUrl: () => '' } }, lookdevContributions: () => [] } as never), id)
      look = await LookdevScene.create(hub, p.stage, r, { name: asset.name, path: asset.path, tags: asset.tags ?? [] }, shell?.lookdevContributions?.() ?? [], options.signal)
    } catch (e) { throw new RenderParamError(describeLookdevError(e, t)) }
    /* camera: on what is drawn — the rest pose, or the frame just posed */
    const info = p.shot
    let cam: THREE.Camera
    if (view === 'three-quarter' && projection === 'persp') cam = frame(info, HOME.th, HOME.ph, W / H).camera
    else {
      const key = view === 'three-quarter' ? 'front' : view
      const { dir: d0, up } = VIEW_DIR[key]
      const dir = view === 'three-quarter' ? new THREE.Vector3(Math.sin(HOME.ph) * Math.sin(HOME.th), Math.cos(HOME.ph), Math.sin(HOME.ph) * Math.cos(HOME.th)) : new THREE.Vector3(...d0)
      const c = info.center, dist = info.radius * 4
      if (projection === 'ortho') {
        const min: [number, number, number] = [info.bounds.min.x, info.bounds.min.y, info.bounds.min.z]
        const max: [number, number, number] = [info.bounds.max.x, info.bounds.max.y, info.bounds.max.z]
        const e = view === 'three-quarter' ? { nx: -info.radius, xx: info.radius, ny: -info.radius, xy: info.radius } : viewExtent(min, max, key)
        let hw = Math.max(e.xx - e.nx, 1e-3) / 2 / 0.88, hh = Math.max(e.xy - e.ny, 1e-3) / 2 / 0.88
        if (hw / hh > W / H) hh = hw / (W / H); else hw = hh * (W / H)
        const o = new THREE.OrthographicCamera(-hw, hw, hh, -hh, 0.001, info.radius * 20)
        o.position.copy(c).addScaledVector(dir, dist)
        o.up.set(...up); o.lookAt(c)
        o.updateProjectionMatrix()
        cam = o
      } else {
        const pc = new THREE.PerspectiveCamera(30, W / H, info.radius * 0.01, info.radius * 40)
        const d = info.radius / Math.sin((30 * Math.PI) / 360) * 1.15
        pc.position.copy(c).addScaledVector(dir, d)
        pc.up.set(...up); pc.lookAt(c)
        pc.updateProjectionMatrix()
        cam = pc
      }
      cam.updateMatrixWorld(true)
    }
    /* draw */
    hub.draw(null, W, H, r => {
      r.toneMapping = THREE.ACESFilmicToneMapping
      r.toneMappingExposure = 1
      p.stage.render(r, cam, [{ channel, look, transparent: background === 'transparent' }], { kind: 'none' }, W, H)
    })
    const e = look.checkPost(hub.renderer)
    if (e) throw new RenderParamError(describeLookdevError(e, t))
    return await canvasToBlob(hub.snapshot(W, H), 'image/png')
  } finally {
    look?.dispose()
    p.stage.dispose()
  }
}
