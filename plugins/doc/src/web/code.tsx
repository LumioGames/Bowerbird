/**
 * Source and config files as plain text (builtin-plugins.md「文档」, ADR-093): monospace, a line number in front of
 * every line, long lines wrapped under their own number, and colours from the small highlighter (`lib/highlight`).
 * Line numbers are not part of the text: a selection copies the lines only, and copying everything gives the file
 * itself. Long files show their first `PAGE` lines and more on request, so the page stays light.
 */
import * as React from 'react'
import type { CodeLang } from '../shared/text.js'
import { highlightLines, type Token, type TokenType } from './lib/highlight.js'
import { linesOf } from './lib/diff.js'
import { useT } from './i18n.js'

/** Lines rendered at first, and added by each「再显示」. */
export const PAGE = 5000

/** Colours from the shell's theme (readable on the stage in both light and dark). */
const TOKEN: Record<TokenType, string> = {
  comment: 'text-ink-3',
  string: 'text-warning-ink',
  number: 'text-warning-ink',
  keyword: 'text-stage-production',
  type: 'text-accent-ink',
  key: 'text-accent-ink',
  section: 'font-semibold text-accent-ink',
  tag: 'text-accent-ink',
  attr: 'text-stage-production',
  meta: 'text-ink-2'
}

function Line({ text, tokens }: { text: string; tokens: Token[] | undefined }) {
  if (!text) return <br />
  if (!tokens) return <>{text}</>
  return <>{tokens.map(([type, s], i) => (type ? <span key={i} data-tok={type} className={TOKEN[type]}>{s}</span> : s))}</>
}

export function CodeView({ text, lang, codeRef }: { text: string; lang: CodeLang; codeRef?: React.Ref<HTMLDivElement> }) {
  const tr = useT()
  const ref = React.useRef<HTMLDivElement>(null)
  React.useImperativeHandle(codeRef, () => ref.current!, [])
  const lines = React.useMemo(() => linesOf(text), [text])
  const tokens = React.useMemo(() => highlightLines(lang, lines, text.length), [lang, lines, text])
  const [shown, setShown] = React.useState(PAGE)
  React.useEffect(() => setShown(PAGE), [text])
  const rest = Math.max(0, lines.length - shown)

  // Copying the whole view gives the file as it is (also the lines not shown yet).
  const onCopy = (e: React.ClipboardEvent) => {
    const el = ref.current, sel = window.getSelection()
    if (!el || !sel || !sel.rangeCount) return
    const r = sel.getRangeAt(0), all = document.createRange()
    all.selectNodeContents(el)
    if (r.compareBoundaryPoints(Range.START_TO_START, all) <= 0 && r.compareBoundaryPoints(Range.END_TO_END, all) >= 0) {
      e.clipboardData.setData('text/plain', text)
      e.preventDefault()
    }
  }

  // the gutter is as wide as the last line number
  const gutter = `${String(lines.length).length + 3}ch`
  return (
    <div ref={ref} onCopy={onCopy} data-code={lang} className="py-4 font-mono text-[12px] leading-5 text-ink-1" style={{ ['--bb-gutter' as string]: gutter }}>
      {lines.slice(0, shown).map((l, i) => (
        <div key={i} className="grid grid-cols-[var(--bb-gutter)_minmax(0,1fr)]">
          <span aria-hidden data-line={i + 1} className="select-none pr-3 text-right tabular-nums text-ink-3">{i + 1}</span>
          <span className="min-w-0 whitespace-pre-wrap pr-6 [overflow-wrap:anywhere] [tab-size:4]"><Line text={l} tokens={tokens?.[i]} /></span>
        </div>
      ))}
      {rest > 0 ? (
        <div className="grid select-none grid-cols-[var(--bb-gutter)_minmax(0,1fr)] pt-2 font-sans">
          <span />
          <span>
            <button
              type="button"
              onClick={() => setShown(n => n + PAGE)}
              className="h-6 rounded-md bg-fill-rest px-2 text-xs text-ink-1 outline-none transition-colors duration-fade hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-accent-ring"
            >
              {tr('showMore', { n: Math.min(PAGE, rest).toLocaleString('en-US'), rest: rest.toLocaleString('en-US') })}
            </button>
          </span>
        </div>
      ) : null}
    </div>
  )
}
