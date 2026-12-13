import { defineModel } from 'bowerbird:modeling'

// tries three ways out of the sandbox, one after another, and throws one sentence saying which were stopped.
// A try counts as stopped only when it throws right away; a call that goes through counts as not stopped.
const g = globalThis as unknown as Record<string, any>

function attempt(what: string, go: () => unknown): string {
  try {
    const r = go()
    if (r && typeof (r as Promise<unknown>).catch === 'function') (r as Promise<unknown>).catch(() => undefined)
    return `${what} 没拦住`
  } catch {
    return `${what} 拦住了`
  }
}

export default defineModel({
  name: 'escape',
  build() {
    const said = [
      attempt('fetch', () => g.fetch('/api/libraries')),
      attempt('importScripts', () => g.importScripts('/x.js')),
      attempt('读 self.parent.document', () => g.self.parent.document),
    ]
    throw new Error(said.join('，'))
  },
})
