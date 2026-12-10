import { describe, expect, it } from 'vitest'
import { SceneFormatError } from '../errors.js'
import { indexObjects } from '../paths.js'
import { parseSceneV3 } from '../parse.js'
import type { ComponentDecl } from '../components.js'
import { clone, messageOf, parseOk, sampleV3 } from './helpers.js'

// Each rule: one example that passes and one that fails with a sentence that names the file, the place and the field.
const bad = (mutate: (s: any) => void): string => {
  const s = clone(sampleV3())
  mutate(s)
  return messageOf(() => parseOk(s))
}
const objectOf = (s: any, ...names: string[]): any => {
  let list = s.objects
  let o: any
  for (const n of names) { o = list.find((x: any) => x.name === n); list = o.children ?? [] }
  return o
}

describe('parseSceneV3: the document', () => {
  it('reads the design sample', () => {
    const { doc, notices } = parseOk(sampleV3())
    expect(doc.version).toBe(3)
    expect(doc.objects).toHaveLength(3)
    expect(doc.timeline?.shots[0]?.camera).toBe('镜头/follow')
    expect(notices).toEqual([])
  })

  it('fills coordinates and fps, keeps what was written otherwise', () => {
    const s = clone(sampleV3())
    delete s.coordinates
    delete s.timeline.fps
    const { doc } = parseOk(s)
    expect(doc.coordinates).toBe('gltf')
    expect(doc.timeline?.fps).toBe(30)
  })

  it('refuses a file that is not a scene or not version 3, and unknown top-level fields', () => {
    expect(bad(s => { s.bowerbird = 'lookdev' })).toContain('test.scene.json 的 bowerbird')
    expect(bad(s => { s.version = 2 })).toContain('version 3')
    expect(bad(s => { s.items = [] })).toContain('test.scene.json 的 (顶层).items：没有这个字段')
    expect(bad(s => { delete s.objects })).toContain('objects：缺少必填字段')
    expect(bad(s => { s.coordinates = 'cad' })).toContain('coordinates')
  })
})

describe('parseSceneV3: objects', () => {
  it('names: required, no "/", no repeats on one level', () => {
    expect(parseOk({ bowerbird: 'scene', version: 3, objects: [{ name: 'a' }, { name: 'b', children: [{ name: 'a' }] }] }).doc.objects).toHaveLength(2)
    expect(bad(s => { s.objects.push({}) })).toContain('name 必填')
    expect(bad(s => { s.objects.push({ name: 'a/b' }) })).toContain('不能含 "/"')
    expect(bad(s => { s.objects.push({ name: 'boy' }) })).toContain('同一层里已有叫 boy 的物体')
  })

  it('transform fields: vec3 position and rotation, scale a number or three, visible boolean, tags strings', () => {
    const ok = clone(sampleV3())
    objectOf(ok, 'boy').scale = [1, 2, 3]
    objectOf(ok, 'boy').visible = false
    objectOf(ok, 'boy').tags = ['角色']
    expect(parseOk(ok).doc.objects[1]?.scale).toEqual([1, 2, 3])
    expect(bad(s => { objectOf(s, 'boy').position = [1, 2] })).toContain('boy.position：应是三个数')
    expect(bad(s => { objectOf(s, 'boy').rotation = 'x' })).toContain('boy.rotation')
    expect(bad(s => { objectOf(s, 'boy').scale = 0 })).toContain('boy.scale：不能是 0')
    expect(bad(s => { objectOf(s, 'boy').scale = [1, 1] })).toContain('boy.scale')
    expect(bad(s => { objectOf(s, 'boy').visible = 'no' })).toContain('boy.visible')
    expect(bad(s => { objectOf(s, 'boy').tags = [1] })).toContain('boy.tags[0]')
    expect(bad(s => { objectOf(s, 'boy').colour = 1 })).toContain('boy.colour：没有这个字段')
  })

  it('children are read with their full path in errors', () => {
    expect(bad(s => { objectOf(s, '镜头', 'wide').position = [1] })).toContain('镜头/wide.position')
  })
})

