import { createMessageTag, joinMessages, materializeMessage, LocalizedMessage, type MessageArg } from '@bowerbird/schema'

export const en = {
  '基础色': 'Base color',
  '法线': 'Normal',
  '遮蔽 · 粗糙 · 金属': 'Occlusion · roughness · metalness',
  '遮蔽': 'Occlusion',
  '粗糙 · 金属': 'Roughness · metalness',
  '自发光': 'Emissive'
}

export const msg = createMessageTag(en)

const MAX_CHARACTERS = 12_000
const MAX_ITEMS = 200

/** A list occupies one or more whole lines. An inline list can keep its counts even with no entries. */
interface SummaryList {
  total: number
  item(index: number): MessageArg
  separator?: MessageArg
  line?(items: LocalizedMessage | null): MessageArg
  omitted(count: number): MessageArg
}
export type SummaryPart = MessageArg | SummaryList

// Count Unicode code points, like the message schema. Stop early on an oversized name or path.
function characters(text: string): number {
  let n = 0
  for (const _ of text) if (++n > MAX_CHARACTERS) break
  return n
}

function size(message: LocalizedMessage) {
  return { zh: characters(message.source), en: characters(message.translations.en ?? message.source) }
}

/** Measure each prefix once. Include the actual omission line, which disappears on the last item. */
function prepare(list: SummaryList) {
  const entries: LocalizedMessage[] = []
  const separator = materializeMessage(list.separator ?? '\n')
  const gap = size(separator)
  function section(n: number, body: LocalizedMessage | null) {
    const line = list.line ? list.line(body) : body
    const lines: MessageArg[] = line == null ? [] : [line]
    if (n < list.total) lines.push(list.omitted(list.total - n))
    return joinMessages(lines)
  }
  const costs = [size(section(0, null))]
  const empty = materializeMessage('')
  let zh = 0, en = 0
  for (let i = 0; i < Math.min(list.total, MAX_ITEMS); i++) {
    const entry = materializeMessage(list.item(i))
    const length = size(entry)
    zh += length.zh + (i ? gap.zh : 0)
    en += length.en + (i ? gap.en : 0)
    if (Math.max(zh, en) > MAX_CHARACTERS) break
    entries.push(entry)
    const overhead = size(section(i + 1, empty))
    costs.push({ zh: zh + overhead.zh, en: en + overhead.en })
  }
  // A complete short list can be cheaper than its omission note, even before the first round.
  const first = costs[0]!, last = costs.at(-1)!
  return {
    costs, shown: last.zh <= first.zh && last.en <= first.en ? entries.length : 0,
    render: (n: number) => section(n, n ? joinMessages(entries.slice(0, n), separator) : null)
  }
}

/** Reserve all fixed text first. Give each list one turn per round, using the same prefixes in both languages. */
export function boundedSummary(parts: SummaryPart[], fallback: MessageArg): LocalizedMessage {
  const sections = parts.map(p => p && typeof p === 'object' && 'item' in p ? prepare(p) : materializeMessage(p))
  const lists = sections.filter(s => 'costs' in s)
  const render = (limit = MAX_ITEMS) => joinMessages(sections.map(s => 'costs' in s ? s.render(Math.min(s.shown, limit)) : s))
  const used = size(render())
  // An author-supplied title or default path can exceed the budget even with every list empty.
  if (Math.max(used.zh, used.en) > MAX_CHARACTERS) return materializeMessage(fallback)
  for (let round = 0; round < MAX_ITEMS; round++) {
    let changed = false
    for (const list of lists) {
      const last = list.costs.length - 1
      if (list.shown === last) continue
      const current = list.costs[list.shown]!
      const fits = (n: number) => {
        const next = list.costs[n]!
        return used.zh - current.zh + next.zh <= MAX_CHARACTERS && used.en - current.en + next.en <= MAX_CHARACTERS
      }
      // A short tail can cost less than the note it replaces.
      let n = list.shown + 1
      if (!fits(n)) {
        if (n === last || !fits(last)) continue
        n = last
      }
      used.zh += list.costs[n]!.zh - current.zh
      used.en += list.costs[n]!.en - current.en
      list.shown = n
      changed = true
    }
    if (!changed) break
  }
  const result = render()
  if (LocalizedMessage.safeParse(result).success) return result
  // Escaped control characters can still exceed the separate serialized-record limit.
  // Only then search for the last round that also fits on the wire.
  let lo = 0, hi = Math.max(...lists.map(l => l.shown))
  let best = materializeMessage(fallback)
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const candidate = render(mid)
    const length = size(candidate)
    if (Math.max(length.zh, length.en) <= MAX_CHARACTERS && LocalizedMessage.safeParse(candidate).success) {
      best = candidate
      lo = mid + 1
    } else hi = mid - 1
  }
  return best
}
