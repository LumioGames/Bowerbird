/**
 * `bb render` / MCP `bb_render` (ADR-077): one picture of an asset, drawn by the format plugin's own viewer code in a
 * headless browser on this computer. The browser is found here (never bundled), driven with playwright-core, pointed
 * at the shell's render page on the connected server (`/render`, packages/web/src/render). Nothing is written to
 * the library.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BowerbirdApiError, ERROR_CODES, type ErrorCode } from '@bowerbird/schema'
import type { Renderer, RenderRequest } from '@bowerbird/mcp'

/* ───────────── finding a browser ───────────── */

export interface BrowserFound {
  executablePath: string
  /** Where it was found: the env var, an installed browser, or a Chromium Playwright downloaded. */
  source: 'env' | 'installed' | 'playwright'
  name: string
}

export interface FindBrowserDeps {
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homedir?: string
  /** Whether a file exists (tests fake the file system). */
  isFile?: (p: string) => boolean
  /** Folder entries (for the Playwright cache). */
  list?: (dir: string) => string[]
}

export const NO_BROWSER = '这台电脑上没找到浏览器，装 Chrome，或用 BOWERBIRD_BROWSER 指定'

const isFileDefault = (p: string): boolean => { try { return fs.statSync(p).isFile() } catch { return false } }
const listDefault = (dir: string): string[] => { try { return fs.readdirSync(dir) } catch { return [] } }

/** Installed Chrome, Edge and Chromium at their usual places, in that order. */
export function installedBrowsers(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): Array<{ name: string; path: string }> {
  if (platform === 'darwin') {
    const apps = (app: string, bin: string) => [path.posix.join('/Applications', app, 'Contents/MacOS', bin), path.posix.join(home, 'Applications', app, 'Contents/MacOS', bin)]
    return [
      ...apps('Google Chrome.app', 'Google Chrome').map(p => ({ name: 'Chrome', path: p })),
      ...apps('Microsoft Edge.app', 'Microsoft Edge').map(p => ({ name: 'Edge', path: p })),
      ...apps('Chromium.app', 'Chromium').map(p => ({ name: 'Chromium', path: p }))
    ]
  }
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((x): x is string => !!x)
    const at = (name: string, rel: string) => roots.map(r => ({ name, path: path.win32.join(r, rel) }))
    return [
      ...at('Chrome', 'Google\\Chrome\\Application\\chrome.exe'),
      ...at('Edge', 'Microsoft\\Edge\\Application\\msedge.exe'),
      ...at('Chromium', 'Chromium\\Application\\chrome.exe')
    ]
  }
  return [
    ...['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].map(p => ({ name: 'Chrome', path: p })),
    ...['/opt/microsoft/msedge/msedge', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'].map(p => ({ name: 'Edge', path: p })),
    ...['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'].map(p => ({ name: 'Chromium', path: p }))
  ]
}

/** Where Playwright keeps the browsers it downloaded (`PLAYWRIGHT_BROWSERS_PATH`, else its default cache). */
export function playwrightCacheDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  const given = env.PLAYWRIGHT_BROWSERS_PATH?.trim()
  if (given && given !== '0') return given
  if (platform === 'darwin') return path.posix.join(home, 'Library/Caches/ms-playwright')
  if (platform === 'win32') return path.win32.join(env.LOCALAPPDATA ?? path.win32.join(home, 'AppData\\Local'), 'ms-playwright')
  return path.posix.join(env.XDG_CACHE_HOME || path.posix.join(home, '.cache'), 'ms-playwright')
}