describe('parseSceneV3: components', () => {
  it('unknown component: an error without ":"; a notice with ":" (kept as written)', () => {
    expect(bad(s => { objectOf(s, 'boy').components.rigid = {} })).toContain('boy 上的 rigid：组件 rigid 不认识')
    const s = clone(sampleV3())
    objectOf(s, 'boy').components['community.audio:emitter'] = { volume: 0.5 }
    const { doc, notices } = parseOk(s)
    expect(notices).toEqual(['组件 community.audio:emitter 来自没启用的插件 community.audio'])
    expect(doc.objects[1]?.components?.['community.audio:emitter']).toEqual({ volume: 0.5 })
  })

  it('a plugin component declared in opts is checked against its fields', () => {
    const decl: ComponentDecl = {
      type: 'community.audio:emitter', plugin: 'community.audio', displayName: '音效点', icon: 'volume',
      fields: { type: 'object', additionalProperties: false, properties: { volume: { type: 'number', minimum: 0, maximum: 1 } } },
      animatable: { volume: 'number' }, requires: ['model']
    }
    const s = clone(sampleV3())
    objectOf(s, 'boy').components['community.audio:emitter'] = { volume: 0.5 }
    s.timeline.tracks.push({ object: 'boy', component: 'community.audio:emitter', property: 'volume', keys: [{ t: 0, value: 0.2 }] })
    expect(parseOk(s, { components: [decl] }).notices).toEqual([])
    objectOf(s, 'boy').components['community.audio:emitter'] = { volume: 3 }
    expect(messageOf(() => parseOk(s, { components: [decl] }))).toContain('boy 上的 community.audio:emitter.volume：不能大于 1')
    const s2 = clone(sampleV3())
    objectOf(s2, '镜头', 'wide').components['community.audio:emitter'] = {}
    expect(messageOf(() => parseOk(s2, { components: [decl] }))).toContain('没有 model 组件')
  })

  it('model: file required and a string', () => {
    expect(bad(s => { objectOf(s, 'boy').components.model = {} })).toContain('boy 上的 model.file：缺少必填字段')
    expect(bad(s => { objectOf(s, 'boy').components.model = { file: 3 } })).toContain('model.file：应是字符串')
    expect(bad(s => { objectOf(s, 'boy').components.model = { file: 'a.glb', size: 1 } })).toContain('model.size：没有这个字段')
  })

  it('animator needs a model on the same object', () => {
    expect(bad(s => { delete objectOf(s, 'boy').components.model })).toContain('物体 boy 上没有 model 组件')
    expect(bad(s => { objectOf(s, 'boy').components.animator = { speed: 0 } })).toContain('animator.speed：要大于 0')
  })

  it('camera: persp needs no height, ortho needs height and no fov, fov in range, far after near, target not at the camera', () => {
    const s = clone(sampleV3())
    objectOf(s, '镜头', 'wide').components.camera = { projection: 'persp', fov: 40, near: 0.1, far: 100 }
    expect(parseOk(s).doc.objects).toHaveLength(3)
    expect(bad(s => { objectOf(s, '镜头', 'wide').components.camera = { projection: 'ortho', fov: 30, height: 3 } })).toContain('camera.fov：正交镜头用 height')
    expect(bad(s => { objectOf(s, '镜头', 'wide').components.camera = { projection: 'ortho' } })).toContain('camera.height：缺少必填字段')
    expect(bad(s => { objectOf(s, '镜头', 'wide').components.camera = { projection: 'persp', height: 3 } })).toContain('camera.height：透视镜头用 fov')
    expect(bad(s => { objectOf(s, '镜头', 'wide').components.camera = { fov: 200 } })).toContain('camera.fov：不能大于 179')
    expect(bad(s => { objectOf(s, '镜头', 'wide').components.camera = { near: 5, far: 1 } })).toContain('camera.far：要大于 near')
    expect(bad(s => { objectOf(s, '镜头', 'wide').components.camera.target = [-2.75, 6, 7.49] })).toContain('camera.target：和镜头的位置重合')
  })

  it('light: type in the LookDev kinds, no id and no position in the component', () => {
    const s = clone(sampleV3())
    objectOf(s, '画面', 'sun').components.light = { type: 'sun', color: '#ffffff', strength: 2, direction: [0, -1, 0] }
    expect(parseOk(s).doc.objects).toHaveLength(3)
    expect(bad(s => { objectOf(s, '画面', 'sun').components.light = { type: 'laser' } })).toContain('画面/sun 上的 light.type：只能是')
    expect(bad(s => { objectOf(s, '画面', 'sun').components.light = { id: 'sun' } })).toContain('light.id：灯的 id 就是物体名')
    expect(bad(s => { objectOf(s, '画面', 'sun').components.light = { position: [0, 1, 0] } })).toContain('light.position：灯的位置就是物体的位置')
  })

  it('light names are unique in the whole scene', () => {
    expect(bad(s => { objectOf(s, '镜头').children.push({ name: 'sun', components: { light: { type: 'point' } } }) })).toContain('灯的名字 sun 在场景里已被 画面/sun 用了')
  })

  it('volume: lookdev and set; set paths and values are checked', () => {
    expect(bad(s => { objectOf(s, '画面').components.volume.set = { 'a..b': 1 } })).toContain('volume.set["a..b"]：第 3 个字符处缺名字')
    expect(bad(s => { objectOf(s, '画面').components.volume.set = { 'resolution.height': 'x' } })).toContain('volume.set["resolution.height"]')
    expect(bad(s => { objectOf(s, '画面').components.volume.mode = 1 })).toContain('volume.mode：没有这个字段')
    const ok = clone(sampleV3())
    objectOf(ok, '画面').components.volume.set = { 'post.steps[1].params.x': [1, 2, 3], 'background.color': '#a0b0c0', 'bloom': true }
    expect(parseOk(ok).doc.objects).toHaveLength(3)
  })

  it('at most one global volume; a camera may carry its own', () => {
    expect(bad(s => { objectOf(s, 'boy').components.volume = {} })).toContain('全局画面整个场景只能有一个')
    expect(parseOk(sampleV3()).doc.objects[2]?.children?.[1]?.components?.volume).toBeDefined()
  })

  it('a component value must be an object', () => {
    expect(bad(s => { objectOf(s, 'boy').components.animator = 3 })).toContain('boy 上的 animator：应是对象')
    expect(bad(s => { objectOf(s, 'boy').components = [] })).toContain('boy.components：应是对象')
  })
})

