/**
 * A library path in a source's `//# sourceURL=<prefix><path>` line, and back. V8 drops a sourceURL that contains any
 * whitespace (space, tab, no-break space, ideographic space), so such a source would have no place in its errors or
 * step records. Each segment is percent-encoded when written (the sandbox's link.ts) and decoded when a stack frame is
 * read (link.ts `siteOf` and the kernel's core/life.ts `stackFrames`): the one pair both sides use.
 */

/** A library path as it is written after `//# sourceURL=<prefix>`: each segment percent-encoded, so that no whitespace, quote or bracket is left in it. */
export function sourceUrlPath(path: string): string {
  return path.split('/').map(segment => {
    try { return encodeURIComponent(segment).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()) } catch { return segment }
  }).join('/')
}

/** The other way: a stack frame's file name with the prefix taken off → the library path. What cannot be decoded is handed back as it is. */
export function pathFromSourceUrl(text: string): string {
  try { return decodeURIComponent(text) } catch { return text }
}
