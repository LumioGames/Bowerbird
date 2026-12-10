/**
 * Component declarations (scene-plugin.md「组件扩展点」): the five built-in components follow the same declaration as
 * other plugins' `bowerbird.scene:components`, so checking, the inspector and the timeline have one path.
 */

export type ValueKind = 'number' | 'vec3' | 'color' | 'boolean' | 'string'

/** The JSON Schema subset field checking understands. (`exclusiveMinimum` is a small addition for "greater than 0".) */
export interface FieldSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean'
  enum?: ReadonlyArray<string | number | boolean>
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  items?: FieldSchema
  minItems?: number
  maxItems?: number
  properties?: Record<string, FieldSchema>
  required?: string[]
  additionalProperties?: boolean | FieldSchema
  pattern?: string
  /** Only one level: each alternative is a plain schema (no nested `oneOf` is followed). */
  oneOf?: FieldSchema[]
}

export interface ComponentDecl {
  /** `model` for built-ins; `plugin:type` for another plugin's component. */
  type: string
  plugin: string
  displayName: string
  icon: string
  fields: FieldSchema
  /** Fields a keyframe track can bind, with their value kind; a volume binds any LookDev path. */
  animatable: Record<string, ValueKind> | 'lookdev-path'
  /** Components that must also be on the same object. */
  requires?: string[]
  /**
   * Its `fields` schema is a file this side cannot read (the browser): field values and keyed values are not checked
   * here, any property can be keyed — the server, which reads the file, checks them.
   */
  loose?: true
}

export const SCENE_PLUGIN_ID = 'bowerbird.scene'
export const LIGHT_TYPES = ['environment', 'hemisphere', 'sun', 'point', 'spot'] as const

/** What a transform track can bind. `scale` takes a number or three numbers. */
export const TRANSFORM_PROPS: Record<'position' | 'rotation' | 'scale' | 'visible', ValueKind[]> = {
  position: ['vec3'],
  rotation: ['vec3'],
  scale: ['number', 'vec3'],
  visible: ['boolean']
}

const NUM: FieldSchema = { type: 'number' }
const VEC3: FieldSchema = { type: 'array', items: NUM, minItems: 3, maxItems: 3 }
const COLOR: FieldSchema = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }
const STR: FieldSchema = { type: 'string', pattern: '\\S' }

/** A value a LookDev `set` path takes. */
export const SET_VALUE_SCHEMA: FieldSchema = {
  oneOf: [NUM, { type: 'boolean' }, COLOR, { type: 'array', items: NUM, minItems: 1 }]
}

export const BUILTIN_COMPONENTS: ComponentDecl[] = [
  {
    type: 'model', plugin: SCENE_PLUGIN_ID, displayName: '模型', icon: 'box',
    fields: { type: 'object', required: ['file'], additionalProperties: false, properties: { file: STR } },
    animatable: {}
  },
  {
    type: 'animator', plugin: SCENE_PLUGIN_ID, displayName: '动作', icon: 'play',
    fields: {
      type: 'object', additionalProperties: false,
      properties: {
        clip: STR, clipFile: STR,
        speed: { type: 'number', exclusiveMinimum: 0 },
        sample: { type: 'number', exclusiveMinimum: 0 },
        inPlace: { type: 'boolean' }
      }
    },
    animatable: {},
    requires: ['model']
  },
  {
    type: 'camera', plugin: SCENE_PLUGIN_ID, displayName: '镜头', icon: 'camera',
    fields: {
      type: 'object', additionalProperties: false,
      properties: {
        projection: { enum: ['persp', 'ortho'] },
        fov: { type: 'number', minimum: 1, maximum: 179 },
        height: { type: 'number', exclusiveMinimum: 0 },
        near: { type: 'number', exclusiveMinimum: 0 },
        far: { type: 'number', exclusiveMinimum: 0 },
        target: VEC3
      }
    },
    animatable: { target: 'vec3', fov: 'number', height: 'number' }
  },
  {
    // Only `type` is checked here; the rest is composed and checked by LookDev rules (R1, U1). No `id`, no `position`: see `lightFieldProblems`.
    type: 'light', plugin: SCENE_PLUGIN_ID, displayName: '灯', icon: 'sun',
    fields: { type: 'object', additionalProperties: true, properties: { type: { enum: LIGHT_TYPES } } },
    animatable: {
      color: 'color', strength: 'number', direction: 'vec3', power: 'number', radius: 'number', angle: 'number', blend: 'number',
      rotation: 'number', sky: 'color', ground: 'color'
    }
  },
  {
    type: 'volume', plugin: SCENE_PLUGIN_ID, displayName: '画面', icon: 'image',
    fields: {
      type: 'object', additionalProperties: false,
      properties: { lookdev: STR, set: { type: 'object', additionalProperties: SET_VALUE_SCHEMA } }
    },
    animatable: 'lookdev-path'
  }
]

