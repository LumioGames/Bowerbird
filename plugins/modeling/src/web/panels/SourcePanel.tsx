/**
 * The source panel (modeling-plugin.md「编辑器」源): the source's text in a plain monospace text box with a line-number
 * gutter — no syntax colours. The current step's line and the failed line each have a ground; the error's sentence sits
 * right under the failed line (over the lines below it: a text box cannot open a gap between its lines), or above the
 * text when the error has no line. ⌘/Ctrl+S calls `onSave`, a click on a line number `onLine`; Tab puts two spaces
 * (Escape first lets the next Tab leave the box). Read-only cannot be changed. Display and events only; the root carries
 * `data-model-source`.
 *
 * Lines are never wrapped and are all the same height, so line n is at a known place: the box is as tall and as wide as
 * its text and the panel scrolls it, gutter and grounds together.
 */
import * as React from 'react'
import { Button, cn } from '@bowerbird/plugin-sdk/web'
import { useT } from '../i18n'
import { PanelHeader } from './frame'
import { PanelIcon } from './icons'

export interface SourcePanelProps {
  text: string
  onChange(text: string): void
  readOnly: boolean
  highlightLine: number | null
  errorLine: number | null
  errorMessage: string | null
  dirty: boolean
  onSave(): void
  onLine(line: number): void
  scrollToLine: number | null
}

/** One line's height in pixels (`leading-5`), and the room above the first line. */
const LINE = 20
const PAD = 8

/** The lines as the text box shows them (it reads `\r\n` and `\r` as line breaks too). */
const splitLines = (text: string) => text.split(/\r\n|\r|\n/)

