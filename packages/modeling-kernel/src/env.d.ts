/**
 * The only globals the kernel may use beyond ECMAScript (its tsconfig has no DOM and no node types): it runs in the
 * sandbox's worker, in Node for tests and in the page, and all three have these two.
 */
declare class TextEncoder {
  encode(input?: string): Uint8Array
}

declare class TextDecoder {
  constructor(label?: string)
  decode(input?: Uint8Array): string
}
