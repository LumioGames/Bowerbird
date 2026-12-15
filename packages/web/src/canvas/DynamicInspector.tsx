/**
 * Dynamic Right Inspector for the Unified Lineage Creation Canvas (ADR-108).
 * Queries `GET /api/v1/libraries/:lib/creators/:id/schema` with active model & connected inputs so controls
 * strictly match real model API capabilities:
 * - OpenAI gpt-image-2.6-sunburst / gpt-image-2.6-flare: quality (auto..max), complexity, size (+ custom WxH
 *   validation), background, outputFormat (+ conditional compression/gif frames), @图1/@图2 prompt pills.
 *   NO input_fidelity, NO role dropdown, NO CFG/Seed/weights!
 * - OpenAI gpt-image-1.5: quality (auto..high), inputFidelity (high/low when editing), NO complexity.
 * - Diffusion (flux / sdxl): CFG, Seed, negativePrompt, per-edge IP-Adapter/ControlNet weight sliders.
 * - Tripo3D: topology, maxTriangles, retopo, pbrBake, autoRig.
 */
import * as React from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import type { CreatorInfo, DynamicParamSchema } from '@bowerbird/schema'
import { Button, Switch } from '@bowerbird/plugin-sdk/web'
import { t, useLocale } from '../lib/i18n'
import { libPath } from '../shell/runtime'
import { creatorInputName, enumLabel, pluginSchema, pluginText } from '../plugins/text'
import { Icon, kindIcon } from '../components/Icon'
import { versionLabel, connectedInputs, creatorSchemaQuery, currentRound, formDeclares, formParams, formQueryFor, validateCustomSize, type CanvasEdge, type CanvasNode, type FormQuery } from './types'

interface SchemaPropDef {
  type?: string
  title?: string
  description?: string
  enum?: unknown[]
  enumNames?: string[]
  'x-enumNames'?: string[]
  default?: unknown
  minimum?: number
  maximum?: number
  step?: number
  'x-widget'?: string
  'x-placeholder'?: string
}

/** Keep local editing available while the dynamic form loads. The creator owns the fallback fields too. */
export function fallbackSchemaFor(node: Pick<CanvasNode, 'kind' | 'params'>, schema: CreatorInfo['params'] = {}): DynamicParamSchema {
  if (node.kind !== 'image') return { schema, refControlMode: 'none', editMaskMode: 'none' }
  const model = String(node.params?.model ?? (schema.properties as Record<string, SchemaPropDef> | undefined)?.model?.default ?? '')
  const diffusion = /flux|sdxl|sd3|diffusion/i.test(model)
  return {
    schema,
    refControlMode: diffusion ? 'adapter-weight' : 'prompt-ref',
    // Nano Banana 3 takes a mask (ADR-110); the other Gemini / Imagen models have no local edit.
    editMaskMode: diffusion ? 'mask-denoise' : /^(gpt-image-1\.5|gemini-nano-banana-3)$/i.test(model) ? 'alpha-mask' : /gemini|imagen/i.test(model) ? 'none' : 'markup-png'
  }
}

