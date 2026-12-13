/**
 * Part-ID colours: one flat colour a part, written to the pixels unchanged (`shading: 'id'`). The palette's 24 are
 * at least 48 apart in RGB (any two), and far from the sheet's background, black and white; the most distinct come
 * first, so a model with few parts gets the clearest ones.
 */

export const ID_PALETTE: readonly string[] = Object.freeze([
  '#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#46f0f0', '#f032e6',
  '#bcf60c', '#fabebe', '#008080', '#e6beff', '#9a6324', '#800000', '#aaffc3', '#000075',
  '#808080', '#ff7f7f', '#7f7fff', '#00c0c0', '#c000c0', '#ff4000', '#40ff80', '#8040ff'
])

const HEX = /^#[0-9a-f]{6}$/

/** `'#rrggbb'` in lower case, or null when `v` is not one. */
export function hexColor(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  return HEX.test(s) ? s : null
}

/** The extra colours after the palette: hues a golden angle apart, at three lightnesses. */
function extra(i: number): string {
  const h = (i * 137.508) % 360, s = 0.7, l = [0.55, 0.38, 0.72][i % 3]!
  const k = (n: number) => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return '#' + [f(0), f(8), f(4)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('')
}

/**
 * The colour of every part in `paths`: its own from `given` (a part's full name → `'#rrggbb'`), else the next palette
 * colour not given to another part, the parts taken in order of their full names (code-point order). Past the
 * palette, generated colours that differ from every colour already used. Only the parts in `paths` are returned.
 */
export function idColorsFor(paths: readonly string[], given?: Readonly<Record<string, string>> | null): Record<string, string> {
  const out: Record<string, string> = {}
  const used = new Set<string>()
  const rest: string[] = []
  for (const p of paths) {
    const own = hexColor(given?.[p])
    if (own) { out[p] = own; used.add(own) } else rest.push(p)
  }
  rest.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  let next = 0, gen = 0
  const take = (): string => {
    while (next < ID_PALETTE.length) { const c = ID_PALETTE[next++]!; if (!used.has(c)) return c }
    for (;;) { const c = extra(gen++); if (!used.has(c)) return c }
  }
  for (const p of rest) { const c = take(); out[p] = c; used.add(c) }
  return out
}
