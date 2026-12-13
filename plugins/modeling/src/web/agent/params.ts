/**
 * What `bb render` (MCP `bb_render`) may ask of a model source, from its `--param`s (modeling-plugin.md「给 Agent 的」):
 * `view`, `shading`, `part`, `step`, `pick`, `p.<name>`. `overlay` is for a later card (D2): asked for now, it is
 * refused. A value comes as the command line parsed it — a number when it reads as one (`step=3`), text otherwise
 * (`pick=512,512`) — or as JSON from MCP. A parameter it does not know, or a value that does not fit, is an error whose
 * sentence names the parameter and what it may be; nothing is guessed. `bb build` takes only `p.<name>`.
 */
import { t } from '../i18n'
import type { Shading, ViewKey } from '../scene'

export type AgentView = 'sheet' | ViewKey

/** What one render asks for. */
export interface AgentRequest {
  /** The sheet (four orthographic views and the perspective one), or one view. */
  view: AgentView
  shading: Shading
  /** Only this part (its full name; a group: every part under it), in a close-up. Never with the sheet. */
  part: string | null
  /** Run up to this step (`StepRecord.index`, from 0) and show the model then. */
  step: number | null
  /** A pixel of the one view: a cross is drawn there and the report says what is under it. Never with the sheet. */
  pick: { x: number; y: number } | null
  /** Parameter values for this run (`p.<name>`), instead of the source's defaults. */
  params: Record<string, number>
}

const VIEWS: readonly AgentView[] = ['sheet', 'front', 'side', 'back', 'top', 'persp']
const SHADINGS: readonly Shading[] = ['preview', 'solid', 'wire', 'id']
const PARAM_PREFIX = 'p.'

/** The text of a value as it came, for the error's sentence. */
const said = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v) ?? String(v))

function choice<T extends string>(name: string, value: unknown, choices: readonly T[]): T {
  if (typeof value === 'string' && (choices as readonly string[]).includes(value)) return value as T
  throw new Error(t('agent.param.choice', { name, choices: choices.join(t('agent.sep')), value: said(value) }))
}

/** A finite number, given as one or as text that reads as one. */
function numberOf(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function paramValue(key: string, value: unknown): [string, number] {
  const name = key.slice(PARAM_PREFIX.length)
  if (!name) throw new Error(t('agent.param.noName'))
  const n = numberOf(value)
  if (n === null) throw new Error(t('agent.param.value', { name: key, value: said(value) }))
  return [name, n]
}

function pickOf(value: unknown): { x: number; y: number } {
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const xy = parts.length === 2 ? parts.map(numberOf) : []
  if (xy.length !== 2 || xy.some(n => n === null || n < 0)) throw new Error(t('agent.param.pick', { value: said(value) }))
  return { x: xy[0]!, y: xy[1]! }
}

function stepOf(value: unknown): number {
  const n = numberOf(value)
  if (n === null || !Number.isInteger(n) || n < 0) throw new Error(t('agent.param.step', { value: said(value) }))
  return n
}

function partOf(value: unknown): string {
  const name = typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : ''
  if (!name) throw new Error(t('agent.param.part', { value: said(value) }))
  return name
}

/**
 * The render `params` asks for. Without `view` it is the sheet; `part` alone is a perspective close-up; `pick` needs
 * one view. Throws a sentence for anything else.
 */
export function parseAgentParams(params: Record<string, unknown>): AgentRequest {
  const out: AgentRequest = { view: 'sheet', shading: 'preview', part: null, step: null, pick: null, params: {} }
  let viewGiven = false
  for (const [key, value] of Object.entries(params)) {
    if (key.startsWith(PARAM_PREFIX)) {
      const [name, n] = paramValue(key, value)
      out.params[name] = n
      continue
    }
    switch (key) {
      case 'view': out.view = choice('view', value, VIEWS); viewGiven = true; break
      case 'shading': out.shading = choice('shading', value, SHADINGS); break
      case 'part': out.part = partOf(value); break
      case 'step': out.step = stepOf(value); break
      case 'pick': out.pick = pickOf(value); break
      case 'overlay': throw new Error(t('agent.param.overlay'))
      default: throw new Error(t('agent.param.unknown', { name: key }))
    }
  }
  if (out.pick && (!viewGiven || out.view === 'sheet')) throw new Error(t('agent.param.pickView'))
  if (out.part !== null) {
    if (out.view === 'sheet' && viewGiven) throw new Error(t('agent.param.partSheet'))
    if (!viewGiven) out.view = 'persp'
  }
  return out
}

/** The parameter values `bb build` runs the source with (`p.<name>`); anything else is refused. */
export function parseBuildParams(params: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(params)) {
    if (!key.startsWith(PARAM_PREFIX)) throw new Error(t('agent.param.build', { name: key }))
    const [name, n] = paramValue(key, value)
    out[name] = n
  }
  return out
}
