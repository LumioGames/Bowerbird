/**
 * The detail panel (scene-plugin.md「查看器」细节, mockup W2): the selected object's header (shown or not, icon, name,
 * path, tags) and one section per component — the transform first, the rest in the file's order — each naming the
 * plugin that declares it, foldable, with a「⋯」menu (copy values; on a look,「还原到底子」shown disabled until
 * phase 2). Fields are made from the component's declaration; a component without one shows its JSON. A value the
 * timeline drives has a blue ground and a filled diamond when a key sits at this moment; a look value the scene
 * changed has a blue line on its left and says the base value. Phase 1 edits the transform only.
 */
import * as React from 'react'
import { Checkbox, cn } from '@bowerbird/plugin-sdk/web'
import type { ComponentDecl, FieldSchema, ValueKind } from '../../shared/v3/components'
import type { SceneComponentView } from '../components'
import type { SceneObject, Vec3 } from '../../shared/v3/types'
import { useT, type T } from '../i18n'
import { COMPONENT_COLOURS, declIcon, WsIcon } from './icons'
import { FieldRow, fieldKind, KeyMark, NumInput, shortValue, ValueView, valueKind, Vec3Field, type Mark } from './fields'
import { componentLabel, declOf, fieldLabel, lookPathLabel, lookPathParts, objectIcon, TRANSFORM } from './timeline-model'

export type TransformPatch = Partial<{ position: Vec3; rotation: Vec3; scale: number | Vec3; visible: boolean }>