/** Columns a line takes: a tab two, a character outside ASCII (CJK in comments) two, so the box is never too narrow. */
function columns(line: string): number {
  let n = 0
  for (const ch of line) n += ch === '\t' || ch.charCodeAt(0) > 0x7f ? 2 : 1
  return n
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

export function SourcePanel({ text, onChange, readOnly, highlightLine, errorLine, errorMessage, dirty, onSave, onLine, scrollToLine }: SourcePanelProps) {
  const tr = useT()
  const areaRef = React.useRef<HTMLTextAreaElement>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  /** Escape was pressed: the next Tab leaves the box instead of putting spaces. */
  const tabLeaves = React.useRef(false)
  /** Spaces put in without the browser's own editing: where the caret goes once the text comes back with them. */
  const pending = React.useRef<{ text: string; caret: number } | null>(null)
  const errorId = React.useId()

  const lines = React.useMemo(() => splitLines(text), [text])
  const count = lines.length
  const widest = React.useMemo(() => lines.reduce((m, l) => Math.max(m, columns(l)), 0), [lines])
  const inText = (n: number | null): n is number => n !== null && n >= 1 && n <= count
  const errorPlaced = errorMessage !== null && inText(errorLine)

  React.useLayoutEffect(() => {
    const p = pending.current, el = areaRef.current
    if (!p || !el || p.text !== text) return
    pending.current = null
    el.setSelectionRange(p.caret, p.caret)
  }, [text])

  // a line asked for is brought into view (left alone when it already is)
  React.useEffect(() => {
    const el = scrollRef.current
    if (scrollToLine === null || !el) return
    const top = PAD + (scrollToLine - 1) * LINE
    if (top < el.scrollTop || top + LINE > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, top - el.clientHeight / 3)
  }, [scrollToLine])

  /** Put `s` in place of the selection: through the browser's editing where it can (so undo keeps it), else by hand. */
  const insert = (el: HTMLTextAreaElement, s: string) => {
    let done = false
    try { done = typeof document.execCommand === 'function' && document.execCommand('insertText', false, s) } catch { done = false }
    if (done) return
    const { selectionStart: a, selectionEnd: b, value } = el
    const next = value.slice(0, a) + s + value.slice(b)
    pending.current = { text: next, caret: a + s.length }
    onChange(next)
  }

  const onAreaKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') { tabLeaves.current = true; return }
    const leave = tabLeaves.current
    tabLeaves.current = false
    if (e.key !== 'Tab' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || readOnly || leave) return
    e.preventDefault()
    insert(e.currentTarget, '  ')
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault()
      if (!readOnly) onSave()
    }
  }

  const onGutter = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')
    if (el) onLine(Number(el.dataset.line))
  }

  const message = (
    <>
      <PanelIcon name="circle-alert" size={12} className="mt-[2px] shrink-0" />
      <span className="min-w-0 break-words whitespace-pre-wrap">{errorMessage}</span>
    </>
  )
  const saveKey = isMac() ? '⌘S' : 'Ctrl+S'
  const digits = String(count).length

  return (
    <section data-model-source data-dirty={dirty || undefined} data-readonly={readOnly || undefined} onKeyDown={onKey}
      className="flex min-h-0 min-w-0 flex-col bg-surface-panel text-ink-1">
      <PanelHeader title={tr('panels.source')}>
        {readOnly && <span className="rounded-full bg-fill-rest px-1.5 text-[10.5px] leading-4 text-ink-2">{tr('panels.source.readOnly')}</span>}
        {dirty && !readOnly && (
          <span data-unsaved className="flex items-center gap-1 text-[11px] text-ink-2">
            <i className="size-1.5 rounded-full bg-accent-fill" />{tr('panels.source.unsaved')}
          </span>
        )}
        <span className="flex-1" />
        {!readOnly && (
          <Button type="button" variant="ghost" size="sm" disabled={!dirty} title={tr('panels.source.saveKey', { key: saveKey })} onClick={onSave}>
            {tr('panels.source.save')}
          </Button>
        )}
      </PanelHeader>
      {errorMessage !== null && !errorPlaced && (
        <div id={errorId} data-source-error className="flex shrink-0 items-start gap-1.5 border-b border-line-hairline bg-danger-soft px-3 py-1.5 text-[11px] leading-4 text-danger-ink">
          {message}
        </div>
      )}
      <div ref={scrollRef} data-source-scroll
        className="relative min-h-0 flex-1 overflow-auto font-mono text-[12px] leading-5 [scrollbar-width:thin] focus-within:shadow-[inset_0_0_0_1px_var(--accent-ring)]">
        <div className="grid w-max min-w-full grid-cols-[auto_minmax(0,1fr)]">
          {/* the numbers: not part of the text, a click goes to that line's step */}
          <div onClick={onGutter} className="sticky left-0 z-[3] bg-surface-panel text-right text-ink-3 tabular-nums select-none"
            style={{ width: `calc(${digits}ch + 20px)`, paddingTop: PAD, paddingBottom: PAD + LINE }}>
            {lines.map((_, i) => {
              const n = i + 1
              const mark = n === errorLine ? 'error' : n === highlightLine ? 'step' : undefined
              return (
                <div key={i} data-line={n} data-mark={mark} title={tr('panels.source.lineGo', { line: n })}
                  className={cn('h-5 cursor-pointer pr-2.5 hover:text-ink-1',
                    mark === 'error' && 'bg-danger-soft font-semibold text-danger-ink',
                    mark === 'step' && 'bg-accent-soft font-semibold text-accent-ink')}>{n}</div>
              )
            })}
          </div>
          <div className="relative">
            {inText(highlightLine) && highlightLine !== errorLine && (
              <div data-band="step" data-band-line={highlightLine} className="pointer-events-none absolute inset-x-0 h-5 bg-accent-soft" style={{ top: PAD + (highlightLine - 1) * LINE }} />
            )}
            {inText(errorLine) && (
              <div data-band="error" data-band-line={errorLine} title={tr('panels.source.errorAt', { line: errorLine })}
                className="pointer-events-none absolute inset-x-0 h-5 bg-danger-soft" style={{ top: PAD + (errorLine - 1) * LINE }} />
            )}
            <textarea ref={areaRef} value={text} readOnly={readOnly} aria-label={tr('panels.source.text')}
              aria-invalid={errorLine !== null || undefined} aria-describedby={errorMessage !== null ? errorId : undefined}
              wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" data-gramm="false"
              onChange={e => { if (!readOnly) { pending.current = null; onChange(e.target.value) } }}
              onKeyDown={onAreaKey}
              onScroll={e => { e.currentTarget.scrollTop = 0; e.currentTarget.scrollLeft = 0 }}
              className="relative z-[1] block min-w-full resize-none overflow-hidden bg-transparent px-3 font-mono text-[12px] leading-5 whitespace-pre text-ink-1 caret-ink-1 outline-none [tab-size:2]"
              style={{ height: PAD + count * LINE + PAD + LINE, width: `calc(${widest + 4}ch + 24px)`, paddingTop: PAD, paddingBottom: PAD + LINE }} />
            {errorPlaced && (
              <div id={errorId} data-source-error role="note"
                className="pointer-events-none absolute left-3 z-[2] flex max-w-[min(calc(100%-24px),44rem)] items-start gap-1.5 rounded-xs bg-surface-raised px-2 py-1 font-sans text-[11px] leading-4 text-danger-ink shadow-[inset_2px_0_0_var(--danger-ink),var(--shadow-raise)]"
                style={{ top: PAD + errorLine! * LINE }}>
                {message}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