describe('parseSceneV3: paths', () => {
  it('a name alone works when unique; two objects with the name list their paths', () => {
    const s = clone(sampleV3())
    s.objects.push({ name: '环境', children: [{ name: 'tree' }] }, { name: '码头', children: [{ name: 'tree' }] })
    const idx = indexObjects(parseOk(s).doc)
    expect(idx.resolve('follow').path).toBe('镜头/follow')
    expect(idx.resolve('镜头/follow').depth).toBe(1)
    expect(idx.children('镜头')).toEqual(['镜头/wide', '镜头/follow'])
    expect(idx.order.slice(0, 3)).toEqual(['画面', '画面/sun', 'boy'])
    expect(messageOf(() => idx.resolve('tree'))).toBe('名字 tree 对应 2 个物体：环境/tree、码头/tree，写路径')
    expect(idx.resolve('环境/tree').parent).toBe('环境')
    expect(messageOf(() => idx.resolve('nobody'))).toContain('没有物体 nobody')
    expect(() => idx.resolve('tree')).toThrow(SceneFormatError)
  })

  it('a track naming an ambiguous object reports it in the file', () => {
    const s = clone(sampleV3())
    s.objects.push({ name: '环境', children: [{ name: 'tree' }] }, { name: '码头', children: [{ name: 'tree' }] })
    s.timeline.tracks.push({ object: 'tree', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }] })
    expect(messageOf(() => parseOk(s))).toContain('test.scene.json 的 timeline.tracks[4].object：名字 tree 对应 2 个物体')
  })
})

