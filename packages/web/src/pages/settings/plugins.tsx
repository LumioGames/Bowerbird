import * as React from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BowerbirdApiError, EXTENSION_POINT_KEYS, type ErrorCode, type DiagnosticReport, type DiagnosticStep, type LibraryInfo, type PluginInfo } from '@bowerbird/schema'
import { cn, Switch } from '@bowerbird/plugin-sdk/web'
import { api, apiFetch } from '../../lib/api'
import { t } from '../../lib/i18n'
import { storedMessage } from '../../lib/stored-message'
import { qk } from '../../lib/keys'
import { Icon } from '../../components/Icon'
import { confirm } from '../../overlays/dialogs'
import { toast } from '../../overlays/toast'
import { PluginSlot, usePluginRegistry } from '../../plugins/registry'
import { enumLabel, pluginSchema, pluginText } from '../../plugins/text'
import { Btn, Mono, Skeleton, Tag } from '../shared/ui'
import { promptText } from '../shared/dialogs'
import { errText } from '../shared/text'
import { KIND_ICON, kindOf } from '../shared/kinds'
import { usePlugins } from '../shared/queries'
import { Card, Heading, Row } from './parts'
import { VersionStoreCard } from './version-store'

export type PluginState = 'enabled' | 'disabled' | 'failed' | 'missing'
const STATE_CLASS: Record<PluginState, string> = { enabled: 'ok', disabled: 'off', failed: 'bad', missing: 'warn' }

function pluginTags(p: PluginInfo): string[] {
  // Multiple handlers (e.g. models and animations) can claim the same extension.
  if (p.formats.length) return [...new Set(p.formats.flatMap(f => f.extensions.map(x => x.slice(1).toUpperCase())))]
  return p.contributes.map(key => EXTENSION_POINT_KEYS.some(k => k === key) ? t(`set.p.point.${key}`) : key)
}

export function pluginIcon(p: Pick<PluginInfo, 'formats' | 'contributes' | 'id'>): string {
  if (p.formats[0]) return KIND_ICON[kindOf({ format: p.formats[0].id })] === 'file' ? 'puzzle' : KIND_ICON[kindOf({ format: p.formats[0].id })]
  if (p.contributes.includes('versionStore')) return p.id.includes('lore') ? 'git-fork' : 'hard-drive'
  if (p.contributes.includes('searchProviders')) return 'search'
  if (p.contributes.includes('creators')) return 'sparkles'
  return 'puzzle'
}

/**
 * Whether a plugin has a settings page here: a settings schema with properties, diagnostics, its own settings pages,
 * or a version store (its page shows the store's status and 同步).
 */
export function hasSettings(p: PluginInfo, pages: Array<{ pluginId: string }>): boolean {
  const props = (p.settings as { properties?: Record<string, unknown> } | null)?.properties
  return p.status === 'enabled' && (!!(props && Object.keys(props).length) || !!p.hasDiagnose || p.contributes.includes('versionStore') || pages.some(x => x.pluginId === p.id))
}

/**
 * 插件 (pages.md 设置「插件」): the fixed trust note; enabled / disabled / failed (with the reason) / needed by the
 * library but not installed (安装) / missing external tools / repeated failures (warn only, never disabled);
 * update (confirm); built-ins cannot be disabled;「安装插件…」takes an npm name or a local path. Turning on a version
 * plugin while another is on asks to switch: the library uses one version plugin at a time.
 */
