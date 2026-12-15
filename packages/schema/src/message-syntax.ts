// Individual texts count Unicode code points. The complete wire record counts UTF-16 units, including JSON escapes.
export const PREFIX = '@bb-msg:1:'
export const MAX_RECORD = 65_536
export const MAX_TEXT = 16_384

export function fitsRecord(message: object): boolean {
  return PREFIX.length + JSON.stringify(message).length <= MAX_RECORD
}

/** Shared by the source tag and the contract scan. Double literal opening braces before inserting slots. */
export function templateKey(parts: readonly string[]): string {
  return parts.map((part, i) => (i ? `{${i - 1}}` : '') + part.replaceAll('{', '{{')).join('')
}

const tokens = /\{\{|\{(\d+)\}/g

export function slots(template: string): string[] {
  const ids = new Set<string>()
  for (const match of template.matchAll(tokens)) if (match[1]) ids.add(match[1])
  return [...ids].sort()
}

export function interpolate(template: string, args: readonly string[]): string {
  return template.replace(tokens, (token, id: string | undefined) =>
    id === undefined ? '{' : args[Number(id)] ?? token)
}