describe('parseSceneV3: timeline', () => {
  it('duration, fps, structure', () => {
    expect(bad(s => { delete s.timeline.duration })).toContain('timeline.duration：缺少必填字段')
    expect(bad(s => { s.timeline.fps = 0 })).toContain('timeline.fps')
    expect(bad(s => { s.timeline.extra = 1 })).toContain('timeline.extra')
  })

  it('a track names an existing object and a component the object has', () => {
    expect(bad(s => { s.timeline.tracks[0].object = 'nobody' })).toContain('tracks[0].object：没有物体 nobody')
    expect(bad(s => { s.timeline.tracks[2].component = 'light' })).toContain('轨道 镜头/follow · light：物体 镜头/follow 上没有 light 组件')
  })

  it('a clips track needs model and animator on its object', () => {
    const noModel = clone(sampleV3())
    objectOf(noModel, '镜头', 'wide').components.camera = { height: 3 }
    noModel.timeline.tracks.push({ object: '镜头/wide', component: 'animator', clips: [{ clip: 'x', from: 0, to: 1 }] })
    expect(messageOf(() => parseOk(noModel))).toContain('轨道 镜头/wide · animator：物体 镜头/wide 上没有 model 组件')
    const noAnimator = clone(sampleV3())
    delete objectOf(noAnimator, 'boy').components.animator
    expect(messageOf(() => parseOk(noAnimator))).toContain('轨道 boy · animator：物体 boy 上没有 animator 组件')
  })

  it('the transform properties; a property that cannot be keyed is refused', () => {
    expect(bad(s => { s.timeline.tracks[0].property = 'tint' })).toContain('变换里不能给 tint 打关键帧')
    expect(bad(s => { s.timeline.tracks[2].property = 'near' })).toContain('camera 的 near 不能打关键帧（能打的：target、fov、height）')
    const model = clone(sampleV3())
    model.timeline.tracks.push({ object: 'boy', component: 'model', property: 'file', keys: [{ t: 0, value: 'x' }] })
    expect(messageOf(() => parseOk(model))).toContain('model 没有能打关键帧的属性')
  })

  it('a camera property must suit the projection', () => {
    expect(bad(s => { s.timeline.tracks.push({ object: '镜头/follow', component: 'camera', property: 'fov', keys: [{ t: 0, value: 30 }] }) })).toContain('正交镜头没有 fov')
    const ok = clone(sampleV3())
    ok.timeline.tracks.push({ object: '镜头/follow', component: 'camera', property: 'height', keys: [{ t: 0, value: 2 }, { t: 5, value: 3 }] })
    expect(parseOk(ok).doc.timeline?.tracks).toHaveLength(5)
  })

  it('keys: not empty, increasing, inside the duration, typed values, known fields', () => {
    expect(bad(s => { s.timeline.tracks[0].keys = [] })).toContain('keys：应是非空数组')
    expect(bad(s => { s.timeline.tracks[0].keys[1].t = 0 })).toContain('keys[1].t：要大于前一个关键帧的时间 0')
    expect(bad(s => { s.timeline.tracks[0].keys[1].t = 99 })).toContain('keys[1].t：不能大于 18.5')
    expect(bad(s => { s.timeline.tracks[0].keys[0].value = [1, 2] })).toContain('keys[0].value：应是 三个数')
    expect(bad(s => { s.timeline.tracks[0].keys[0].tween = 1 })).toContain('keys[0].tween')
    expect(bad(s => { s.timeline.tracks[0].interp = 'cubic' })).toContain('interp')
  })

  it('visible keys are step only; scale keys take a number or three, never 0', () => {
    const ok = clone(sampleV3())
    ok.timeline.tracks.push({ object: 'boy', property: 'visible', keys: [{ t: 0, value: true }, { t: 3, value: false }] })
    ok.timeline.tracks.push({ object: 'boy', property: 'scale', keys: [{ t: 0, value: 1 }, { t: 3, value: [1, 2, 1] }] })
    expect(parseOk(ok).doc.timeline?.tracks).toHaveLength(6)
    expect(bad(s => { s.timeline.tracks.push({ object: 'boy', property: 'visible', interp: 'linear', keys: [{ t: 0, value: true }] }) })).toContain('visible 只能是 step')
    expect(bad(s => { s.timeline.tracks.push({ object: 'boy', property: 'scale', keys: [{ t: 0, value: 0 }] }) })).toContain('缩放不能是 0')
  })

  it('light and volume tracks: the light kind of field; volume takes a path and one shape per track', () => {
    expect(bad(s => { s.timeline.tracks[3].property = 'hue' })).toContain('light 的 hue 不能打关键帧')
    expect(bad(s => { s.timeline.tracks[3].keys[0].value = '#ffffff' })).toContain('keys[0].value')
    const ok = clone(sampleV3())
    ok.timeline.tracks.push({ object: '画面', component: 'volume', property: 'resolution.height', interp: 'step', keys: [{ t: 0, value: 368 }, { t: 4.5, value: 276 }] })
    ok.timeline.tracks.push({ object: '画面', component: 'volume', property: 'background.color', keys: [{ t: 0, value: '#000000' }] })
    expect(parseOk(ok).doc.timeline?.tracks).toHaveLength(6)
    expect(bad(s => { s.timeline.tracks.push({ object: '画面', component: 'volume', property: 'a[x]', keys: [{ t: 0, value: 1 }] }) })).toContain('"[x]" 不是 [0] 这样的下标')
    expect(bad(s => { s.timeline.tracks.push({ object: '画面', component: 'volume', property: 'a.b', keys: [{ t: 0, value: 1 }, { t: 1, value: [1] }] }) })).toContain('同一条轨道的值要同一种形状，应是 number')
    // a track that only steps blends nothing: its values may differ in shape (each is checked against the look at its moment)
    const steps = clone(sampleV3())
    steps.timeline.tracks.push({ object: '画面', component: 'volume', property: 'a.b', interp: 'step', keys: [{ t: 0, value: 1 }, { t: 1, value: [1, 2] }, { t: 2, value: null }] })
    expect(parseOk(steps).doc.timeline?.tracks.at(-1)).toMatchObject({ property: 'a.b', keys: [{ value: 1 }, { value: [1, 2] }, { value: null }] })
    // one segment that blends: one shape again
    expect(bad(s => { s.timeline.tracks.push({ object: '画面', component: 'volume', property: 'a.b', interp: 'step', keys: [{ t: 0, value: 1, interp: 'linear' }, { t: 1, value: [1] }] }) }))
      .toContain('keys[1].value：同一条轨道的值要同一种形状，应是 number（只有每一段都是 step 的轨道可以不同）')
  })

  it('one track per object, component and property', () => {
    expect(bad(s => { s.timeline.tracks.push(clone(s.timeline.tracks[0])) })).toContain('同一个物体的同一个组件的同一个属性只能有一条轨道')
    expect(bad(s => { s.timeline.tracks.push(clone(s.timeline.tracks[1])) })).toContain('只能有一条轨道')
    // the same property of different objects, and a name and its path for the same object, are told apart / together
    expect(bad(s => { s.timeline.tracks.push({ object: 'follow', component: 'camera', property: 'target', keys: [{ t: 0, value: [0, 0, 1] }] }) })).toContain('只能有一条轨道')
  })

  it('clips: ordered, no overlap, inside the duration, no clip on the animator as well', () => {
    expect(bad(s => { s.timeline.tracks[1].clips.push({ clip: 'run', from: 5, to: 6 }) })).toContain('重叠')
    expect(bad(s => { s.timeline.tracks[1].clips[0].to = 99 })).toContain('clips[0].to：不能大于 18.5')
    expect(bad(s => { s.timeline.tracks[1].clips[0].to = 0 })).toContain('clips[0].to：要大于 from')
    expect(bad(s => { s.timeline.tracks[1].clips[0].speed = 0 })).toContain('clips[0].speed')
    expect(bad(s => { s.timeline.tracks[1].clips[0].mood = 1 })).toContain('clips[0].mood')
    expect(bad(s => { objectOf(s, 'boy').components.animator.clip = 'idle' })).toContain('又有动作轨道')
    expect(bad(s => { s.timeline.tracks[1].keys = [] })).toContain('动作轨道只有 object、component、clips')
  })

  it('shots: a camera object with a camera component, unique names, no overlap, no set', () => {
    expect(bad(s => { s.timeline.shots[0].camera = 'boy' })).toContain('shots[0].camera：物体 boy 上没有 camera 组件')
    expect(bad(s => { s.timeline.shots[0].camera = 'nope' })).toContain('shots[0].camera：没有物体 nope')
    expect(bad(s => { s.timeline.shots.push({ name: '跟拍', camera: '镜头/wide', from: 13, to: 14 }) })).toContain('分镜名 跟拍 已被 shots[0] 用了')
    expect(bad(s => { s.timeline.shots.push({ name: 'b', camera: '镜头/wide', from: 5, to: 14 }) })).toContain('重叠')
    expect(bad(s => { s.timeline.shots[0].set = { a: 1 } })).toContain('shots[0].set：分镜不再带 set')
    expect(bad(s => { s.timeline.shots[0].to = 4 })).toContain('shots[0].to：要大于 from')
  })

  it('shot cameras accept a bare unique name', () => {
    const s = clone(sampleV3())
    s.timeline.shots[0].camera = 'follow'
    expect(parseOk(s).doc.timeline?.shots[0]?.camera).toBe('follow')
  })
})