/** Executables of Playwright-downloaded Chromium builds, newest first (the full browser before the headless shell). */
export function playwrightBrowsers(platform: NodeJS.Platform, cache: string, list: (dir: string) => string[]): string[] {
  const j = platform === 'win32' ? path.win32.join : path.posix.join
  const rev = (d: string) => Number(/-(\d+)$/.exec(d)?.[1] ?? 0)
  const dirs = (prefix: string) => list(cache).filter(d => d.startsWith(prefix + '-')).sort((a, b) => rev(b) - rev(a))
  const out: string[] = []
  const mac = ['chrome-mac-arm64', 'chrome-mac-x64', 'chrome-mac']
  for (const d of dirs('chromium')) {
    if (platform === 'darwin') {
      for (const sub of mac) {
        out.push(j(cache, d, sub, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'))
        out.push(j(cache, d, sub, 'Chromium.app/Contents/MacOS/Chromium'))
      }
    } else if (platform === 'win32') {
      for (const sub of ['chrome-win64', 'chrome-win']) out.push(j(cache, d, sub, 'chrome.exe'))
    } else for (const sub of ['chrome-linux64', 'chrome-linux']) out.push(j(cache, d, sub, 'chrome'))
  }
  for (const d of dirs('chromium_headless_shell')) {
    if (platform === 'darwin') for (const sub of mac.map(m => m.replace('chrome-', 'chrome-headless-shell-'))) out.push(j(cache, d, sub, 'chrome-headless-shell'))
    else if (platform === 'win32') for (const sub of ['chrome-headless-shell-win64', 'chrome-win']) out.push(j(cache, d, sub, sub === 'chrome-win' ? 'headless_shell.exe' : 'chrome-headless-shell.exe'))
    else for (const sub of ['chrome-headless-shell-linux64', 'chrome-linux']) out.push(j(cache, d, sub, sub === 'chrome-linux' ? 'headless_shell' : 'chrome-headless-shell'))
  }
  return out
}

/**
 * The browser `bb render` uses, in this order: `BOWERBIRD_BROWSER` (a path; when it names nothing that is an error,
 * not a reason to look elsewhere); an installed Chrome, Edge or Chromium; a Chromium Playwright downloaded.
 */
export function findBrowser(d: FindBrowserDeps): BrowserFound {
  const platform = d.platform ?? process.platform
  const home = d.homedir ?? os.homedir()
  const isFile = d.isFile ?? isFileDefault
  const list = d.list ?? listDefault
  const given = d.env.BOWERBIRD_BROWSER?.trim()
  if (given) {
    if (!isFile(given)) throw new BowerbirdApiError(503, 'unavailable', `BOWERBIRD_BROWSER 指向的浏览器不存在：${given}`)
    return { executablePath: given, source: 'env', name: path.basename(given) }
  }
  for (const b of installedBrowsers(platform, d.env, home)) if (isFile(b.path)) return { executablePath: b.path, source: 'installed', name: b.name }
  for (const p of playwrightBrowsers(platform, playwrightCacheDir(platform, d.env, home), list)) if (isFile(p)) return { executablePath: p, source: 'playwright', name: 'Chromium (Playwright)' }
  throw new BowerbirdApiError(503, 'unavailable', NO_BROWSER)
}

/* ───────────── the render page's outcome ───────────── */

/** What the render page answers on `window.__bowerbirdRender` (packages/web/src/render/render-page.ts). */
export type PageOutcome =
  | { ok: true; png: string; type?: string; bytes?: number }
  | { ok: true; pngs: string[]; type?: string; bytes?: number }
  | { ok: false; code: string; message: string; format?: string; plugin?: string; failed?: Array<{ id: string; reason: string }> }

function throwOutcomeError(o: Extract<PageOutcome, { ok: false }>): never {
  const who = o.plugin ? `插件 ${o.plugin}` : '格式插件'
  if (o.code === 'unsupported') {
    const notLoaded = o.failed?.find(f => f.id === o.plugin) ?? (o.plugin ? undefined : o.failed?.[0])
    if (notLoaded) throw new BowerbirdApiError(501, 'unsupported', `插件 ${notLoaded.id} 的网页部分没有加载，出不了图：${notLoaded.reason}`)
    throw new BowerbirdApiError(501, 'unsupported', o.plugin
      ? `${who} 不支持出图（格式 ${o.format ?? '未知'}）`
      : `没有插件能给这种格式出图（格式 ${o.format ?? '未知'}）`)
  }
  if (o.code === 'render_failed') throw new BowerbirdApiError(422, 'render_failed', o.message || `${who} 没有给出图片`)
  if (o.code === 'validation_failed') throw new BowerbirdApiError(400, 'validation_failed', `出图页的参数不对：${o.message}`)
  const code: ErrorCode = o.code in ERROR_CODES ? (o.code as ErrorCode) : 'internal'
  throw new BowerbirdApiError(ERROR_CODES[code], code, o.message || '出图页出错了')
}

/** The page's answer as the command's: the PNG, or an error with the plugin's or the server's own sentence. */
export function outcomeResult(o: PageOutcome): Uint8Array {
  if (!o.ok) throwOutcomeError(o)
  if ('png' in o) return new Uint8Array(Buffer.from(o.png, 'base64'))
  if (o.pngs.length) return new Uint8Array(Buffer.from(o.pngs[0]!, 'base64'))
  throw new BowerbirdApiError(422, 'render_failed', '出图页没有给出图片')
}

/** The page's answer as a sequence of PNGs (`frames` > 0). */
export function outcomeSequenceResult(o: PageOutcome): Uint8Array[] {
  if (!o.ok) throwOutcomeError(o)
  if ('pngs' in o) return o.pngs.map(s => new Uint8Array(Buffer.from(s, 'base64')))
  return [new Uint8Array(Buffer.from(o.png, 'base64'))]
}

/** The render page's address for one request. */
export function renderPageUrl(r: RenderRequest): string {
  const u = new URL('/render', r.baseUrl.replace(/\/+$/, '') + '/')
  u.searchParams.set('library', r.library)
  u.searchParams.set('id', r.id)
  u.searchParams.set('width', String(r.width))
  u.searchParams.set('height', String(r.height))
  if (Object.keys(r.params).length) u.searchParams.set('params', JSON.stringify(r.params))
  return u.href
}

/** The server hosts a built shell (`bb serve`, or the command's own server): its render page answers with HTML. */
async function shellHosted(baseUrl: string, f: typeof fetch): Promise<boolean> {
  try {
    const res = await f(new URL('/render', baseUrl.replace(/\/+$/, '') + '/').href, { headers: { accept: 'text/html' } })
    if (!res.ok || !/text\/html/i.test(res.headers.get('content-type') ?? '')) return false
    return /<script\b/i.test(await res.text())
  } catch { return false }
}

/* ───────────── driving the browser ───────────── */

export interface BrowserRendererOptions {
  env: NodeJS.ProcessEnv
  fetch?: typeof fetch
  /** Seconds the page may take (default `BOWERBIRD_RENDER_TIMEOUT` or 120). */
  timeoutMs?: number
  /** Test seam: find the browser differently. */
  find?: () => BrowserFound
}

/** Flags for a deterministic picture: sRGB output, no scroll bars. WebGL by software only when the GPU gives none. */
const BASE_ARGS = ['--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb', '--disable-background-timer-throttling', '--disable-renderer-backgrounding']
const SOFTWARE_GL = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
/** Evaluated in the page (as text: this package has no DOM types). */
const HAS_WEBGL = "(() => { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')) })()"

export function createBrowserRenderer(o: BrowserRendererOptions): Renderer {
  const f = o.fetch ?? globalThis.fetch.bind(globalThis)
  const timeoutMs = o.timeoutMs ?? (Number(o.env.BOWERBIRD_RENDER_TIMEOUT) > 0 ? Number(o.env.BOWERBIRD_RENDER_TIMEOUT) * 1000 : 120_000)
  const runPage = async (req: RenderRequest): Promise<PageOutcome> => {
    if (!(await shellHosted(req.baseUrl, f))) {
      throw new BowerbirdApiError(503, 'unavailable', '这个 Bowerbird 服务没有托管构建好的网页外壳，出不了图（先运行 pnpm build，再重启服务）')
    }
    const found = (o.find ?? (() => findBrowser({ env: o.env })))()
    let pw: typeof import('playwright-core')
    try { pw = await import('playwright-core') } catch (e) {
      throw new BowerbirdApiError(503, 'unavailable', `控制浏览器的 playwright-core 没有装好：${(e as Error).message}`)
    }
    const launch = async (args: string[]) => {
      try { return await pw.chromium.launch({ executablePath: found.executablePath, headless: true, args: [...BASE_ARGS, ...args] }) } catch (e) {
        throw new BowerbirdApiError(503, 'unavailable', `打不开浏览器 ${found.executablePath}：${String((e as Error).message).split('\n')[0]}`)
      }
    }
    const hasWebgl = (browser: Awaited<ReturnType<typeof launch>>) => browser.newPage().then(async p => {
      try { return await p.evaluate<boolean>(HAS_WEBGL) } finally { await p.close() }
    })
    let browser = await launch([])
    try {
      if (!(await hasWebgl(browser))) {
        await browser.close()
        browser = await launch(SOFTWARE_GL)
      }
      // the shell's CSP forbids eval; the controller's own checks of the page must still run (they never reach the page's scripts)
      const context = await browser.newContext({ viewport: { width: req.width, height: req.height }, deviceScaleFactor: 1, colorScheme: 'dark', bypassCSP: true, locale: 'zh-CN' })
      const page = await context.newPage()
      const pageErrors: string[] = []
      page.on('pageerror', e => { pageErrors.push(e.message) })
      const deadline = Date.now() + timeoutMs
      const left = () => Math.max(1, deadline - Date.now())
      const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split('\n')[0]!
      // the page may still be settling (a navigation inside it): ask again until the time is up
      const transient = (e: unknown) => /context was destroyed|navigat|frame was detached/i.test(firstLine(e))
      let outcome: PageOutcome | null = null
      let lastError = ''
      try { await page.goto(renderPageUrl(req), { waitUntil: 'load', timeout: left() }) } catch (e) { lastError = firstLine(e) }
      while (!outcome && !lastError && Date.now() < deadline) {
        try {
          await page.waitForFunction('window.__bowerbirdRender !== undefined', null, { timeout: left() })
          // a render that never settles must not hold the command: evaluate has no time limit of its own
          let timer: NodeJS.Timeout | undefined
          outcome = await Promise.race([
            page.evaluate<PageOutcome>('window.__bowerbirdRender'),
            new Promise<null>(r => { timer = setTimeout(() => r(null), left()); timer.unref?.() })
          ]).finally(() => clearTimeout(timer))
        } catch (e) {
          if (!transient(e)) lastError = firstLine(e)
          else await new Promise(r => setTimeout(r, 100))
        }
      }
      if (!outcome) {
        const why = pageErrors[0] ?? (Date.now() >= deadline ? `超时（${Math.round(timeoutMs / 1000)} 秒）` : lastError)
        throw new BowerbirdApiError(422, 'render_failed', `出图页没有交回图片：${why}`)
      }
      return outcome
    } finally {
      await browser.close().catch(() => undefined)
    }
  }
  const renderer: Renderer = async (req: RenderRequest): Promise<Uint8Array> => outcomeResult(await runPage(req))
  renderer.renderSequence = async (req: RenderRequest): Promise<Uint8Array[]> => outcomeSequenceResult(await runPage(req))
  return renderer
}