/** Fields a light component must not carry: its name is the id and its position is the object's. */
export function lightFieldProblems(value: Record<string, unknown>): string[] {
  return ['id', 'position'].filter(k => value[k] !== undefined)
}

/* ───────────── field checking ───────────── */

const TYPE_NAME: Record<NonNullable<FieldSchema['type']>, string> = {
  object: '对象', array: '数组', string: '字符串', number: '数', integer: '整数', boolean: '布尔值'
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const keyAt = (at: string, k: string): string => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? `${at}.${k}` : `${at}[${JSON.stringify(k)}]`)

function typeOk(type: NonNullable<FieldSchema['type']>, v: unknown): boolean {
  switch (type) {
    case 'object': return isObj(v)
    case 'array': return Array.isArray(v)
    case 'string': return typeof v === 'string'
    case 'number': return typeof v === 'number' && Number.isFinite(v)
    case 'integer': return typeof v === 'number' && Number.isInteger(v)
    case 'boolean': return typeof v === 'boolean'
  }
}

/** Check `value` against `schema`; every problem is a Chinese sentence starting with the location `at` (a field is appended as `at.field`, an entry as `at[0]`). */
export function validateFields(schema: FieldSchema, value: unknown, at: string): string[] {
  const out: string[] = []
  check(schema, value, at, out, true)
  return out
}

function check(schema: FieldSchema, v: unknown, at: string, out: string[], followOneOf: boolean): void {
  if (schema.oneOf && followOneOf) {
    if (!schema.oneOf.some(s => { const sub: string[] = []; check(s, v, at, sub, false); return sub.length === 0 })) {
      out.push(`${at}：写法不对，不符合任何一种允许的写法`)
    }
    return
  }
  if (schema.type && !typeOk(schema.type, v)) {
    out.push(`${at}：应是${TYPE_NAME[schema.type]}`)
    return
  }
  if (schema.enum && !schema.enum.includes(v as string | number | boolean)) {
    out.push(`${at}：只能是 ${schema.enum.map(x => JSON.stringify(x)).join('、')} 之一`)
    return
  }
  if (typeof v === 'number') {
    if (schema.minimum !== undefined && v < schema.minimum) out.push(`${at}：不能小于 ${schema.minimum}`)
    if (schema.maximum !== undefined && v > schema.maximum) out.push(`${at}：不能大于 ${schema.maximum}`)
    if (schema.exclusiveMinimum !== undefined && v <= schema.exclusiveMinimum) out.push(`${at}：要大于 ${schema.exclusiveMinimum}`)
  }
  if (typeof v === 'string' && schema.pattern !== undefined && !new RegExp(schema.pattern).test(v)) {
    out.push(`${at}：格式不对（要符合 ${schema.pattern}）`)
  }
  if (Array.isArray(v)) {
    if (schema.minItems !== undefined && v.length < schema.minItems) out.push(`${at}：至少要有 ${schema.minItems} 项，现在 ${v.length} 项`)
    if (schema.maxItems !== undefined && v.length > schema.maxItems) out.push(`${at}：最多 ${schema.maxItems} 项，现在 ${v.length} 项`)
    if (schema.items) v.forEach((x, i) => check(schema.items!, x, `${at}[${i}]`, out, true))
  }
  if (isObj(v)) {
    for (const k of schema.required ?? []) if (v[k] === undefined) out.push(`${keyAt(at, k)}：缺少必填字段`)
    const props = schema.properties ?? {}
    for (const [k, x] of Object.entries(v)) {
      const sub = props[k]
      if (sub) { check(sub, x, keyAt(at, k), out, true); continue }
      const ap = schema.additionalProperties
      if (ap === false) out.push(`${keyAt(at, k)}：没有这个字段（可用：${Object.keys(props).join('、') || '无'}）`)
      else if (isObj(ap)) check(ap, x, keyAt(at, k), out, true)
    }
  }
}