export function DynamicInspector({
  generateButton,
  lib,
  node,
  nodes,
  edges,
  creators,
  noCreators,
  running,
  onUpdateNode,
  onDeleteNode,
  onDuplicateNode,
  onRemoveEdge,
  onUpdateEdge,
  onHoverEdge,
  onGenerate,
  onOpenLocalEdit,
  onPickCandidate,
  onOpenSettings
}: {
  generateButton: React.Ref<HTMLButtonElement>
  lib: string
  node: CanvasNode | null
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  creators: CreatorInfo[]
  noCreators: boolean
  running: boolean
  onUpdateNode: (id: string, patch: Partial<CanvasNode>) => void
  onDeleteNode: (id: string) => void
  onDuplicateNode: (id: string) => void
  onRemoveEdge: (edgeId: string) => void
  onUpdateEdge: (edgeId: string, patch: Partial<CanvasEdge>) => void
  onHoverEdge: (edgeId: string | null) => void
  onGenerate: (node: CanvasNode, effectiveSchema: DynamicParamSchema) => void
  onOpenLocalEdit: (node: CanvasNode, editMaskMode: DynamicParamSchema['editMaskMode']) => void
  onPickCandidate: (node: CanvasNode, candidateId: string) => void
  onOpenSettings: (pluginId?: string) => void
}) {
  const locale = useLocale()
  const promptRef = React.useRef<HTMLTextAreaElement | null>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const activeRound = node && currentRound(node)
  React.useLayoutEffect(() => {
    if (activeRound?.candidates.length && scrollRef.current) scrollRef.current.scrollTop = 0
  }, [node?.id, activeRound?.id, activeRound?.candidates.length])

  const { creatorId: activeCreatorId, creator, inputs } = React.useMemo(
    () => connectedInputs(node, nodes, edges, creators), [node, nodes, edges, creators])
  const fileInputs = inputs.filter(u => u.source.kind !== 'prompt').map(u => ({
    ...u, name: creator && u.input?.displayName ? creatorInputName(creator.pluginId, u.input, locale) : undefined
  }))
  const imageInputs = fileInputs.filter(u => u.kind === 'image')
  const otherInputs = fileInputs.filter(u => u.kind !== 'image')
  const promptInputs = inputs.filter(u => u.source.kind === 'prompt')
  const pluginId = creator?.pluginId ?? node?.creatorId?.split(':')[0]
  const currentParams = node?.params ?? {}
  const formQuery = React.useMemo<FormQuery>(
    () => node ? formQueryFor(node, inputs) : { model: '', inputKinds: [], inputCount: 0 },
    [node, inputs])

  const schemaQuery = useQuery({
    ...creatorSchemaQuery(lib, activeCreatorId, formQuery),
    enabled: Boolean(lib && node && node.kind !== 'prompt' && creator)
  })

  const dynSchema = React.useMemo<DynamicParamSchema>(() => {
    const form = schemaQuery.data ?? (node ? fallbackSchemaFor(node, creator?.params) : { schema: {} })
    return { ...form, schema: pluginSchema(pluginId, form.schema, locale) }
  }, [schemaQuery.data, node, creator, pluginId, locale])

  const pluginHint = noCreators && (
    <div className="shrink-0 bg-accent-soft px-3 py-2 text-[12px] text-ink-2">
      <p className="m-0">{t('canvas.noCreators')}</p>
      <Link className="text-accent-ink hover:underline" to={libPath(lib, '/settings/plugins')}>{t('canvas.enablePlugin')}</Link>
    </div>
  )
  if (!node) {
    return (
      <aside className="bb-cv-inspector" data-testid="canvas-inspector">
        {pluginHint || <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-ink-3">
          <Icon name="sliders-horizontal" size={20} />
          <p className="m-0 text-[12px]">{t('canvas.selectNodeHint')}</p>
        </div>}
      </aside>
    )
  }

  const setParam = (key: string, value: unknown) => {
    const next = { ...currentParams, [key]: value }
    if (key === 'model' && value === 'gpt-image-1.5') {
      if (next.size === 'custom') next.size = '1024x1024'
      if (next.outputFormat === 'gif') next.outputFormat = 'png'
      if (['xhigh', 'max'].includes(String(next.quality))) next.quality = 'high'
    }
    // When switching to transparent background on JPEG, gently default to PNG
    if (key === 'background' && value === 'transparent' && next.outputFormat === 'jpeg') {
      next.outputFormat = 'png'
    }
    onUpdateNode(node.id, { params: next })
  }

  const insertToken = (token: string) => {
    const ta = promptRef.current
    const cur = node.prompt ?? ''
    if (!ta) {
      onUpdateNode(node.id, { prompt: cur ? `${cur} ${token}` : token })
      return
    }
    const start = ta.selectionStart ?? cur.length
    const end = ta.selectionEnd ?? cur.length
    const next = `${cur.slice(0, start)}${token} ${cur.slice(end)}`
    onUpdateNode(node.id, { prompt: next })
    requestAnimationFrame(() => {
      ta.focus()
      const pos = start + token.length + 1
      ta.setSelectionRange(pos, pos)
    })
  }

  const schemaProps = ((dynSchema.schema as { properties?: Record<string, SchemaPropDef> })?.properties ?? {})
  // What another model's form left on the node is not this form's: it shows nothing and blocks nothing (ADR-112).
  // The follow-up controls below go by the same rule: a size of `custom` means nothing to a form without `customSize`.
  const shownParams = formParams(currentParams, schemaQuery.data)
  const declares = (key: string) => formDeclares(schemaQuery.data, key)
  const sizeVal = String(shownParams.size ?? schemaProps.size?.default ?? '1024x1024')
  const outputFormatVal = String(shownParams.outputFormat ?? schemaProps.outputFormat?.default ?? 'png')
  const showCustomSize = sizeVal === 'custom' && declares('customSize')
  const showCompression = (outputFormatVal === 'jpeg' || outputFormatVal === 'webp') && declares('outputCompression')
  const showGifFrames = outputFormatVal === 'gif' && declares('frameCount')
  const customSizeVal = String(shownParams.customSize ?? schemaProps.customSize?.default ?? '')
  const customSizeErr = showCustomSize ? validateCustomSize(customSizeVal, outputFormatVal) : null
  const backgroundVal = String(shownParams.background ?? schemaProps.background?.default ?? 'auto')
  const bgFormatConflict = backgroundVal === 'transparent' && outputFormatVal !== 'png' && outputFormatVal !== 'webp'

  // Prompt node simplified inspector
  if (node.kind === 'prompt') {
    return (
      <aside className="bb-cv-inspector" data-testid="canvas-inspector">
        {pluginHint}
        <div className="flex items-center gap-1.5 border-b border-line-hairline px-3 py-2.5">
          <Icon name="type" size={16} className="text-ink-2" />
          <input
            aria-label={t('canvas.nodeName')}
            className="min-w-0 flex-1 bg-transparent text-[13px] font-semibold text-ink-1 outline-none"
            value={node.title}
            onChange={e => onUpdateNode(node.id, { title: e.target.value })}
          />
          <Button variant="ghost" size="icon-sm" title={t('canvas.duplicateHint')} aria-label={t('canvas.duplicate')} onClick={() => onDuplicateNode(node.id)}><Icon name="copy" size={12} /></Button>
          <Button variant="ghost" size="icon-sm" title={t('canvas.deleteHint')} aria-label={t('canvas.delete')} onClick={() => onDeleteNode(node.id)}><Icon name="trash-2" size={12} /></Button>
        </div>
        <div className="bb-cv-inspector-scroll">
          <div>
            <div className="bb-cv-field-label"><span>{t('canvas.promptText')}</span></div>
            <textarea
              ref={promptRef}
              className="bb-cv-textarea min-h-[160px]"
              placeholder={t('canvas.promptPlaceholder')}
              value={node.prompt ?? ''}
              onChange={e => onUpdateNode(node.id, { prompt: e.target.value })}
            />
          </div>
          <p className="m-0 text-[11px] leading-relaxed text-ink-3">
            {t('canvas.promptConnection')}
          </p>
        </div>
      </aside>
    )
  }

  // Filter schema fields handled explicitly in dedicated blocks
  const skipKeys = new Set(['prompt', 'customSize', 'outputCompression', 'frameCount', 'frameDurationMs', 'compositeOutsideMask', 'markupPngBase64', 'maskPngBase64'])

  return (
    <aside className="bb-cv-inspector" data-testid="canvas-inspector">
      {pluginHint}
      {/* Node Header */}
      <div className="flex items-center gap-1.5 border-b border-line-hairline px-3 py-2.5">
        <Icon name={kindIcon(node.format ?? node.kind)} size={16} className="text-ink-2" />
        <input
          aria-label={t('canvas.nodeName')}
          className="min-w-0 flex-1 bg-transparent text-[13px] font-semibold text-ink-1 outline-none"
          value={node.title}
          onChange={e => onUpdateNode(node.id, { title: e.target.value })}
        />
        {dynSchema.endpointLabel && (
          <span className="rounded bg-fill-rest px-1.5 py-0.5 font-mono text-[10px] text-ink-2" data-testid="inspector-endpoint">
            {pluginText(pluginId, dynSchema.endpointLabel)}
          </span>
        )}
        <Button variant="ghost" size="icon-sm" title={t('canvas.duplicateHint')} aria-label={t('canvas.duplicate')} onClick={() => onDuplicateNode(node.id)}><Icon name="copy" size={12} /></Button>
        <Button variant="ghost" size="icon-sm" title={t('canvas.deleteHint')} aria-label={t('canvas.delete')} onClick={() => onDeleteNode(node.id)}><Icon name="trash-2" size={12} /></Button>
      </div>

      <div ref={scrollRef} className="bb-cv-inspector-scroll">
        {/* Generation Round History Switcher (R1 | R2 | ...) */}
        {node.rounds && node.rounds.length > 0 && (
          <div className="border-b border-line-hairline pb-2.5">
            <div className="bb-cv-field-label">
              <span>{t('canvas.rounds')}</span>
              <span className="font-normal text-ink-3">{t('canvas.roundCount', { count: node.rounds.length })}</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {node.rounds.map((r, idx) => (
                <button
                  key={r.id}
                  type="button"
                  className={`bb-cv-seg-btn ${idx === (node.activeRoundIndex ?? node.rounds!.length - 1) ? 'bb-cv-seg-btn--active' : ''}`}
                  onClick={() => onUpdateNode(node.id, { activeRoundIndex: idx })}
                >
                  {t('canvas.roundLabel', { label: r.label, count: r.candidates.length })}
                </button>
              ))}
            </div>
            {activeRound && activeRound.candidates.length > 0 && (
              <div className="mt-2 flex flex-col gap-1.5">
                {activeRound.candidates.map((cand, idx) => {
                  const picked = cand.picked
                  return (
                    <div key={cand.id} className="flex items-center gap-2 rounded-md border border-line-hairline bg-surface-well/50 p-1.5 text-[11px]">
                      {node.kind === 'image'
                        ? <img src={cand.url} alt={pluginText(activeRound.pluginId ?? pluginId, cand.name)} className="size-9 rounded object-cover" />
                        : <span className="grid size-9 place-items-center rounded bg-surface-panel font-mono text-[10px]">#{idx + 1}</span>}
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-ink-1">{t('canvas.candidate', { n: idx + 1 })} {!picked && versionLabel(cand)}</div>
                        <div className="truncate text-[10px] text-ink-3">
                          {cand.meta?.width && cand.meta?.height ? `${cand.meta.width}×${cand.meta.height}` : pluginText(activeRound.pluginId ?? pluginId, cand.name)}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={picked ? 'primary' : 'ghost'}
                        disabled={Boolean(picked)}
                        onClick={() => onPickCandidate(node, cand.id)}
                      >
                        {picked ? (versionLabel(cand) ?? t('canvas.picked')) : t('ql.pick')}
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {node.kind === 'unknown' && <p role="status">{t('canvas.unsupportedKind')}</p>}
        {/* Creator selector if multiple creators exist for this media kind */}
        {creators.length > 1 && (
          <div>
            <div className="bb-cv-field-label">
              <span>{t('canvas.engine')}</span>
              <button type="button" className="text-[11px] font-normal text-accent-ink hover:underline" onClick={() => onOpenSettings(pluginId)}>
                {t('canvas.configureGateway')}
              </button>
            </div>
            <select
              className="bb-cv-select"
              aria-label={t('canvas.engine')}
              value={activeCreatorId}
              onChange={e => onUpdateNode(node.id, { creatorId: e.target.value })}
            >
              {creators.map(c => <option key={c.id} value={c.id}>
                {t('canvas.engineName', { plugin: pluginText(c.pluginId, c.pluginName), creator: pluginText(c.pluginId, c.displayName) })}
              </option>)}
            </select>
          </div>
        )}

        {/* Connected upstream references (@图1/@图2 for OpenAI/Gemini vs Weight sliders for Diffusion) */}
        {imageInputs.length > 0 && (
          <div data-testid="inspector-refs">
            <div className="bb-cv-field-label">
              <span>{t('canvas.references', { count: imageInputs.length })}</span>
              <span className="font-normal text-ink-3">
                {dynSchema.refControlMode === 'adapter-weight' ? t('canvas.weights') : t('canvas.insertReference')}
              </span>
            </div>
            {dynSchema.refControlMode === 'adapter-weight' ? (
              <div className="flex flex-col gap-2">
                {imageInputs.map(({ edge, source, name }, idx) => (
                  <div
                    key={edge.id}
                    className="rounded-lg border border-line-hairline bg-surface-well/60 p-2"
                    onMouseEnter={() => onHoverEdge(edge.id)}
                    onMouseLeave={() => onHoverEdge(null)}
                  >
                    <div className="mb-1 flex items-center gap-1.5 text-[11px]">
                      <span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-accent-ink">{t('canvas.imageToken', { n: idx + 1 })}</span>
                      <span className="min-w-0 flex-1 truncate text-ink-1" title={source.title}>
                        {name && <span className="block truncate text-ink-2" title={name}>{name}</span>}
                        {source.title}
                      </span>
                      <select
                        className="rounded bg-fill-rest px-1 py-0.5 text-[10px] text-ink-2 outline-none"
                        value={edge.adapter ?? 'ip-adapter'}
                        aria-label={t('canvas.adapter', { n: idx + 1 })}
                        onChange={e => onUpdateEdge(edge.id, { adapter: e.target.value as 'ip-adapter' | 'controlnet' })}
                      >
                        <option value="ip-adapter">IP-Adapter</option>
                        <option value="controlnet">ControlNet</option>
                      </select>
                      <button type="button" className="text-ink-3 hover:text-ink-1" title={t('canvas.disconnect')} onClick={() => onRemoveEdge(edge.id)}>
                        <Icon name="x" size={12} />
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={edge.weight ?? 0.75}
                        aria-label={t('canvas.weight', { n: idx + 1 })}
                        onChange={e => onUpdateEdge(edge.id, { weight: Number(e.target.value) })}
                        className="flex-1 accent-[var(--accent-fill)]"
                      />
                      <span className="w-8 text-right font-mono text-[11px] text-ink-2">{(edge.weight ?? 0.75).toFixed(2)}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {imageInputs.map(({ edge, source, name }, idx) => (
                  <span
                    key={edge.id}
                    className="bb-cv-ref-chip max-w-full"
                    onMouseEnter={() => onHoverEdge(edge.id)}
                    onMouseLeave={() => onHoverEdge(null)}
                  >
                    <button type="button" className="inline-flex min-w-0 items-center gap-1 bg-transparent p-0 text-inherit" onClick={() => insertToken(t('canvas.imageToken', { n: idx + 1 }))}>
                      <span className="font-mono font-semibold text-accent-ink">{t('canvas.imageToken', { n: idx + 1 })}</span>
                      {name && <span className="max-w-24 truncate text-ink-2" title={name}>{name}</span>}
                      <span className="min-w-0 max-w-[110px] truncate" title={source.title}>{source.title}</span>
                    </button>
                    <button type="button" className="text-ink-3 hover:text-ink-1" aria-label={t('canvas.disconnectNamed', { name: source.title })} onClick={() => onRemoveEdge(edge.id)}>
                      <Icon name="x" size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {otherInputs.length > 0 && (
          <div>
            <div className="bb-cv-field-label">{t('rec.inputs')}</div>
            {otherInputs.map(({ edge, source, name }) => (
              <div key={edge.id} className="flex items-center gap-2 text-[11px]" onMouseEnter={() => onHoverEdge(edge.id)} onMouseLeave={() => onHoverEdge(null)}>
                {name && <span className="max-w-24 truncate text-ink-2" title={name}>{name}</span>}
                <span className="min-w-0 flex-1 truncate" title={source.title}>{source.title}</span>
                <button type="button" aria-label={t('canvas.disconnectNamed', { name: source.title })} onClick={() => onRemoveEdge(edge.id)}>
                  <Icon name="x" size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Prompt editor */}
        <div>
          <div className="bb-cv-field-label">
            <span>{schemaProps.prompt?.title ?? t('rel.prompt')}</span>
            {promptInputs.length > 0 && <span className="font-normal text-ink-3">{t('canvas.mergedPrompts', { count: promptInputs.length })}</span>}
          </div>
          <textarea
            ref={promptRef}
            aria-label={t('canvas.generationPrompt')}
            className="bb-cv-textarea"
            placeholder={schemaProps.prompt?.['x-placeholder'] ?? (imageInputs.length > 0
              ? t('canvas.referencePlaceholder')
              : t('canvas.generationPlaceholder'))}
            value={node.prompt ?? ''}
            onChange={e => onUpdateNode(node.id, { prompt: e.target.value })}
          />
          {node.localEdit && (
            <div className="mt-1.5 flex items-center gap-1.5 rounded-md bg-accent-soft px-2 py-1 text-[11px] text-accent-ink">
              <Icon name="edit" size={12} />
              <span className="flex-1 truncate">{node.localEdit.mode === 'markup' ? t('canvas.attachedMarkup') : t('canvas.attachedMask')}</span>
              <button type="button" className="hover:underline" onClick={() => onUpdateNode(node.id, { localEdit: undefined })}>{t('canvas.removeEdit')}</button>
            </div>
          )}
        </div>

        {/* Dynamic Model Schema Controls */}
        {Object.entries(schemaProps).map(([key, prop]) => {
          if (skipKeys.has(key)) return null
          const title = prop.title ?? key
          const val = currentParams[key] ?? (key === 'negativePrompt' && typeof prop.default === 'string'
            ? pluginText(pluginId, prop.default) : prop.default)

          if (prop.type === 'boolean') {
            return (
              <div key={key} className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-ink-1">{title}</span>
                <Switch checked={Boolean(val)} onCheckedChange={v => setParam(key, v)} aria-label={title} />
              </div>
            )
          }

          if (prop.enum && prop['x-widget'] === 'segmented') {
            return (
              <div key={key}>
                <div className="bb-cv-field-label"><span>{title}</span></div>
                <div className="bb-cv-seg" role="radiogroup" aria-label={title}>
                  {prop.enum.map((opt, idx) => (
                    <button
                      key={String(opt)}
                      type="button"
                      role="radio"
                      aria-checked={String(val) === String(opt)}
                      className={`bb-cv-seg-btn ${String(val) === String(opt) ? 'bb-cv-seg-btn--active' : ''}`}
                      onClick={() => setParam(key, opt)}
                    >
                      {enumLabel(prop, opt, idx)}
                    </button>
                  ))}
                </div>
              </div>
            )
          }

          if (prop.enum) {
            return (
              <div key={key}>
                <div className="bb-cv-field-label"><span>{title}</span></div>
                <select
                  className="bb-cv-select"
                  aria-label={title}
                  value={val == null ? '' : String(val)}
                  onChange={e => {
                    const matched = prop.enum!.find(o => String(o) === e.target.value)
                    setParam(key, matched ?? e.target.value)
                  }}
                >
                  {prop.enum.map((opt, idx) => (
                    <option key={String(opt)} value={String(opt)}>{enumLabel(prop, opt, idx)}</option>
                  ))}
                </select>
              </div>
            )
          }

          if (prop['x-widget'] === 'textarea') {
            return (
              <div key={key}>
                <div className="bb-cv-field-label"><span>{title}</span></div>
                <textarea
                  className="bb-cv-textarea min-h-[60px]"
                  aria-label={title}
                  placeholder={prop['x-placeholder'] ?? prop.description ?? ''}
                  value={val == null ? '' : String(val)}
                  onChange={e => setParam(key, e.target.value)}
                />
              </div>
            )
          }

          if (prop.type === 'number' || prop.type === 'integer') {
            return (
              <div key={key}>
                <div className="bb-cv-field-label">
                  <span>{title}</span>
                  {val != null && val !== '' && <span className="font-mono text-[11px] text-ink-3">{String(val)}</span>}
                </div>
                <input
                  type="number"
                  className="bb-cv-input font-mono"
                  aria-label={title}
                  min={prop.minimum}
                  max={prop.maximum}
                  step={prop.step ?? (prop.type === 'integer' ? 1 : 0.1)}
                  placeholder={prop['x-placeholder'] ?? prop.description ?? ''}
                  value={val == null ? '' : String(val)}
                  onChange={e => {
                    const raw = e.target.value.trim()
                    setParam(key, raw === '' ? undefined : Number(raw))
                  }}
                />
              </div>
            )
          }

          return (
            <div key={key}>
              <div className="bb-cv-field-label"><span>{title}</span></div>
              <input
                type="text"
                className="bb-cv-input"
                aria-label={title}
                placeholder={prop['x-placeholder'] ?? prop.description ?? ''}
                value={val == null ? '' : String(val)}
                onChange={e => setParam(key, e.target.value)}
              />
            </div>
          )
        })}

        {/* Conditional Custom Size (gpt-image-2.6 WxH rules) */}
        {showCustomSize && (
          <div>
            <div className="bb-cv-field-label"><span>{schemaProps.customSize?.title ?? t('canvas.customDimensions')}</span></div>
            <input
              type="text"
              className="bb-cv-input font-mono"
              aria-label={schemaProps.customSize?.title ?? t('canvas.customSize')}
              placeholder={schemaProps.customSize?.['x-placeholder'] ?? t('canvas.customSizePlaceholder')}
              value={customSizeVal}
              onChange={e => setParam('customSize', e.target.value)}
            />
            {customSizeErr && <p className="m-0 mt-1 text-[11px] text-danger-ink" role="alert">{customSizeErr}</p>}
          </div>
        )}

        {/* Transparent background format warning */}
        {bgFormatConflict && (
          <p className="m-0 rounded-md bg-warning-soft px-2 py-1.5 text-[11px] text-warning-ink">
            {t('canvas.transparentFormat')}
          </p>
        )}

        {/* Conditional output_compression for JPEG / WebP */}
        {showCompression && (
          <div>
            <div className="bb-cv-field-label">
              <span>{schemaProps.outputCompression?.title ?? t('canvas.compressionLabel')}</span>
              <span className="font-mono text-[11px] text-ink-3">{String(shownParams.outputCompression ?? schemaProps.outputCompression?.default ?? '')}</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={String(shownParams.outputCompression ?? schemaProps.outputCompression?.default ?? '')}
              aria-label={schemaProps.outputCompression?.title ?? t('canvas.compression')}
              onChange={e => setParam('outputCompression', Number(e.target.value))}
              className="w-full accent-[var(--accent-fill)]"
            />
          </div>
        )}

        {/* Conditional GIF frame controls */}
        {showGifFrames && (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="bb-cv-field-label"><span>{schemaProps.frameCount?.title ?? t('canvas.frames')}</span></div>
              <input
                type="number"
                className="bb-cv-input font-mono"
                min={2}
                max={16}
                value={String(shownParams.frameCount ?? schemaProps.frameCount?.default ?? '')}
                onChange={e => setParam('frameCount', Number(e.target.value))}
              />
            </div>
            <div>
              <div className="bb-cv-field-label"><span>{schemaProps.frameDurationMs?.title ?? t('canvas.frameInterval')}</span></div>
              <input
                type="number"
                className="bb-cv-input font-mono"
                min={20}
                max={2000}
                step={10}
                value={String(shownParams.frameDurationMs ?? schemaProps.frameDurationMs?.default ?? '')}
                onChange={e => setParam('frameDurationMs', Number(e.target.value))}
              />
            </div>
          </div>
        )}
      </div>

      {/* Bottom Action Footer */}
      <div className="flex flex-col gap-2 border-t border-line-hairline bg-surface-panel p-3">
        {node.jobStatus === 'failed' && node.jobMessage && (
          <p className="m-0 rounded-md bg-danger-soft px-2 py-1 text-[11px] text-danger-ink">{pluginText(node.jobPluginId ?? pluginId, node.jobMessage)}</p>
        )}
        <div className="flex items-center gap-2">
          {creator && (node.format ?? node.kind) === 'image' && (node.assetId || node.imageUrl || activeRound?.candidates[0]?.url) && dynSchema.editMaskMode !== 'none' && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onOpenLocalEdit(node, dynSchema.editMaskMode)}
            >
              <Icon name="edit" size={12} />{t('canvas.localEdit')}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            className="flex-1"
            ref={generateButton}
            title={t('canvas.generateShortcut')}
            disabled={running || !creator || Boolean(customSizeErr) || bgFormatConflict}
            onClick={() => onGenerate(node, dynSchema)}
          >
            <Icon name={running ? 'loader' : 'sparkles'} size={12} className={running ? 'bb-spin' : undefined} />
            {running ? t('canvas.generating') : node.rounds?.length ? t('canvas.generateAgain') : t('canvas.generate')}
          </Button>
        </div>
      </div>
    </aside>
  )
}
