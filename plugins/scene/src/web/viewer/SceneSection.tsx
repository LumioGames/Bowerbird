/**
 * 「场景成员」section in the viewer panel for `*.scene.json` assets: list members, toggle visibility,
 * select one to attach the 3D TransformControls gizmo (translate / rotate / scale), edit numeric
 * position / rotation / scale in the scene's coordinates, and save changes back to the `*.scene.json`.
 */
import * as React from 'react'
import { Button, cn } from '@bowerbird/plugin-sdk/web'
import type { TransformControlsMode } from 'three/addons/controls/TransformControls.js'
import type { Vec3 } from '@bowerbird/three-kit/shared/lookdev/format'
import type { SceneItem } from '../../shared/scene/format'
import { Icon } from '@bowerbird/three-kit/web/icons'
import { Seg } from '@bowerbird/three-kit/web/viewer/ui'
import { useT } from '../i18n'

export interface SceneItemDraft {
  name: string
  file: string
  clip?: string
  position: Vec3
  rotation: Vec3
  scale: Vec3
  visible: boolean
}

export function itemsToDrafts(items: readonly SceneItem[]): SceneItemDraft[] {
  return items.map(it => ({
    name: it.name,
    file: it.file,
    ...(it.clip ? { clip: it.clip } : {}),
    position: [...it.position] as Vec3,
    rotation: [...it.rotation] as Vec3,
    scale: [...it.scale] as Vec3,
    visible: it.visible
  }))
}

function fmtNum(v: number): string {
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

function Vec3Row({ label, value, step, disallowZero, onChange }: {
  label: string
  value: Vec3
  step: number
  disallowZero?: boolean
  onChange(v: Vec3): void
}) {
  const axes = ['X', 'Y', 'Z'] as const
  return (
    <div className="grid grid-cols-[40px_1fr_1fr_1fr] items-center gap-1 text-[11px]">
      <span className="truncate text-ink-2">{label}</span>
      {axes.map((ax, i) => (
        <label key={ax} className="relative flex items-center">
          <span className="pointer-events-none absolute left-1 text-[9px] text-ink-3">{ax}</span>
          <input
            type="number"
            step={step}
            aria-label={`${label} ${ax}`}
            value={fmtNum(value[i]!)}
            onChange={e => {
              const n = Number(e.target.value)
              if (!Number.isFinite(n)) return
              if (disallowZero && n === 0) return
              const next: Vec3 = [value[0], value[1], value[2]]
              next[i] = n
              onChange(next)
            }}
            className="h-6 w-full min-w-0 rounded-xs border border-line-control bg-fill-rest pr-1 pl-3.5 font-mono text-[11px] text-ink-1 tabular-nums outline-none focus:border-accent-ring"
          />
        </label>
      ))}
    </div>
  )
}

export function SceneSection({ items, selected, mode, dirty, saving, onSelect, onMode, onChange, onSave, onRevert, notes }: {
  items: SceneItemDraft[]
  selected: number
  mode: TransformControlsMode
  dirty: boolean
  saving: boolean
  onSelect(index: number): void
  onMode(mode: TransformControlsMode): void
  onChange(index: number, patch: Partial<Pick<SceneItemDraft, 'position' | 'rotation' | 'scale' | 'visible'>>): void
  onSave(): void
  onRevert(): void
  /** Notes about the scene shown above its members (clips found in a paired file, scenes.md「动作」). */
  notes?: React.ReactNode
}) {
  const tr = useT()
  const active = selected >= 0 ? items[selected] ?? null : null

  return (
    <div className="grid gap-2">
      {notes}
      {items.length === 0 ? (
        <p className="text-xs text-ink-2">{tr('scene.empty')}</p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)]">
          {items.map((it, i) => {
            const sel = i === selected
            return (
              <div key={`${i}:${it.name}`}
                className={cn('-mx-1 flex min-h-[26px] cursor-pointer items-center gap-1.5 rounded-sm px-1 text-xs hover:bg-fill-rest', sel && 'bg-accent-soft')}
                onClick={() => onSelect(sel ? -1 : i)}>
                <button type="button"
                  aria-label={tr(it.visible ? 'hideName' : 'showName', { name: it.name })}
                  title={tr(it.visible ? 'hide' : 'show')}
                  onClick={e => { e.stopPropagation(); onChange(i, { visible: !it.visible }) }}
                  className="grid size-5 shrink-0 place-items-center rounded-xs text-ink-2 hover:bg-fill-hover hover:text-ink-1">
                  <Icon name={it.visible ? 'eye' : 'eye-off'} size={12} />
                </button>
                <span className={cn('min-w-0 truncate', !it.visible && 'text-ink-2 line-through')}>{it.name}</span>
                {it.clip && <small className="ml-auto shrink-0 truncate max-w-[80px] text-[10px] text-ink-2">{it.clip}</small>}
              </div>
            )
          })}
        </div>
      )}

      {active && (
        <div className="grid gap-1.5 rounded-md border border-line-hairline bg-fill-rest/40 p-2">
          <div className="flex items-center justify-between gap-1">
            <span className="min-w-0 truncate text-xs font-medium text-ink-1">{active.name}</span>
            <Seg<TransformControlsMode> size="sm" label={tr('secScene')} value={mode} onChange={onMode}
              items={[
                { value: 'translate', icon: 'move', title: tr('scene.translate') },
                { value: 'rotate', icon: 'rotate-3d', title: tr('scene.rotate') },
                { value: 'scale', icon: 'maximize-2', title: tr('scene.scale') }
              ]} />
          </div>
          <Vec3Row label={tr('scene.pos')} value={active.position} step={0.1} onChange={position => onChange(selected, { position })} />
          <Vec3Row label={tr('scene.rot')} value={active.rotation} step={5} onChange={rotation => onChange(selected, { rotation })} />
          <Vec3Row label={tr('scene.scl')} value={active.scale} step={0.1} disallowZero onChange={scale => onChange(selected, { scale })} />
        </div>
      )}

      {dirty && (
        <div className="flex items-center justify-end gap-1.5 pt-0.5">
          <Button size="xs" variant="outline" disabled={saving} onClick={onRevert}>{tr('scene.revert')}</Button>
          <Button size="xs" disabled={saving} onClick={onSave}><Icon name="save" size={12} />{tr('scene.save')}</Button>
        </div>
      )}
    </div>
  )
}