export interface DetailsProps {
  /** The selected object's path; null: nothing selected. */
  path: string | null
  object: SceneObject | null
  decls: ComponentDecl[]
  /** Other plugins' web parts by component type: an `Inspector` is shown instead of the generated fields. */
  views?: ReadonlyMap<string, SceneComponentView>
  /**
   * Values at the current moment (keyed ones included), per component type; the transform under `transform`
   * (`position`, `rotation`, `scale`, `visible`). A look's `set` values under `volume.set`. Anything missing is read from
   * `object`.
   */
  values: Record<string, Record<string, unknown>>
  /** The timeline drives this value now (component `transform` for the transform; a look's property is its LookDev path). */
  driven(component: string, property: string): boolean
  /** A key of that track sits at the current moment. */
  keyAt(component: string, property: string): boolean
  /**
   * The base the object's look builds on: for an object with a `volume`, LookDev paths → base value (the scene's `set`
   * changes some of them); for a light that patches a base light, the base light's fields.
   */
  lookBase?: Record<string, unknown>
  editable: { transform: boolean }
  onEditTransform(patch: TransformPatch): void
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/* ───────────── section shell ───────────── */

function SectionMenu({ name, value, revert }: { name: string; value: unknown; revert: boolean }) {
  const tr = useT()
  const [open, setOpen] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  React.useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(id)
  }, [copied])
  const copy = () => {
    setOpen(false)
    const text = JSON.stringify(value ?? null, null, 2)
    void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})
  }
  return (
    <div ref={ref} className="relative flex items-center gap-1" onClick={e => e.stopPropagation()}>
      {copied && <span role="status" className="text-[10.5px] font-normal text-ink-3">{tr('ws.copied')}</span>}
      <button type="button" aria-label={tr('ws.more', { name })} title={tr('ws.more', { name })} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        className="grid size-5 place-items-center rounded-xs text-ink-3 hover:bg-fill-hover hover:text-ink-1">
        <WsIcon name="ellipsis" size={13} />
      </button>
      {open && (
        <div role="menu" aria-label={tr('ws.more', { name })}
          className="absolute top-6 right-0 z-20 grid min-w-40 gap-px rounded-md bg-material-popover p-1 text-xs font-normal text-ink-1 shadow-popover backdrop-popover">
          <button type="button" role="menuitem" onClick={copy} className="flex h-7 items-center gap-2 rounded-sm px-2 text-left hover:bg-fill-hover">
            <WsIcon name="copy" size={12} className="text-ink-2" />{tr('ws.copyValues')}
          </button>
          {revert && (
            <button type="button" role="menuitem" disabled aria-disabled title={tr('ws.phase2')}
              className="flex h-7 items-center gap-2 rounded-sm px-2 text-left text-ink-3">
              <WsIcon name="rotate-ccw" size={12} />{tr('ws.revertBase')}
              <span className="ml-auto rounded-full bg-fill-rest px-1.5 text-[10px] leading-4">{tr('ws.phase2')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function Section({ type, title, icon, colour, plugin, open, onToggle, value, revert, children }: {
  type: string; title: string; icon: string; colour?: string; plugin: string; open: boolean; onToggle(): void; value: unknown; revert: boolean; children: React.ReactNode
}) {
  return (
    <section data-component={type} aria-expanded={open} className="border-b border-line-hairline">
      <div className="flex h-[30px] items-center gap-1.5 bg-fill-rest/60 pr-2 pl-1.5 text-xs font-semibold">
        <button type="button" onClick={onToggle} aria-expanded={open} aria-label={title}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left">
          <WsIcon name={open ? 'chevron-down' : 'chevron-right'} size={11} className="shrink-0 text-ink-3" />
          <WsIcon name={icon} size={13} className="shrink-0" style={{ color: colour }} />
          <span className="truncate">{title}</span>
          <span className="truncate text-[10.5px] font-normal text-ink-3">{plugin}</span>
        </button>
        <SectionMenu name={title} value={value} revert={revert} />
      </div>
      {open && <div className="grid grid-cols-[minmax(0,1fr)] py-1">{children}</div>}
    </section>
  )
}

/* ───────────── the transform ───────────── */

function TransformFields({ object, values, driven, keyAt, editable, onEdit, tr }: {
  object: SceneObject; values: Record<string, unknown>; driven: DetailsProps['driven']; keyAt: DetailsProps['keyAt']; editable: boolean; onEdit(p: TransformPatch): void; tr: T
}) {
  const position = (values.position ?? object.position ?? [0, 0, 0]) as Vec3
  const rotation = (values.rotation ?? object.rotation ?? [0, 0, 0]) as Vec3
  const scale = (values.scale ?? object.scale ?? 1) as number | Vec3
  const row = (prop: 'position' | 'rotation' | 'scale', body: (mark: Mark, canEdit: boolean) => React.ReactNode) => {
    const mark: Mark = { driven: driven(TRANSFORM, prop) }
    return (
      <FieldRow key={prop} id={`${TRANSFORM}.${prop}`} label={fieldLabel(undefined, prop, [], tr)} mark={mark}
        keyMark={<KeyMark animatable on={keyAt(TRANSFORM, prop)} />}>
        {body(mark, editable && !mark.driven)}
      </FieldRow>
    )
  }
  return (
    <>
      {row('position', (mark, can) => <Vec3Field value={position} label={fieldLabel(undefined, 'position', [], tr)} step={0.1} mark={mark} {...(can ? { onCommit: v => onEdit({ position: v }) } : {})} />)}
      {row('rotation', (mark, can) => <Vec3Field value={rotation} label={fieldLabel(undefined, 'rotation', [], tr)} step={5} mark={mark} {...(can ? { onCommit: v => onEdit({ rotation: v }) } : {})} />)}
      {row('scale', (mark, can) => typeof scale === 'number'
        ? (can
          ? <NumInput value={scale} label={fieldLabel(undefined, 'scale', [], tr)} step={0.1} mark={mark} onCommit={n => { if (n !== 0) onEdit({ scale: n }) }} />
          : <ValueView kind="number" value={scale} label={fieldLabel(undefined, 'scale', [], tr)} mark={mark} />)
        : <Vec3Field value={scale} label={fieldLabel(undefined, 'scale', [], tr)} step={0.1} mark={mark}
            {...(can ? { onCommit: v => { if (v.every(n => n !== 0)) onEdit({ scale: v }) } } : {})} />)}
    </>
  )
}

/* ───────────── a component's fields ───────────── */

function animatableKind(decl: ComponentDecl | undefined, field: string): ValueKind | undefined {
  if (!decl || decl.animatable === 'lookdev-path') return undefined
  return decl.animatable[field]
}
const canAnimate = (decl: ComponentDecl | undefined, field: string) => !!decl && (decl.animatable === 'lookdev-path' || field in decl.animatable)

/** The fields of a component that has a declaration with fields: the schema's in its order, then any others the value has. */
function GenericFields({ type, decl, value, now, base, driven, keyAt, tr, decls }: {
  type: string; decl: ComponentDecl; value: Record<string, unknown>; now: Record<string, unknown>; base?: Record<string, unknown>
  driven: DetailsProps['driven']; keyAt: DetailsProps['keyAt']; tr: T; decls: readonly ComponentDecl[]
}) {
  const props = decl.fields.properties ?? {}
  const skip = type === 'light' ? new Set(['id', 'position']) : new Set<string>()
  const names = [...Object.keys(props)]
  const extra = decl.fields.additionalProperties !== false
  if (extra) for (const k of [...Object.keys(base ?? {}), ...Object.keys(value), ...Object.keys(now)]) if (!names.includes(k)) names.push(k)
  return (
    <>
      {names.filter(n => !skip.has(n)).map(name => {
        const own = value[name]
        const v = now[name] !== undefined ? now[name] : own !== undefined ? own : base?.[name]
        const overridden = !!base && own !== undefined
        const mark: Mark = { driven: driven(type, name), overridden }
        const schema: FieldSchema | undefined = props[name] ?? (typeof decl.fields.additionalProperties === 'object' ? decl.fields.additionalProperties : undefined)
        const kind = fieldKind(schema, v, name, animatableKind(decl, name))
        const label = fieldLabel(type, name, decls, tr)
        return (
          <FieldRow key={name} id={`${type}.${name}`} label={label} mark={mark}
            keyMark={<KeyMark animatable={canAnimate(decl, name)} on={keyAt(type, name)} />}
            note={overridden && base?.[name] !== undefined ? tr('ws.baseValue', { value: shortValue(base[name]) }) : undefined}>
            <ValueView kind={kind} value={v} {...(schema ? { schema } : {})} label={label} mark={mark} />
          </FieldRow>
        )
      })}
    </>
  )
}

/** A look (`volume`): its base, then the look's values by group — the scene's changes with a blue line and the base value. */
function VolumeFields({ object, value, now, base, driven, keyAt, tr }: {
  object: SceneObject; value: Record<string, unknown>; now: Record<string, unknown>; base?: Record<string, unknown>
  driven: DetailsProps['driven']; keyAt: DetailsProps['keyAt']; tr: T
}) {
  const set = isRecord(value.set) ? value.set : {}
  const setNow = isRecord(now.set) ? now.set : {}
  const lookdev = (now.lookdev ?? value.lookdev) as string | undefined
  const onCamera = !!object.components?.camera
  const paths: string[] = [...Object.keys(base ?? {})]
  for (const p of [...Object.keys(set), ...Object.keys(setNow)]) if (!paths.includes(p)) paths.push(p)
  // grouped by LookDev's section (`lights`, `post`, …); a path in no section of LookDev's is a row of its own, as written
  const groups = new Map<string, string[]>()
  for (const p of paths) {
    const g = lookPathParts(p, tr)?.key ?? ''
    groups.set(g, [...(groups.get(g) ?? []), p])
  }
  const changed = Object.keys(set).length
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set(
    [...groups].filter(([, ps]) => ps.some(p => p in set || driven('volume', p))).map(([g]) => g)
  ))
  const toggle = (g: string) => setOpen(prev => { const n = new Set(prev); if (n.has(g)) n.delete(g); else n.add(g); return n })
  const row = (p: string, label: string) => {
    const overridden = p in set
    const v = setNow[p] !== undefined ? setNow[p] : overridden ? set[p] : base?.[p]
    const mark: Mark = { driven: driven('volume', p), overridden }
    return (
      <FieldRow key={p} id={`volume.${p}`} label={label} mark={mark}
        keyMark={<KeyMark animatable on={keyAt('volume', p)} />}
        note={overridden && base?.[p] !== undefined ? tr('ws.baseValue', { value: shortValue(base[p]) }) : undefined}>
        <ValueView kind={valueKind(v, p)} value={v} label={p} mark={mark} />
      </FieldRow>
    )
  }
  return (
    <>
      {onCamera && <p className="px-3 py-1 text-[11px] text-ink-2">{tr('ws.cameraLook')}</p>}
      <FieldRow id="volume.lookdev" label={tr('ws.f.lookdev')} mark={{}}>
        {lookdev !== undefined
          ? <ValueView kind="file" value={lookdev} label={tr('ws.f.lookdev')} mark={{}} />
          : <span className="truncate text-[11px] text-ink-2">{tr('ws.followGlobal')}</span>}
      </FieldRow>
      {[...groups].map(([g, ps]) => {
        // the timeline's words for the same paths (timeline-model.ts `lookPathParts`): 「分辨率 · 高」, or as written
        if (g === '' || groups.size === 1) return ps.map(p => row(p, lookPathLabel(p, tr)))
        const isOpen = open.has(g)
        const section = lookPathParts(ps[0]!, tr)?.section ?? g
        return (
          <div key={g} data-look-group={g} aria-expanded={isOpen}>
            <button type="button" onClick={() => toggle(g)} aria-expanded={isOpen}
              className="flex h-[26px] w-full items-center gap-1.5 px-3 text-left text-xs font-medium text-ink-1 hover:bg-fill-hover">
              <WsIcon name={isOpen ? 'chevron-down' : 'chevron-right'} size={11} className="text-ink-3" />
              <span data-look-section className="truncate">{section}</span>
              <span className="text-[10.5px] font-normal text-ink-3 tabular-nums">{ps.length}</span>
              {ps.some(p => p in set) && <i className="size-1.5 rounded-full bg-accent-fill" />}
            </button>
            {isOpen && ps.map(p => row(p, lookPathParts(p, tr)?.field ?? p))}
          </div>
        )
      })}
      <p className="px-3 pt-1 pb-0.5 text-[11px] text-ink-3">{tr('ws.lookChanged', { n: changed })}</p>
    </>
  )
}

/* ───────────── the panel ───────────── */

/** A plugin's inspector that throws is replaced by a line saying so; the rest of the details stay. */
class InspectorBoundary extends React.Component<{ failed: React.ReactNode; children: React.ReactNode }, { error: boolean }> {
  override state = { error: false }
  static getDerivedStateFromError(): { error: boolean } { return { error: true } }
  override render(): React.ReactNode { return this.state.error ? this.props.failed : this.props.children }
}

export function Details({ path, object, decls, views, values, driven, keyAt, lookBase, editable, onEditTransform }: DetailsProps) {
  const tr = useT()
  const [folded, setFolded] = React.useState<ReadonlySet<string>>(() => new Set())
  const toggle = (k: string) => setFolded(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n })

  if (!path || !object) {
    return (
      <section data-scene-details className="flex min-h-0 flex-col text-ink-1">
        <header className="flex h-8 shrink-0 items-center border-b border-line-hairline px-3"><h3 className="text-xs font-semibold">{tr('ws.details')}</h3></header>
        <p className="px-3 py-3 text-xs text-ink-3">{tr('ws.pickOne')}</p>
      </section>
    )
  }

  const tv = values[TRANSFORM] ?? {}
  const visible = (tv.visible ?? object.visible ?? true) !== false
  const visibleDriven = driven(TRANSFORM, 'visible')
  const comps = object.components ?? {}
  const lookOn = comps.volume ? 'volume' : comps.light ? 'light' : null
  const transformValue = { position: tv.position ?? object.position ?? [0, 0, 0], rotation: tv.rotation ?? object.rotation ?? [0, 0, 0], scale: tv.scale ?? object.scale ?? 1, visible }

  return (
    <section data-scene-details data-path={path} className="flex min-h-0 flex-col text-ink-1">
      <header className="flex h-8 shrink-0 items-center border-b border-line-hairline px-3"><h3 className="text-xs font-semibold">{tr('ws.details')}</h3></header>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-width:thin]">
        <div className="grid gap-1.5 border-b border-line-hairline px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span data-field={`${TRANSFORM}.visible`} data-driven={visibleDriven || undefined} className={cn('grid place-items-center rounded-xs', visibleDriven && 'bg-accent-soft p-0.5')}>
              <Checkbox checked={visible} disabled={!editable.transform || visibleDriven} aria-label={tr('ws.visible')} title={visibleDriven ? tr('ws.driven') : tr('ws.visible')}
                onCheckedChange={v => onEditTransform({ visible: v === true })} />
            </span>
            <WsIcon name={objectIcon(object, decls)} size={14} className="shrink-0 text-ink-2" />
            <span data-name className="flex h-7 min-w-0 flex-1 items-center truncate rounded-sm bg-fill-rest px-2 text-[13px] font-semibold shadow-[inset_0_0_0_1px_var(--line-control)]" title={object.name}>{object.name}</span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-ink-3">
            <span className="min-w-0 truncate font-mono">{tr('ws.path')} {path}</span>
            {object.tags && object.tags.length > 0 && (
              <span className="flex flex-wrap items-center gap-1" aria-label={tr('ws.tags')}>
                <span>{tr('ws.tags')}</span>
                {object.tags.map(tag => <span key={tag} data-tag className="rounded-full bg-fill-rest px-1.5 leading-4 text-ink-2">{tag}</span>)}
              </span>
            )}
          </div>
        </div>

        <Section type={TRANSFORM} title={tr('ws.transform')} icon="move-3d" plugin={tr('ws.ownTransform')} open={!folded.has(TRANSFORM)} onToggle={() => toggle(TRANSFORM)}
          value={transformValue} revert={false}>
          <TransformFields object={object} values={tv} driven={driven} keyAt={keyAt} editable={editable.transform} onEdit={onEditTransform} tr={tr} />
        </Section>

        {Object.entries(comps).map(([type, raw]) => {
          const value = isRecord(raw) ? raw : {}
          const now = values[type] ?? {}
          const decl = declOf(decls, type)
          const title = componentLabel(type, decls, tr)
          const base = lookOn === type ? lookBase : undefined
          const hasFields = !!decl && (!!decl.fields.properties || typeof decl.fields.additionalProperties === 'object' || decl.fields.additionalProperties === true)
          const current = type === 'volume' ? { ...value, ...now } : { ...base, ...value, ...now }
          const Inspector = views?.get(type)?.Inspector
          return (
            <Section key={type} type={type} title={title} icon={declIcon(decl?.icon ?? 'puzzle')} {...(COMPONENT_COLOURS[type] ? { colour: COMPONENT_COLOURS[type] } : {})}
              plugin={decl?.plugin ?? type} open={!folded.has(type)} onToggle={() => toggle(type)} value={current}
              revert={type === 'volume' || (type === 'light' && !!base)}>
              {Inspector
                ? (
                  <div data-inspector={type} className="px-3 py-1">
                    <InspectorBoundary key={`${path}\u0000${type}`} failed={<p data-inspector-failed className="text-[11px] text-danger-ink">{tr('ws.inspectorFailed')}</p>}>
                      <Inspector type={type} path={path} values={current} driven={f => driven(type, f)} keyAt={f => keyAt(type, f)} />
                    </InspectorBoundary>
                  </div>
                )
                : type === 'volume'
                ? <VolumeFields key={path} object={object} value={value} now={now} {...(base ? { base } : {})} driven={driven} keyAt={keyAt} tr={tr} />
                : decl && hasFields
                  ? <GenericFields type={type} decl={decl} value={value} now={now} {...(base ? { base } : {})} driven={driven} keyAt={keyAt} tr={tr} decls={decls} />
                  : (
                    <div className="grid gap-1 px-3 py-1">
                      {!decl && <p className="text-[11px] text-ink-3">{tr('ws.undeclared')}</p>}
                      <pre data-raw className="overflow-x-auto rounded-xs bg-fill-rest px-1.5 py-1 font-mono text-[10.5px] leading-4">{JSON.stringify(raw ?? {}, null, 2)}</pre>
                    </div>
                  )}
            </Section>
          )
        })}

        <div className="p-2.5">
          <button type="button" disabled title={tr('ws.phase2')}
            className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-line-control text-[11.5px] text-ink-3">
            <WsIcon name="puzzle" size={12} />{tr('ws.addComponent')}
            <span className="rounded-full bg-fill-rest px-1.5 text-[10px] leading-4">{tr('ws.phase2')}</span>
          </button>
        </div>
      </div>
    </section>
  )
}