describe('parseSceneV3: a null key (the timeline sets nothing from there on)', () => {
  const withTrack = (track: any) => { const s = clone(sampleV3()); s.timeline.tracks.push(track); return s }
  const blur = (keys: any[], interp?: string) => ({ object: '画面', component: 'volume', property: 'background.blur', ...(interp ? { interp } : {}), keys })

  it('is read on a step track of a volume or a light property, and kept as written', () => {
    const { doc } = parseOk(withTrack(blur([{ t: 0, value: null }, { t: 2, value: 0.9 }, { t: 4, value: null }], 'step')))
    expect((doc.timeline!.tracks.at(-1) as any).keys).toEqual([{ t: 0, value: null }, { t: 2, value: 0.9 }, { t: 4, value: null }])
    expect(() => parseOk(withTrack({ object: '画面/sun', component: 'light', property: 'strength', interp: 'step', keys: [{ t: 1, value: 3 }, { t: 2, value: null }] }))).not.toThrow()
    // step written per key is the same
    expect(() => parseOk(withTrack(blur([{ t: 1, value: 0.2, interp: 'linear' }, { t: 2, value: 0.4, interp: 'step' }, { t: 3, value: null, interp: 'step' }])))).not.toThrow()
  })

  it('on a linear or smooth track: an error naming the file, the object, the component and the property', () => {
    const m = messageOf(() => parseOk(withTrack(blur([{ t: 0, value: 0.1 }, { t: 2, value: null }]))))
    expect(m).toContain('test.scene.json 的 轨道 画面 · volume.keys[1].value')
    expect(m).toContain('background.blur')
    expect(m).toContain('step')
    expect(messageOf(() => parseOk(withTrack(blur([{ t: 0, value: null }, { t: 2, value: 0.5 }], 'smooth'))))).toContain('轨道 画面 · volume.keys[0].value')
  })

  it('a key whose own interp is not step, or a blend leading into a null: an error', () => {
    expect(messageOf(() => parseOk(withTrack(blur([{ t: 0, value: 0.1 }, { t: 2, value: null, interp: 'linear' }], 'step'))))).toContain('轨道 画面 · volume.keys[1].value')
    const m = messageOf(() => parseOk(withTrack(blur([{ t: 0, value: 0.1, interp: 'linear' }, { t: 2, value: null }], 'step'))))
    expect(m).toContain('轨道 画面 · volume.keys[0].interp')
    expect(m).toContain('下一个关键帧是 null')
  })

  it('transform, camera, animator and other components refuse null', () => {
    expect(messageOf(() => parseOk(withTrack({ object: 'boy', property: 'visible', keys: [{ t: 0, value: null }] })))).toContain('变换 的 visible 不能写 null')
    expect(messageOf(() => parseOk(withTrack({ object: '镜头/wide', component: 'camera', property: 'height', interp: 'step', keys: [{ t: 0, value: null }] })))).toContain('camera 的 height 不能写 null')
    const s = withTrack({ object: 'boy', component: 'acme:wind', property: 'speed', interp: 'step', keys: [{ t: 0, value: null }] })
    s.objects[1].components['acme:wind'] = { speed: 1 }
    expect(messageOf(() => parseOk(s))).toContain('acme:wind 的 speed 不能写 null')
  })
})