export function PluginsSection({ lib, info, focus }: { lib: string; info: LibraryInfo; focus: string | null }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const q = usePlugins()
  const reg = usePluginRegistry()
  const refresh = () => { void qc.invalidateQueries({ queryKey: qk.plugins() }); void qc.invalidateQueries({ queryKey: ['lib'] }) }
  const focusRef = React.useRef<HTMLDivElement | null>(null)
  React.useEffect(() => { focusRef.current?.scrollIntoView?.({ block: 'center' }) }, [focus, q.data])

  const install = async (spec: string, name?: string) => {
    toast({ title: t('set.p.installing', { spec }) })
    try { await api.plugins.install(spec); refresh(); toast({ kind: 'success', title: t('set.p.installed', { name: name ?? spec }) }) }
    catch (e) { toast({ kind: 'error', title: t('set.p.installFailed', { name: name ?? spec, reason: errText(e) }) }) }
  }
  const addPlugin = async () => {
    const spec = await promptText({
      title: t('set.p.addTitle'), placeholder: t('set.p.addPh'), label: t('set.p.addPh'), confirmLabel: t('set.p.install'),
      hint: <><p className="w2-hint">{t('set.p.addHint')}</p><p className="w2-hint flex items-center gap-1"><Icon name="shield-check" size={12} />{t('set.p.trustShort')}</p></>
    })
    if (spec) await install(spec)
  }
  const act = async (raw: PluginInfo, k: 'install' | 'reload' | 'update' | 'toggle') => {
    const p = { ...raw, displayName: pluginText(raw.id, raw.displayName) }
    try {
      if (k === 'install') {
        const ok = await confirm({ title: t('set.p.installOne', { name: p.displayName }), body: t('set.p.installOneText', { spec: `${p.packageName}${p.required ? ` ${p.required}` : ''}` }), confirmLabel: t('set.p.install') })
        if (ok) await install(p.packageName || p.id, p.displayName)
        return
      }
      if (k === 'reload') {
        const r = await api.plugins.enable(p.id, lib)
        refresh()
        const now = r.plugins.find(x => x.id === p.id)
        toast(now?.status === 'failed' ? { kind: 'error', title: t('set.p.stillFailed', { name: p.displayName, reason: now.reason ?? '' }) } : { kind: 'success', title: t('set.p.enabled', { name: p.displayName }) })
        return
      }
      if (k === 'update') {
        const ok = await confirm({ title: t('set.p.updateTitle', { name: p.displayName, v: p.update?.version ?? '' }), body: t('set.p.updateText'), confirmLabel: t('set.p.update') })
        if (!ok) return
        await api.plugins.update(p.id); refresh()
        toast({ kind: 'success', title: t('set.p.updated', { name: p.displayName, v: p.update?.version ?? '' }) })
        return
      }
      const isStore = (x: PluginInfo) => x.contributes.includes('versionStore')
      // The built-in fallback steps aside automatically. Disabling it here would persist a user opt-out.
      const others = (q.data?.plugins ?? []).filter(x => x.id !== p.id && !x.defaultVersionStore && x.status === 'enabled' && isStore(x))
      if (p.status === 'enabled') {
        await api.plugins.disable(p.id, lib)
        toast({ title: t(isStore(p) ? 'set.p.vsDisabled' : 'set.p.disabled', { name: p.displayName }) })
      } else if (isStore(p) && others.length) {
        /* a library uses one version plugin at a time (versioning.md): switch over, or change nothing */
        const other = others.map(x => pluginText(x.id, x.displayName)).join('、')
        const ok = await confirm({ title: t('set.p.vsSwitchTitle', { name: p.displayName }), body: t('set.p.vsSwitchText', { name: p.displayName, other }), confirmLabel: t('set.p.vsSwitch', { name: p.displayName, other }) })
        if (!ok) return
        for (const x of others) await api.plugins.disable(x.id, lib)
        await api.plugins.enable(p.id, lib)
        toast({ kind: 'success', title: t('set.p.vsSwitched', { name: p.displayName, other }) })
      } else { await api.plugins.enable(p.id, lib); toast({ kind: 'success', title: t('set.p.enabled', { name: p.displayName }) }) }
      refresh()
    } catch (e) { toast({ kind: 'error', title: errText(e) }) }
  }

  if (q.isPending) return <Skeleton rows={4} />
  if (q.isError) return <Card><Row k={t('common.loadFailed')}><Btn size="sm" onClick={() => void q.refetch()}>{t('w2.common.retry')}</Btn></Row></Card>
  /* plugins the library needs that this machine does not have yet are listed too */
  const list: PluginInfo[] = [...q.data.plugins]
  for (const r of info.requiredPlugins) if (!r.installed && !list.some(p => p.id === r.id)) {
    list.push({ id: r.id, packageName: r.id, version: null, displayName: r.id, builtin: false, status: 'missing', required: r.range, contributes: [], formats: [], hasWeb: false, settings: null, missingTools: [], consecutiveFailures: null, update: null, source: 'npm' })
  }
  return (
    <>
      <Heading title={t('set.plugins')} sub={t('set.p.sub', { n: list.length })}>
        <span className="w2-grow" />
        <Btn size="sm" icon="plus" onClick={() => void addPlugin()}>{t('set.p.add')}</Btn>
      </Heading>
      <div className="w2-st__trust"><Icon name="shield-check" size={12} />{t('set.p.trust')}</div>
      <div className="w2-st__plugs">
        {list.map(p => {
          const st = p.status as PluginState
          const focused = focus === p.id
          return (
            <div key={p.id} ref={focused ? focusRef : undefined} className={cn('w2-pl', focused && 'w2-pl--focus')} data-plugin={p.id}>
              <span className="w2-pl__ic"><Icon name={pluginIcon(p)} /></span>
              <div className="w2-pl__m">
                <b>{pluginText(p.id, p.displayName)}{p.experimental && <Tag small>{t('common.experimental')}</Tag>}{p.builtin && <Tag small>{p.optionalBuiltin ? t('set.p.optionalBuiltin') : t('set.p.builtin')}</Tag>}</b>
                <small className="w2-mono">{p.id}{p.version ? ` · ${p.version}` : p.required ? ` · ${p.required}` : ''}</small>
                {p.experimental && <p className="w2-pl__why">{t('common.experimentalHint')}</p>}
                {(p.formats.length > 0 || p.contributes.length > 0) && (
                  <div className="w2-pl__caps">{pluginTags(p).map(c => <span key={c}>{c}</span>)}</div>
                )}
                {p.extensionPoints && p.extensionPoints.length > 0 && <p className="w2-pl__why"><Icon name="puzzle" size={12} />{t('set.p.defines', { points: p.extensionPoints.map(e => `${p.id}:${e.id}`).join(', ') })}</p>}
                {p.pluginContributions?.map(c => <p key={c.key} className="w2-pl__why"><Icon name="puzzle" size={12} />{t('set.p.contributesTo', { point: c.key, n: c.items.length })}</p>)}
                {p.readsSettings && p.readsSettings.length > 0 && <p className="w2-pl__why"><Icon name="puzzle" size={12} />{t('set.p.reads', { names: p.readsSettings.map(id => pluginText(id, list.find(x => x.id === id)?.displayName ?? id)).join(', ') })}</p>}
                {st === 'failed' && p.reason && <p className="w2-pl__why"><Icon name="circle-alert" size={12} />{p.reason}</p>}
                {st === 'missing' && <p className="w2-pl__why w2-pl__why--warn"><Icon name="puzzle" size={12} />{t('set.p.neededBy', { range: p.required ?? '' })}</p>}
                {p.missingTools.map(tool => <p key={tool} className="w2-pl__why w2-pl__why--warn"><Icon name="triangle-alert" size={12} />{t('set.p.missingTool', { tool })}</p>)}
                {p.consecutiveFailures && <p className="w2-pl__why w2-pl__why--warn"><Icon name="triangle-alert" size={12} />{t('set.p.failures', { n: p.consecutiveFailures.count, reason: pluginText(p.id, p.consecutiveFailures.reason) })}</p>}
              </div>
              <div className="w2-pl__r">
                <span className={`w2-pl__st w2-pl__st--${STATE_CLASS[st]}`}>{t(`set.p.state.${st}`)}</span>
                {st === 'missing' && <Btn size="sm" variant="primary" onClick={() => void act(p, 'install')}>{t('set.p.install')}</Btn>}
                {st === 'failed' && <Btn size="sm" onClick={() => void act(p, 'reload')}>{t('set.p.reload')}</Btn>}
                {(st === 'enabled' || st === 'disabled') && <>
                  {p.update && <Btn size="sm" onClick={() => void act(p, 'update')}>{t('set.p.updateTo', { v: p.update.version })}</Btn>}
                  {(!p.builtin || p.optionalBuiltin) && <Switch checked={st === 'enabled'} onCheckedChange={() => void act(p, 'toggle')} aria-label={t('set.p.toggle', { name: pluginText(p.id, p.displayName) })} />}
                  {hasSettings(p, reg.ui.settingsPages) && <Btn size="sm" variant="ghost" onClick={() => navigate(`/libraries/${encodeURIComponent(lib)}/settings/${encodeURIComponent(p.id)}`)}>{t('set.p.settings')}</Btn>}
                </>}
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}

interface Prop {
  key: string
  title: string
  description?: string
  type: string
  enum?: unknown[]
  enumNames?: string[]
  minimum?: number
  maximum?: number
  format?: string
  items?: { type?: string; properties?: Record<string, Record<string, unknown>> }
  scope: 'library' | 'machine'
  secret: boolean
  required: boolean
  default?: unknown
}

/** The value of a choice setting's「未设置」entry: no choice has it. */
const UNSET = '__bowerbird_unset__'

/** Properties of a plugin settings JSON Schema; credentials are always machine-only (plugin-system.md 设置). */
export function schemaProps(schema: Record<string, unknown> | null): Prop[] {
  const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>
  const req = new Set((schema?.required as string[] | undefined) ?? [])
  return Object.entries(props).map(([key, p]) => {
    const secret = p.format === 'password' || p.secret === true || p.credential === true || p.writeOnly === true
    return {
      key, title: String(p.title ?? key), description: p.description as string | undefined, type: String(p.type ?? 'string'),
      enum: p.enum as unknown[] | undefined, enumNames: (p.enumNames ?? p['x-enumNames']) as string[] | undefined, minimum: p.minimum as number | undefined, maximum: p.maximum as number | undefined, format: p.format as string | undefined,
      items: p.items as Prop['items'],
      scope: secret ? 'machine' : p.scope === 'library' ? 'library' : 'machine', secret, required: req.has(key), default: p.default
    }
  })
}

export function validateProp(p: Prop, raw: string): string | null {
  if (!raw.trim()) return p.required ? t('set.ps.required') : null
  if (p.type === 'number' || p.type === 'integer') {
    const n = Number(raw)
    if (!Number.isFinite(n) || (p.type === 'integer' && !Number.isInteger(n))) return t('set.ps.number')
    if (p.minimum != null && n < p.minimum) return t('set.ps.min', { n: p.minimum })
    if (p.maximum != null && n > p.maximum) return t('set.ps.max', { n: p.maximum })
  }
  return null
}

/** One column of a table setting: the field and its title (the manifest's, in the shell's language). */
export interface TableColumn { key: string; title: string }

/**
 * The columns of a list setting whose rows are plain-text fields — an array of objects whose every property is a
 * string with no choices and nothing secret (e.g. the model plugin's `lookdevByFolder`); null for anything else.
 */
export function tableColumns(p: Prop): TableColumn[] | null {
  if (p.type !== 'array' || p.items?.type !== 'object') return null
  const fields = Object.entries(p.items.properties ?? {})
  const plain = fields.length > 0 && fields.every(([, s]) => s.type === 'string' && s.enum === undefined &&
    s.format !== 'password' && s.writeOnly !== true && s.secret !== true && s.credential !== true)
  return plain ? fields.map(([key, s]) => ({ key, title: String(s.title ?? key) })) : null
}

/** The generation plugins' gateway list (their `profiles` setting: protocol, Base URL, key, models), edited by ProfilesEditor. */
function isGatewayList(p: Prop): boolean {
  const f = p.items?.properties ?? {}
  return p.type === 'array' && (p.key === 'profiles' || ('protocol' in f && 'baseUrl' in f))
}

type TableRow = Record<string, unknown>

/**
 * A list setting of plain-text rows as a table: one textbox per cell, named by its column; rows are added and
 * removed here and the whole list is saved at once. Blank cells are left out of a row and a row with no text is
 * dropped; fields the table does not show are kept as they were.
 */
function TableEditor({ columns, value, onSave }: { columns: TableColumn[]; value: TableRow[]; onSave: (next: TableRow[]) => Promise<boolean> }) {
  const [rows, setRows] = React.useState<TableRow[]>(value)
  const [dirty, setDirty] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const valueKey = JSON.stringify(value)
  React.useEffect(() => { setRows(value); setDirty(false) }, [valueKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const change = (next: TableRow[]) => { setRows(next); setDirty(true) }
  const cell = (r: TableRow, k: string) => (typeof r[k] === 'string' ? (r[k] as string) : '')
  const commit = async () => {
    const out = rows.map(r => {
      const row: TableRow = { ...r }
      for (const c of columns) { const v = cell(r, c.key).trim(); if (v) row[c.key] = v; else delete row[c.key] }
      return row
    }).filter(r => columns.some(c => r[c.key] !== undefined))
    setSaving(true)
    try { if (await onSave(out)) setDirty(false) } finally { setSaving(false) }
  }
  return (
    <div className="w2-st__tbl">
      {rows.length > 0 ? (
        <table>
          <thead><tr>{columns.map(c => <th key={c.key} scope="col">{c.title}</th>)}<th aria-hidden /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {columns.map(c => (
                  <td key={c.key}>
                    <input className="w2-st__in" aria-label={c.title} value={cell(r, c.key)} autoComplete="off"
                      onChange={e => change(rows.map((x, j) => (j === i ? { ...x, [c.key]: e.target.value } : x)))} />
                  </td>
                ))}
                <td><Btn size="sm" variant="ghost" iconOnly icon="trash-2" aria-label={t('set.tbl.remove')} title={t('set.tbl.remove')} onClick={() => change(rows.filter((_, j) => j !== i))} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <small className="w2-st__note">{t('set.tbl.empty')}</small>}
      <div className="w2-st__tbl-actions">
        <Btn size="sm" icon="plus" onClick={() => change([...rows, {}])}>{t('set.tbl.add')}</Btn>
        <Btn size="sm" variant="primary" disabled={!dirty || saving} onClick={() => void commit()}>{t('set.tbl.save')}</Btn>
      </div>
    </div>
  )
}

function isMaskedSecret(v: unknown): boolean {
  return !!v && typeof v === 'object' && (v as { set?: unknown }).set === true
}

interface GatewayProfileItem {
  id: string
  name: string
  protocol: string
  baseUrl: string
  apiKey?: unknown
  models: string[]
}

type GatewayRoute = 'test-profile' | 'list-models'
interface GatewayResult {
  ok?: boolean
  message?: string
  models?: string[]
  others?: string[]
  error?: { code?: ErrorCode; message: string }
}
type GatewayState = { route: GatewayRoute; result?: GatewayResult } | { failure: unknown }

function gatewayText(state: GatewayState, pluginId: string): string {
  if ('failure' in state) return `✕ ${errText(state.failure)}`
  const { route, result } = state
  const test = route === 'test-profile'
  if (!result) return t(test ? 'set.gw.testing' : 'set.gw.fetching')
  const message = storedMessage(result, 'error', pluginId) ?? storedMessage(result, 'message', pluginId)
  return result.ok
    ? `✓ ${message ?? t(test ? 'set.gw.connected' : 'set.gw.fetched')}`
    : `✕ ${message ?? t(test ? 'set.gw.failed' : 'set.gw.fetchFailed')}`
}

const protocolOptions = () => [
  { value: 'openai-images', label: 'OpenAI Images (gpt-image-2.6 / 1.5)' },
  { value: 'openai-compatible', label: t('set.gw.compatible') },
  { value: 'google-gemini', label: 'Google Gemini / Imagen' },
  { value: 'diffusion-http', label: t('set.gw.diffusion') }
]

function ProfilesEditor({
  pluginId,
  value,
  defaults,
  onSave
}: {
  pluginId: string
  value: GatewayProfileItem[]
  defaults: GatewayProfileItem[]
  onSave: (next: GatewayProfileItem[]) => Promise<boolean>
}) {
  const [items, setItems] = React.useState<GatewayProfileItem[]>(value)
  const [keyEdits, setKeyEdits] = React.useState<Record<string, string>>({})
  const [dirty, setDirty] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [testing, setTesting] = React.useState<Record<string, GatewayState>>({})
  // What each gateway itself listed, by profile id: picked into `models` by clicking, never saved on its own.
  const [fetched, setFetched] = React.useState<Record<string, { models: string[]; others: string[] } | undefined>>({})
  const [showOthers, setShowOthers] = React.useState<Record<string, boolean>>({})

  React.useEffect(() => {
    setItems(value)
    setKeyEdits({})
    setDirty(false)
  }, [value])

  const patchItem = (idx: number, patch: Partial<GatewayProfileItem>) => {
    setItems(prev => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)))
    setDirty(true)
  }

  const addProfile = () => {
    const id = `gw-${Date.now().toString(36)}`
    setItems(prev => [...prev, { id, name: t('set.gw.custom'), protocol: 'openai-images', baseUrl: 'https://api.openai.com/v1', models: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'] }])
    setDirty(true)
  }

  const removeProfile = (idx: number) => {
    setItems(prev => prev.filter((_, i) => i !== idx))
    setDirty(true)
  }

  const commit = async () => {
    setSaving(true)
    try {
      const payload = items.map(it => {
        const typed = keyEdits[it.id]
        const apiKey = typed !== undefined
          ? (typed.trim() ? typed.trim() : undefined)
          : it.apiKey
        return { ...it, apiKey }
      })
      if (!await onSave(payload)) return false
      setDirty(false)
      setKeyEdits({})
      toast({ kind: 'success', title: t('set.gw.saved') })
      return true
    } finally {
      setSaving(false)
    }
  }

  const requestProfile = async (profileId: string, route: GatewayRoute) => {
    if (dirty && !await commit()) return
    setTesting(prev => ({ ...prev, [profileId]: { route } }))
    try {
      const res = await apiFetch(`/api/v1/plugins/${encodeURIComponent(pluginId)}/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId })
      })
      // Plugin replies can use { ok, message } even on a 404. Host failures use the standard API envelope.
      const result: GatewayResult = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }))
      if (result.error?.message) {
        throw new BowerbirdApiError(res.status, result.error.code ?? 'internal', result.error.message, undefined, res.headers.get('Content-Language') ?? undefined)
      }
      if (route === 'list-models') setFetched(prev => ({ ...prev, [profileId]: result.ok ? { models: result.models ?? [], others: result.others ?? [] } : undefined }))
      setTesting(prev => ({ ...prev, [profileId]: { route, result } }))
    } catch (failure) {
      if (route === 'list-models') setFetched(prev => ({ ...prev, [profileId]: undefined }))
      setTesting(prev => ({ ...prev, [profileId]: { failure } }))
    }
  }

  const modelChip = (idx: number, it: GatewayProfileItem, id: string) => {
    const on = (it.models ?? []).includes(id)
    return (
      <button
        key={id}
        type="button"
        aria-pressed={on}
        className={cn('rounded border px-1.5 py-0.5 font-mono text-[11px]', on ? 'border-transparent bg-accent-soft text-accent-ink' : 'border-line-hairline text-ink-2 hover:text-ink-1')}
        onClick={() => patchItem(idx, { models: on ? it.models.filter(m => m !== id) : [...(it.models ?? []), id] })}
      >
        {id}
      </button>
    )
  }

  return (
    <div className="flex flex-col gap-3 py-1" data-testid="profiles-editor">
      {items.map((it, idx) => {
        // Translate only unchanged built-in names. Saving another field must preserve the stored name.
        const name = defaults.some(d => d.id === it.id && d.name === it.name) ? pluginText(pluginId, it.name) : it.name
        const keyStored = isMaskedSecret(it.apiKey)
        const keyVal = keyEdits[it.id] ?? (typeof it.apiKey === 'string' ? it.apiKey : '')
        return (
          <div key={it.id} className="rounded-lg border border-line-hairline bg-surface-well/60 p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <input
                className="w2-st__in min-w-[140px] flex-1 font-medium"
                value={name}
                aria-label={t('set.gw.nameAt', { n: idx + 1 })}
                placeholder={t('set.gw.name')}
                onChange={e => patchItem(idx, { name: e.target.value })}
              />
              <select
                className="w2-st__in"
                value={it.protocol}
                aria-label={t('set.gw.protocol', { name })}
                onChange={e => patchItem(idx, { protocol: e.target.value })}
              >
                {protocolOptions().map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <Btn size="sm" variant="ghost" onClick={() => void requestProfile(it.id, 'test-profile')}>{t('set.gw.test')}</Btn>
              <Btn size="sm" variant="ghost" onClick={() => void requestProfile(it.id, 'list-models')}>{t('set.gw.fetch')}</Btn>
              {items.length > 1 && (
                <Btn size="sm" variant="ghost" iconOnly icon="trash-2" aria-label={t('set.gw.remove', { name })} onClick={() => removeProfile(idx)} />
              )}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-[11px] text-ink-3">
                <span>Base URL</span>
                <input
                  className="w2-st__in font-mono text-[12px]"
                  value={it.baseUrl}
                  placeholder="https://api.openai.com/v1"
                  onChange={e => patchItem(idx, { baseUrl: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-ink-3">
                <span>{t('set.gw.key')}</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  className="w2-st__in font-mono text-[12px]"
                  value={keyVal}
                  placeholder={keyStored ? t('set.ps.savedKey') : 'sk-...'}
                  onChange={e => { setKeyEdits(prev => ({ ...prev, [it.id]: e.target.value })); setDirty(true) }}
                />
              </label>
            </div>
            <label className="mt-2 flex flex-col gap-1 text-[11px] text-ink-3">
              <span>{t('set.gw.models')}</span>
              <input
                className="w2-st__in font-mono text-[12px]"
                value={(it.models ?? []).join(', ')}
                onChange={e => patchItem(idx, { models: e.target.value.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean) })}
              />
            </label>
            {fetched[it.id] && (
              <div className="mt-2 flex flex-col gap-1.5 text-[11px] text-ink-3" data-testid="fetched-models">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>{t('set.gw.results')}</span>
                  {fetched[it.id]!.models.length > 0 && (
                    <button
                      type="button"
                      className="text-accent-ink hover:underline"
                      onClick={() => patchItem(idx, { models: [...new Set([...(it.models ?? []), ...fetched[it.id]!.models])] })}
                    >
                      {t('set.gw.addAll')}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fetched[it.id]!.models.map(id => modelChip(idx, it, id))}
                  {fetched[it.id]!.models.length === 0 && <span>{t('set.gw.noImages')}</span>}
                </div>
                {fetched[it.id]!.others.length > 0 && (
                  <>
                    <button type="button" className="self-start text-accent-ink hover:underline" onClick={() => setShowOthers(prev => ({ ...prev, [it.id]: !prev[it.id] }))}>
                      {t(showOthers[it.id] ? 'set.gw.hideOthers' : 'set.gw.showOthers', { n: fetched[it.id]!.others.length })}
                    </button>
                    {showOthers[it.id] && <div className="flex flex-wrap gap-1.5">{fetched[it.id]!.others.map(id => modelChip(idx, it, id))}</div>}
                  </>
                )}
              </div>
            )}
            {testing[it.id] && (
              <p className="mt-1.5 mb-0 text-[12px] text-ink-2">{gatewayText(testing[it.id], pluginId)}</p>
            )}
          </div>
        )
      })}
      <div className="flex items-center gap-2">
        <Btn size="sm" icon="plus" onClick={addProfile}>{t('set.gw.add')}</Btn>
        <span className="flex-1" />
        <Btn size="sm" variant="primary" disabled={!dirty || saving} onClick={() => void commit()}>
          {saving ? t('set.gw.saving') : t('set.gw.save')}
        </Btn>
      </div>
    </div>
  )
}

interface ScannedMcpServer {
  source: string
  name: string
  transport: 'mcp-stdio' | 'mcp-http'
  command?: string
  args?: string[]
  url?: string
  hasEnvKey?: boolean
}

function LocalMcpScanCard({
  pluginId,
  onImport
}: {
  pluginId: string
  onImport: (entry: ScannedMcpServer) => Promise<void>
}) {
  const [scanning, setScanning] = React.useState(false)
  const [servers, setServers] = React.useState<ScannedMcpServer[] | null>(null)

  const scan = async () => {
    setScanning(true)
    try {
      const data = await api.json<{ servers?: ScannedMcpServer[] }>('POST', `/plugins/${encodeURIComponent(pluginId)}/scan-local-mcp`)
      setServers(data.servers ?? [])
    } catch (e) {
      toast({ kind: 'error', title: errText(e) })
    } finally {
      setScanning(false)
    }
  }

  return (
    <Card>
      <div className="flex items-center justify-between gap-2 pb-2">
        <div>
          <h3 className="w2-st__h3 m-0">{t('set.mcp.reuse')}</h3>
          <p className="m-0 mt-0.5 text-[12px] text-ink-3">{t('set.mcp.scanHint')}</p>
        </div>
        <Btn size="sm" icon="scan-search" disabled={scanning} onClick={() => void scan()}>
          {scanning ? t('set.mcp.scanning') : t('set.mcp.scan')}
        </Btn>
      </div>
      {servers && (
        servers.length === 0
          ? <p className="m-0 text-[12px] text-ink-3">{t('set.mcp.noEntries')}</p>
          : (
            <div className="flex flex-col gap-2">
              {servers.map((s, i) => (
                <div key={`${s.source}-${s.name}-${i}`} className="flex items-center gap-2 rounded-md border border-line-hairline bg-surface-well/60 px-3 py-2 text-[12px]">
                  <div className="min-w-0 flex-1">
                    <b className="font-medium text-ink-1">{s.name}</b>
                    <span className="ml-2 text-ink-3">{t('set.mcp.source', { source: s.source })}</span>
                    <div className="truncate font-mono text-[11px] text-ink-2">
                      {s.transport === 'mcp-http' ? s.url : `${s.command ?? ''} ${(s.args ?? []).join(' ')}`.trim()}
                    </div>
                  </div>
                  <Btn size="sm" variant="primary" onClick={() => void onImport(s)}>{t('set.mcp.import')}</Btn>
                </div>
              ))}
            </div>
          )
      )}
    </Card>
  )
}

const DIAG_ICON: Record<DiagnosticStep['status'], { icon: string; cls: string }> = {
  pass: { icon: 'check', cls: 'text-emerald-400' },
  warn: { icon: 'triangle-alert', cls: 'text-amber-400' },
  fail: { icon: 'circle-alert', cls: 'text-rose-400' },
  skipped: { icon: 'clock', cls: 'text-ink-3' }
}

function DiagnosticsCard({ pluginId, lib }: { pluginId: string; lib: string }) {
  const [running, setRunning] = React.useState(false)
  const [report, setReport] = React.useState<DiagnosticReport | null>(null)
  const [err, setErr] = React.useState<{ cause: unknown } | null>(null)

  const run = async () => {
    setRunning(true)
    setErr(null)
    try {
      const r = await api.plugins.diagnose(pluginId, lib)
      setReport(r)
    } catch (e) {
      setErr({ cause: e })
    } finally {
      setRunning(false)
    }
  }

  const copyCmd = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd)
      toast({ kind: 'success', title: t('set.copied') })
    } catch {
      toast({ kind: 'error', title: t('set.copyFailed') })
    }
  }

  return (
    <Card>
      <div className="flex items-center justify-between gap-2 pb-2" data-testid="plugin-diagnostics">
        <div>
          <h3 className="w2-st__h3 m-0">{t('set.diag.title')}</h3>
          <p className="m-0 mt-0.5 text-[12px] text-ink-3">{t('set.diag.hint')}</p>
        </div>
        <Btn size="sm" icon="activity" disabled={running} onClick={() => void run()}>
          {running ? t('set.diag.running') : t('set.diag.run')}
        </Btn>
      </div>
      {err && <p className="m-0 text-[12px] text-danger-ink">{pluginText(pluginId, errText(err.cause))}</p>}
      {report && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-[12px]">
            <Tag small>{report.state === 'ready' ? t('set.diag.ready') : t('set.diag.attention')}</Tag>
            <span className="text-ink-2">{pluginText(pluginId, report.summary)}</span>
          </div>
          {report.steps.map(step => {
            const st = DIAG_ICON[step.status] ?? DIAG_ICON.skipped
            return (
              <div key={step.id} className="rounded-md border border-line-hairline bg-surface-well/50 px-3 py-2 text-[12px]">
                <div className="flex items-center gap-2">
                  <span className={st.cls}><Icon name={st.icon} size={12} /></span>
                  <b className="font-medium text-ink-1">{pluginText(pluginId, step.label)}</b>
                  {step.latencyMs != null && <span className="ml-auto font-mono text-[11px] text-ink-3">{step.latencyMs} ms</span>}
                </div>
                {step.detail && <p className="m-0 mt-1 text-ink-2">{pluginText(pluginId, step.detail)}</p>}
                {step.remediationCmd && (
                  <div className="mt-2 flex items-center gap-2 rounded bg-surface-canvas px-2 py-1.5 font-mono text-[11px] text-ink-1">
                    <code className="min-w-0 flex-1 overflow-x-auto">{pluginText(pluginId, step.remediationCmd)}</code>
                    <Btn size="sm" variant="ghost" icon="copy" onClick={() => void copyCmd(pluginText(pluginId, step.remediationCmd!))}>{t('set.copy')}</Btn>
                  </div>
                )}
              </div>
            )
          })}
          {report.discoveredTools && report.discoveredTools.length > 0 && (
            <div className="pt-1">
              <div className="mb-1 text-[11px] text-ink-3">{t('set.diag.tools', { n: report.discoveredTools.length })}</div>
              <div className="flex flex-wrap gap-1.5">
                {report.discoveredTools.map(tool => (
                  <span key={tool.name} className="rounded bg-fill-rest px-2 py-0.5 font-mono text-[11px] text-ink-1">
                    {tool.name}{tool.role ? ` · ${pluginText(pluginId, tool.role)}` : ''}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}

/**
 * 插件设置: a form generated from the manifest's JSON Schema; each item says where it is kept —「随资产库」or
 * 「只在本机」— and credentials only ever on this machine; for a version plugin first its 版本库状态; then
 * diagnostics, multi-gateway profile editors, and the plugin's own settings pages.
 */
export function PluginSettingsSection({ lib, pluginId }: { lib: string; pluginId: string }) {
  const qc = useQueryClient()
  const plugins = usePlugins()
  const reg = usePluginRegistry()
  const p = plugins.data?.plugins.find(x => x.id === pluginId)
  const machine = useQuery({ queryKey: ['plugins', pluginId, 'settings'], queryFn: () => api.plugins.machineSettings(pluginId), enabled: !!p })
  const library = useQuery({ queryKey: ['lib', lib, 'plugin-settings', pluginId], queryFn: () => api.plugins.librarySettings(lib, pluginId), enabled: !!p })
  const [errs, setErrs] = React.useState<Record<string, 'invalid' | { cause: unknown } | null>>({})
  const [draft, setDraft] = React.useState<Record<string, string>>({})
  if (plugins.isPending) return <Skeleton rows={3} />
  if (!p) return <Heading title={pluginId} />
  // the settings form in the shell's language (the plugin's manifest translations)
  const props = schemaProps(pluginSchema(p.id, p.settings))
  const pages = reg.ui.settingsPages.filter(x => x.pluginId === pluginId)
  const valueOf = (x: Prop) => ((x.scope === 'library' ? library.data?.values : machine.data?.values) ?? {})[x.key] ?? x.default
  const saveMany = async (scope: 'library' | 'machine', patch: Record<string, unknown>) => {
    const cur = { ...((scope === 'library' ? library.data?.values : machine.data?.values) ?? {}), ...patch }
    if (scope === 'library') {
      await api.plugins.putLibrarySettings(lib, pluginId, cur)
      void qc.invalidateQueries({ queryKey: ['lib', lib, 'plugin-settings', pluginId] })
    } else {
      await api.plugins.putMachineSettings(pluginId, cur)
      void qc.invalidateQueries({ queryKey: ['plugins', pluginId, 'settings'] })
    }
    void qc.invalidateQueries({ queryKey: ['lib', lib, 'creators'] })
  }
  const fieldError = (x: Prop) => {
    const err = errs[x.key]
    if (err === 'invalid') return validateProp(x, draft[x.key] ?? '')
    return err ? t('set.saveFailed', { reason: errText(err.cause) }) : null
  }
  const save = async (x: Prop, v: unknown): Promise<boolean> => {
    try {
      await saveMany(x.scope, { [x.key]: v })
      setErrs(e => ({ ...e, [x.key]: null }))
      return true
    } catch (cause) {
      setErrs(s => ({ ...s, [x.key]: { cause } }))
      toast({ kind: 'error', title: () => t('set.saveFailed', { reason: errText(cause) }) })
      return false
    }
  }
  const commitText = (x: Prop) => {
    const raw = draft[x.key]
    if (raw === undefined) return
    if (x.secret && !raw.trim() && isMaskedSecret(valueOf(x))) return
    const err = validateProp(x, raw)
    if (err) { setErrs(e => ({ ...e, [x.key]: 'invalid' })); return }
    void save(x, x.type === 'number' || x.type === 'integer' ? (raw.trim() ? Number(raw) : undefined) : raw)
  }
  const arrayProps = props.filter(x => x.type === 'array' && x.items?.type === 'object')
  const scalarProps = props.filter(x => !(x.type === 'array' && x.items?.type === 'object'))

  return (
    <>
      <Heading icon={<Icon name={pluginIcon(p)} />} title={pluginText(p.id, p.displayName)} sub={<Mono>{p.id} {p.version ?? ''}</Mono>} />
      {p.contributes.includes('versionStore') && <VersionStoreCard lib={lib} pluginId={pluginId} />}
      {p.hasDiagnose && <DiagnosticsCard pluginId={pluginId} lib={lib} />}
      {arrayProps.map(x => {
        const list = (Array.isArray(valueOf(x)) ? valueOf(x) : (Array.isArray(x.default) ? x.default : [])) as unknown[]
        const columns = tableColumns(x)
        // a list of plain-text rows is a table; the gateway list has its own editor; anything else is shown, not edited
        const editor = columns ? <TableEditor columns={columns} value={list as TableRow[]} onSave={next => save(x, next)} />
          : isGatewayList(x) ? <ProfilesEditor pluginId={pluginId} defaults={Array.isArray(x.default) ? x.default : []} value={list as GatewayProfileItem[]} onSave={next => save(x, next)} />
            : <><small className="w2-st__note">{t('set.tbl.readonly')}</small><pre className="w2-st__json"><Mono>{JSON.stringify(list, null, 2)}</Mono></pre></>
        return (
          <Card key={x.key}>
            {/* one block per setting: its heading, scope, note and editor together */}
            <div data-setting={x.key}>
              <header className="mb-2 flex items-center gap-2">
                <h3 className="w2-st__h3 m-0">{x.title}</h3>
                <Tag small>{t(x.scope === 'library' ? 'set.scope.library' : 'set.scope.machine')}</Tag>
              </header>
              {x.description && <p className="w2-st__note m-0 mb-2">{x.description}</p>}
              {errs[x.key] && <small className="w2-st__note" data-level="error" role="alert">{fieldError(x)}</small>}
              {editor}
            </div>
          </Card>
        )
      })}
      {pluginId === 'bowerbird.gen-model' && (
        <LocalMcpScanCard
          pluginId={pluginId}
          onImport={async entry => {
            const patch: Record<string, unknown> = { transport: entry.transport }
            if (entry.transport === 'mcp-http' && entry.url) patch.httpUrl = entry.url
            if (entry.transport === 'mcp-stdio') {
              if (entry.command) patch.command = entry.command
              if (entry.args) patch.args = entry.args.join(' ')
            }
            await saveMany('machine', patch)
            toast({ kind: 'success', title: t('set.mcp.imported', { source: entry.source, name: entry.name }) })
          }}
        />
      )}
      {scalarProps.length > 0 && (
        <Card>
          {scalarProps.map(x => {
            const v = valueOf(x)
            const secretSet = x.secret && isMaskedSecret(v)
            let control: React.ReactNode
            if (x.type === 'boolean') control = <Switch checked={!!v} onCheckedChange={c => void save(x, c)} aria-label={x.title} />
            else if (x.enum) {
              // a value that is none of the choices (nothing saved and no default, or an old value) shows as「未设置」, not
              // as the first choice: picking that choice would change nothing and not save (the browser shows the first
              // option for a value no option has)
              const chosen = x.enum.find(o => String(o) === String(v))
              control = (
                <select className="w2-st__in" value={chosen === undefined ? UNSET : String(chosen)} aria-label={x.title} onChange={e => void save(x, x.enum!.find(o => String(o) === e.target.value))}>
                  {chosen === undefined && <option value={UNSET} disabled>{t('set.ps.unset')}</option>}
                  {x.enum.map((o, i) => <option key={String(o)} value={String(o)}>{enumLabel(x, o, i)}</option>)}
                </select>
              )
            }
            else control = (
              <input className={cn('w2-st__in', (x.type === 'number' || x.type === 'integer') && 'w2-st__in--num')} type={x.secret ? 'password' : 'text'} aria-label={x.title}
                value={draft[x.key] ?? (secretSet || v == null ? '' : String(v))} placeholder={secretSet ? t('set.ps.savedKey') : undefined}
                aria-invalid={errs[x.key] ? true : undefined} autoComplete={x.secret ? 'new-password' : 'off'}
                onChange={e => {
                  const raw = e.target.value
                  setDraft(d => ({ ...d, [x.key]: raw }))
                  if (errs[x.key]) setErrs(s => ({ ...s, [x.key]: validateProp(x, raw) ? 'invalid' : null }))
                }}
                onBlur={() => commitText(x)} onKeyDown={e => { if (e.key === 'Enter') commitText(x) }} />
            )
            return <Row key={x.key} k={x.title} note={x.description} error={fieldError(x)} scope={x.scope} id={x.key}>{control}</Row>
          })}
        </Card>
      )}
      {pages.map(pg => (
        <Card key={pg.id}><h3 className="w2-st__h3">{pg.title}</h3>
          <PluginSlot pluginId={pluginId} component={pg.Component} props={{}} />
        </Card>
      ))}
    </>
  )
}
