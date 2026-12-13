/**
 * The worker's network check (ADR-127), made before any source is touched: two things that never leave this computer
 * and that the sandbox page's content security policy makes throw at once. If either goes through, the policy is not in
 * force (a browser extension or proxy rewrote the header, or the program driving the browser switched policies off),
 * and the run must not go on. execute.ts calls it through ExecuteDeps.checkNetwork; entry.ts hands it the worker's scope.
 */
export type NetworkCheck = { ok: true } | { ok: false; reason: string }

interface XhrLike {
  open(method: string, url: string, async: boolean): void
  send(): void
}

/** 断网自检（ADR-127）：两件不出本机、内容安全策略生效时一定当场抛错的事。有一件做成了就不通过。 */
export function checkNetworkCut(scope: { XMLHttpRequest?: unknown; importScripts?: unknown }): NetworkCheck {
  const Xhr = scope.XMLHttpRequest
  const importScripts = scope.importScripts
  if (typeof Xhr !== 'function' || typeof importScripts !== 'function') {
    return { ok: false, reason: '这个环境没有 XMLHttpRequest 或 importScripts，检查不了' }
  }
  const through: string[] = []
  try {
    const request = new (Xhr as new () => XhrLike)()
    request.open('GET', 'data:text/plain,bowerbird', false)
    request.send()
    through.push('XMLHttpRequest')
  } catch {
    // blocked: what the policy should do
  }
  try {
    ;(importScripts as (url: string) => void)('data:text/javascript,')
    through.push('importScripts')
  } catch {
    // blocked: what the policy should do
  }
  return through.length === 0 ? { ok: true } : { ok: false, reason: `${through.join('、')} 没被拦住` }
}