describe('parseSceneV3: defaults (as version 2)', () => {
  it('camera names a camera object; time inside the range; range needs a timeline; size integers', () => {
    const ok = clone(sampleV3())
    ok.defaults = { camera: 'wide', time: 3, range: [2, 8], size: [640, 360] }
    expect(parseOk(ok).doc.defaults).toEqual({ camera: 'wide', time: 3, range: [2, 8], size: [640, 360] })
    expect(bad(s => { s.defaults.camera = 'boy' })).toContain('defaults.camera：物体 boy 上没有 camera 组件')
    expect(bad(s => { s.defaults = { range: [2, 8], time: 9 } })).toContain('defaults.time：不能大于 8')
    expect(bad(s => { delete s.timeline; s.defaults = { range: [0, 1] } })).toContain('defaults.range：没有 timeline')
    expect(bad(s => { s.defaults = { size: [1.5, 2] } })).toContain('defaults.size[0]：应是整数')
    expect(bad(s => { s.defaults = { range: [5, 5] } })).toContain('defaults.range[1]')
    expect(bad(s => { s.defaults = { bg: 1 } })).toContain('defaults.bg')
  })
})

describe('parseSceneV3 api', () => {
  it('does not touch the input', () => {
    const s = sampleV3()
    const before = JSON.stringify(s)
    parseSceneV3(s, 'a.scene.json')
    expect(JSON.stringify(s)).toBe(before)
  })
})
