/**
 * The sandbox frame's page, served by this plugin's own route (ADR-126): the shell holds it in an
 * `<iframe sandbox="allow-scripts">`, and its policy comes in this response's header, so it does not inherit the shell
 * page's policy. The text is fixed: nothing from the request or the library goes into it.
 * Placeholder for now: an empty page. The page that starts the Worker and passes messages comes with card X1.
 */
import type { Route } from '@bowerbird/plugin-sdk'

/** 沙箱页面响应头里的策略，一字不改（ADR-126）。 */
export const SANDBOX_POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:"

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>'

/** 沙箱页面的全文：固定的文本，不含请求里和资产库里的任何内容。 */
export function sandboxPage(): string {
  return PAGE
}

/** GET sandbox：200，`Content-Type: text/html; charset=utf-8`，`Content-Security-Policy: SANDBOX_POLICY`，`Cache-Control: no-cache`，正文是 sandboxPage()。 */
export const sandboxRoute: Route = {
  method: 'GET',
  path: 'sandbox',
  async handler() {
    return {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': SANDBOX_POLICY,
        'Cache-Control': 'no-cache'
      },
      body: sandboxPage()
    }
  }
}
