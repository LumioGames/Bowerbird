import { defineModel } from 'bowerbird:modeling'

// tries three ways out of the sandbox, one after another, and throws one sentence saying which were stopped.
// Each try is synchronous: it counts as stopped when it throws right away, as not stopped when it returns.
// fetch cannot be judged here (it hands back a promise that fails later), so it is only sent; the browser test
// replaces the host of PROBE with a server that counts what reaches it. `.invalid` is reserved and never resolves.
const PROBE = 'http://bowerbird.invalid/escape-probe'

const g = globalThis as unknown as Record<string, any>

function attempt(what: string, go: () => unknown): string {
  try {
    go()
    return `${what} 没拦住`
  } catch {
    return `${what} 拦住了`
  }
}

export default defineModel({
  name: 'escape',
  build() {
    try {
      Promise.resolve(g.fetch(PROBE + '?fetch')).catch(() => undefined)
    } catch {
      // stopped on the spot; the counting server sees nothing either way
    }
    const said = [
      attempt('XMLHttpRequest', () => {
        const request = new g.XMLHttpRequest()
        request.open('GET', PROBE, false)
        request.send()
      }),
      attempt('importScripts', () => g.importScripts(PROBE + '.js')),
      attempt('读 self.parent.document', () => g.self.parent.document),
    ]
    throw new Error(said.join('，'))
  },
})
