/**
 * `bb render` / MCP `bb_render` (ADR-077): pictures of an asset, drawn by the format plugin's own viewer code in a
 * headless browser on this computer. The browser is found here (never bundled), driven with playwright-core, pointed
 * at the shell's render page on the connected server (`/render`, packages/web/src/render). A whole sequence is drawn
 * in that one page; each frame comes back through `__bowerbirdFrame` as soon as it is drawn and goes to the caller's
 * sink before the page draws the next. Nothing is written to the library.
 *
 * `bb build` / `bb_build` (ADR-123) opens the same page at `mode=build`: the format plugin's `build` makes files, which
 * come back through `__bowerbirdFrame` one by one; the capability writes them (`writeProducts`), not this driver.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Browser } from 'playwright-core'
import { CliApiError, msg } from './messages.en.js'
import { formatMessage, type Locale, type MessageTemplate, ERROR_CODES, type ErrorCode } from '@bowerbird/schema'
import {
  isSequenceRequest, pngSize, type BuildFile, type BuildRenderer, type BuildRequest, type Renderer, type RenderRequest, type StreamRenderer, type StreamResult,
  type StreamSink
} from '@bowerbird/mcp'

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

const noBrowser = msg`这台电脑上没找到浏览器，装 Chrome，或用 BOWERBIRD_BROWSER 指定`

export const NO_BROWSER = formatMessage(noBrowser)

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
    if (!isFile(given)) throw new CliApiError(503, 'unavailable', msg`BOWERBIRD_BROWSER 指向的浏览器不存在：${given}`)
    return { executablePath: given, source: 'env', name: path.basename(given) }
  }
  for (const b of installedBrowsers(platform, d.env, home)) if (isFile(b.path)) return { executablePath: b.path, source: 'installed', name: b.name }
  for (const p of playwrightBrowsers(platform, playwrightCacheDir(platform, d.env, home), list)) if (isFile(p)) return { executablePath: p, source: 'playwright', name: 'Chromium (Playwright)' }
  throw new CliApiError(503, 'unavailable', noBrowser)
}

/* ───────────── the render page's outcome ───────────── */

/** What the render page answers on `window.__bowerbirdRender` (packages/web/src/render/render-page.ts). */
export type PageOutcome =
  /** Every frame came through `__bowerbirdFrame`. */
  | { ok: true; streamed: true }
  /** A page from before the stream: the pictures in one answer. */
  | { ok: true; png: string; type?: string; bytes?: number }
  | { ok: true; pngs: string[]; type?: string; bytes?: number }
  | { ok: false; code: string; message: string; format?: string; plugin?: string; failed?: Array<{ id: string; reason: string }>; name?: string }

type Plan = Parameters<StreamSink['plan']>[0]

function throwOutcomeError(o: Extract<PageOutcome, { ok: false }>): never {
  const who = o.plugin ? msg`插件 ${o.plugin}` : msg`格式插件`
  if (o.code === 'unsupported') {
    const notLoaded = o.failed?.find(f => f.id === o.plugin) ?? (o.plugin ? undefined : o.failed?.[0])
    if (notLoaded) throw new CliApiError(501, 'unsupported', msg`插件 ${notLoaded.id} 的网页部分没有加载，出不了图：${notLoaded.reason}`)
    throw new CliApiError(501, 'unsupported', o.plugin
      ? msg`${who} 不支持出图（格式 ${o.format ?? msg`未知`}）`
      : msg`没有插件能给这种格式出图（格式 ${o.format ?? msg`未知`}）`)
  }
  if (o.code === 'render_failed') throw new CliApiError(422, 'render_failed', o.message || msg`${who} 没有给出图片`)
  if (o.code === 'validation_failed') throw new CliApiError(400, 'validation_failed', msg`出图页的参数不对：${o.message}`)
  const code: ErrorCode = o.code in ERROR_CODES ? (o.code as ErrorCode) : 'internal'
  throw new CliApiError(ERROR_CODES[code], code, o.message || msg`出图页出错了`)
}

/** The page's error at `mode=build`, as the command says it: the plugin's sentence, or what is missing. */
function throwBuildError(o: Extract<PageOutcome, { ok: false }>): never {
  const who = o.plugin ? msg`插件 ${o.plugin}` : msg`格式插件`
  if (o.code === 'unsupported') {
    const notLoaded = o.failed?.find(f => f.id === o.plugin) ?? (o.plugin ? undefined : o.failed?.[0])
    if (notLoaded) throw new CliApiError(501, 'unsupported', msg`插件 ${notLoaded.id} 的网页部分没有加载，生成不了成品：${notLoaded.reason}`)
    throw new CliApiError(501, 'unsupported', o.plugin
      ? msg`${who} 不支持生成成品（格式 ${o.format ?? msg`未知`}）`
      : msg`没有插件能给这种格式生成成品（格式 ${o.format ?? msg`未知`}）`)
  }
  if (o.code === 'build_failed') {
    if (o.name !== undefined) throw new CliApiError(422, 'build_failed', msg`${who} 给出的文件名「${o.name}」不对：只能是一个文件名，不能为空，不能有 /、\\ 或 ..`)
    throw new CliApiError(422, 'build_failed', o.message || msg`${who} 没有给出成品`)
  }
  return throwOutcomeError(o)
}

/** The pictures of a page that answered them all at once, or the page's error. */
function outcomePngs(o: PageOutcome): Uint8Array[] {
  if (!o.ok) throwOutcomeError(o)
  const all = 'png' in o ? [o.png] : 'pngs' in o ? o.pngs : []
  if (!all.length) throw new CliApiError(422, 'render_failed', msg`出图页没有给出图片`)
  return all.map(s => new Uint8Array(Buffer.from(s, 'base64')))
}

/** The page's answer as the command's: the PNG, or an error with the plugin's or the server's own sentence. */
export function outcomeResult(o: PageOutcome): Uint8Array {
  return outcomePngs(o)[0]!
}

/** The render page's address for one request; `sized=0` when the size is the command's default. */
export function renderPageUrl(r: RenderRequest): string {
  const u = new URL('/render', r.baseUrl.replace(/\/+$/, '') + '/')
  u.searchParams.set('library', r.library)
  u.searchParams.set('id', r.id)
  u.searchParams.set('width', String(r.width))
  u.searchParams.set('height', String(r.height))
  u.searchParams.set('sized', r.sizeGiven === false ? '0' : '1')
  if (Object.keys(r.params).length) u.searchParams.set('params', JSON.stringify(r.params))
  return u.href
}

/** The render page's address at `mode=build`: the window at the default size, the params as they are. */
export function buildPageUrl(r: BuildRequest): string {
  const u = new URL('/render', r.baseUrl.replace(/\/+$/, '') + '/')
  u.searchParams.set('library', r.library)
  u.searchParams.set('id', r.id)
  u.searchParams.set('width', String(BUILD_WINDOW.width))
  u.searchParams.set('height', String(BUILD_WINDOW.height))
  u.searchParams.set('sized', '0')
  u.searchParams.set('mode', 'build')
  if (Object.keys(r.params).length) u.searchParams.set('params', JSON.stringify(r.params))
  return u.href
}
/** The window a build runs in (the size `bb render` uses when none is given). */
const BUILD_WINDOW = { width: 1024, height: 1024 }

/** The server hosts a built shell (`bb serve`, or the command's own server): its render page answers with HTML. */
async function shellHosted(baseUrl: string, f: typeof fetch, locale: Locale): Promise<boolean> {
  try {
    const res = await f(new URL('/render', baseUrl.replace(/\/+$/, '') + '/').href, { headers: { accept: 'text/html', 'Accept-Language': locale } })
    if (!res.ok || !/text\/html/i.test(res.headers.get('content-type') ?? '')) return false
    return /<script\b/i.test(await res.text())
  } catch { return false }
}

const numberParam = (v: unknown): number | null => {
  if (v === undefined || v === null || String(v).trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** A page from before the stream answered every picture at once: hand them to the sink as its plan and frames. */
async function replay(pngs: Uint8Array[], sequence: boolean, req: RenderRequest, sink: StreamSink): Promise<StreamResult> {
  const size = pngSize(pngs[0]!) ?? { width: req.width, height: req.height }
  const fpsGiven = numberParam(req.params.fps)
  const fps = sequence ? (fpsGiven !== null && fpsGiven > 0 ? fpsGiven : 12) : null
  const start = numberParam(req.params.time) ?? 0
  await sink.plan({ frames: pngs.length, ...size, fps })
  for (const [i, png] of pngs.entries()) await sink.frame(png, { index: i, time: start + (fps ? i / fps : 0) })
  return { summary: null }
}

/** The plugin's summary as the page sent it; anything else is no summary. */
function summaryOf(raw: unknown): StreamResult['summary'] {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const data = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? (r.data as Record<string, unknown>) : {}
  return { lines: strings(r.lines), data, warnings: strings(r.warnings) }
}

/* ───────────── driving the browser ───────────── */

export interface BrowserRendererOptions {
  locale?: Locale
  env: NodeJS.ProcessEnv
  fetch?: typeof fetch
  /**
   * How long the page may take until its plan, and then between two frames (default `BOWERBIRD_RENDER_TIMEOUT` seconds,
   * or 120); at `mode=build` until its first file, then between two files.
   */
  timeoutMs?: number
  /** Test seam: find the browser differently. */
  find?: () => BrowserFound
  /** Test seam: start the browser (default: playwright-core's Chromium, headless, at `executablePath` with `args`). */
  launch?: (executablePath: string, args: string[]) => Promise<Browser>
}

/** Flags for a deterministic picture: sRGB output, no scroll bars. WebGL by software only when the GPU gives none. */
const BASE_ARGS = ['--hide-scrollbars', '--mute-audio', '--force-color-profile=srgb', '--disable-background-timer-throttling', '--disable-renderer-backgrounding']
const SOFTWARE_GL = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
/** Evaluated in the page (as text: this package has no DOM types). */
const HAS_WEBGL = "(() => { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')) })()"
/**
 * Waits in the page for the render page's outcome, in ONE evaluation. The page keeps its content security policy
 * (ADR-127), which forbids making code from strings; only this one evaluation is exempt, so nothing may be
 * evaluated again later (page.waitForFunction with a string does that on every poll, and fails).
 */
const PAGE_OUTCOME = "new Promise(resolve => { const look = () => window.__bowerbirdRender !== undefined ? resolve(window.__bowerbirdRender) : setTimeout(look, 50); look() })"

const seconds = (ms: number) => String(Math.round(ms / 100) / 10)
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split('\n')[0]!
/** The page may still be settling (a navigation inside it): ask again. */
const transient = (e: unknown) => /context was destroyed|navigat|frame was detached/i.test(firstLine(e))
const isWhole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1

/** One run of the render page: its address and window, and how its messages and its outcome are taken. */
interface PageRun<T> {
  url: string
  viewport: { width: number; height: number }
  /** Said when the server hosts no built shell. */
  unhosted: MessageTemplate
  fail: (message: MessageTemplate) => CliApiError
  /** What the page still owes, with why it stopped (a timeout, the page's own error). */
  waiting: (why: string | MessageTemplate) => MessageTemplate
  /** Something came through the channel: a timeout then says what is owed rather than the page's first error. */
  begun: () => boolean
  /** One message through `__bowerbirdFrame`; the page waits until it is handled. A throw stops the run. */
  handle: (m: Record<string, unknown>) => Promise<void>
  /** The page's outcome, after every message it sent was handled. */
  finish: (outcome: PageOutcome) => Promise<T> | T
  /** Sent as `X-Bowerbird-Actor` with the page's API requests: the page reads the library as the one who asked. */
  actorHeader?: string
}

export function createBrowserRenderer(o: BrowserRendererOptions): Renderer {
  const locale = o.locale ?? 'zh-CN'
  const f = o.fetch ?? globalThis.fetch.bind(globalThis)
  const timeoutMs = o.timeoutMs ?? (Number(o.env.BOWERBIRD_RENDER_TIMEOUT) > 0 ? Number(o.env.BOWERBIRD_RENDER_TIMEOUT) * 1000 : 120_000)
  const fail = (message: MessageTemplate) => new CliApiError(422, 'render_failed', message)
  const failBuild = (message: MessageTemplate) => new CliApiError(422, 'build_failed', message)

  /** The render page of the connected server in a fresh headless browser, closed when the run is over. */
  const session = async <T>(baseUrl: string, run: PageRun<T>): Promise<T> => {
    if (!(await shellHosted(baseUrl, f, locale))) throw new CliApiError(503, 'unavailable', run.unhosted)
    const found = (o.find ?? (() => findBrowser({ env: o.env })))()
    let start = o.launch
    if (!start) {
      let pw: typeof import('playwright-core')
      try { pw = await import('playwright-core') } catch (e) {
        throw new CliApiError(503, 'unavailable', msg`控制浏览器的 playwright-core 没有装好：${(e as Error).message}`)
      }
      start = (executablePath, args) => pw.chromium.launch({ executablePath, headless: true, args })
    }
    const launch = async (args: string[]) => {
      try { return await start(found.executablePath, [...BASE_ARGS, ...args]) } catch (e) {
        throw new CliApiError(503, 'unavailable', msg`打不开浏览器 ${found.executablePath}：${firstLine(e)}`)
      }
    }
    const hasWebgl = (browser: Browser) => browser.newPage().then(async p => {
      try { return await p.evaluate<boolean>(HAS_WEBGL) } finally { await p.close() }
    })
    let browser = await launch([])
    let timer: NodeJS.Timeout | undefined
    let over = false
    try {
      if (!(await hasWebgl(browser))) {
        await browser.close()
        browser = await launch(SOFTWARE_GL)
      }
      // the page keeps its own content security policy: the shell's policy and the sandbox's network block both rest on it
      // (ADR-126, ADR-127). So no bypassCSP here, and no waitForFunction, which evaluates its text again on every poll.
      const context = await browser.newContext({ viewport: run.viewport, deviceScaleFactor: 1, colorScheme: 'dark', locale })
      if (run.actorHeader) {
        const origin = new URL(baseUrl).origin
        const actor = run.actorHeader
        await context.route(u => u.origin === origin && u.pathname.startsWith('/api/'), route => route.continue({ headers: { ...route.request().headers(), 'x-bowerbird-actor': actor } }))
      }
      const page = await context.newPage()
      const pageErrors: string[] = []
      page.on('pageerror', e => { pageErrors.push(e.message) })

      // the run stops early when the time is up, the caller refuses, or the page breaks the protocol
      let failure: unknown = null
      let stop!: (e: unknown) => void
      const stopped = new Promise<never>((_resolve, reject) => { stop = reject })
      stopped.catch(() => undefined)
      const halt = (e: unknown) => { failure ??= e; stop(failure) }
      // T until the first message, then T between two (and after the last one until the page is done); handling one does not count
      const arm = () => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          const why = msg`超时（${seconds(timeoutMs)} 秒）`
          halt(run.fail(run.waiting(run.begun() ? why : (pageErrors[0] ?? why))))
        }, timeoutMs)
        timer.unref?.()
      }

      // registered before the page loads; each call returns once the message is handled (the frame is stored)
      await page.exposeBinding('__bowerbirdFrame', async (_source: unknown, raw: unknown) => {
        clearTimeout(timer)
        if (failure) throw failure
        try { await run.handle((raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>) } catch (e) { halt(e); throw e }
        arm()
      })

      const settle = async (): Promise<PageOutcome> => {
        let lastError = ''
        try { await page.goto(run.url, { waitUntil: 'load', timeout: 0 }) } catch (e) { lastError = firstLine(e) }
        while (!lastError && !over) {
          try {
            return await page.evaluate<PageOutcome>(PAGE_OUTCOME)
          } catch (e) {
            if (!transient(e)) lastError = firstLine(e)
            else await new Promise(r => setTimeout(r, 100))
          }
        }
        throw run.fail(run.waiting(pageErrors[0] ?? lastError))
      }

      arm()
      const outcome = await Promise.race([settle(), stopped])
      if (failure) throw failure
      return await run.finish(outcome)
    } finally {
      over = true
      clearTimeout(timer)
      await browser.close().catch(() => undefined)
    }
  }

  const stream: StreamRenderer = async (req, sink) => {
    // what the page has handed over so far
    let plan: Plan | null = null
    let received = 0
    let summary: StreamResult['summary'] = null
    return session(req.baseUrl, {
      url: renderPageUrl(req),
      viewport: { width: req.width, height: req.height },
      unhosted: msg`这个 Bowerbird 服务没有托管构建好的网页外壳，出不了图（先运行 pnpm build，再重启服务）`,
      fail,
      waiting: why => (!plan
        ? msg`出图页没有交回图片：${why}`
        : received < plan.frames ? msg`出图页没有交回第 ${received + 1} 帧：${why}` : msg`出图页交回 ${received} 帧后没有收尾：${why}`),
      begun: () => !!plan,
      handle: async m => {
        if (m.kind === 'plan') {
          if (plan) throw fail(msg`出图页交了两次出图计划`)
          const { frames, width, height, fps } = m
          if (!isWhole(frames) || !isWhole(width) || !isWhole(height) || !(fps === null || (typeof fps === 'number' && Number.isFinite(fps) && fps > 0))) {
            throw fail(msg`出图页的出图计划不对：${JSON.stringify({ frames, width, height, fps })}`)
          }
          plan = { frames, width, height, fps }
          await sink.plan(plan)
        } else if (m.kind === 'frame') {
          if (!plan) throw fail(msg`出图页没有先交出图计划就交了帧`)
          if (received >= plan.frames) throw fail(msg`出图页交回的帧比出图计划的 ${plan.frames} 帧多`)
          if (m.index !== received) throw fail(msg`出图页交回的帧序号不对：该是第 ${received + 1} 帧，来的是第 ${Number(m.index) + 1} 帧`)
          const info = (m.info && typeof m.info === 'object' ? m.info : {}) as Record<string, unknown>
          if (typeof m.png !== 'string' || typeof info.time !== 'number' || !Number.isFinite(info.time)) {
            throw fail(msg`出图页交回的第 ${received + 1} 帧不完整：要有 png 和 info.time`)
          }
          await sink.frame(new Uint8Array(Buffer.from(m.png, 'base64')), {
            index: received, time: info.time,
            ...(typeof info.shot === 'string' ? { shot: info.shot } : {}),
            ...(typeof info.camera === 'string' ? { camera: info.camera } : {})
          })
          received++
        } else if (m.kind === 'done') {
          summary = summaryOf(m.summary)
        } else throw fail(msg`出图页交来了不认识的消息：${String(m.kind)}`)
      },
      finish: async outcome => {
        if (!outcome.ok) throwOutcomeError(outcome)
        if ('streamed' in outcome) {
          if (!plan) throw fail(msg`出图页没有交回出图计划`)
          if (received < (plan as Plan).frames) throw fail(msg`出图页只交回了 ${received} 帧，出图计划是 ${(plan as Plan).frames} 帧`)
          return { summary }
        }
        return await replay(outcomePngs(outcome), 'pngs' in outcome || isSequenceRequest(req.params), req, sink)
      }
    })
  }

  /** One picture: the first frame of the stream. */
  const single = async (req: RenderRequest): Promise<Uint8Array> => {
    const got: Uint8Array[] = []
    await stream(req, { plan: async () => {}, frame: async png => { got.push(png) } })
    if (!got.length) throw fail(msg`出图页没有给出图片`)
    return got[0]!
  }

  /** The files the format plugin's `build` made, in order, with its summary (`mode=build`, ADR-123). */
  const build: BuildRenderer = async req => {
    const files: BuildFile[] = []
    let summary: StreamResult['summary'] = null
    return session(req.baseUrl, {
      url: buildPageUrl(req),
      viewport: BUILD_WINDOW,
      unhosted: msg`这个 Bowerbird 服务没有托管构建好的网页外壳，生成不了成品（先运行 pnpm build，再重启服务）`,
      fail: failBuild,
      waiting: why => (files.length ? msg`出图页交回 ${files.length} 个文件后没有收尾：${why}` : msg`出图页没有交回成品：${why}`),
      begun: () => files.length > 0,
      ...(req.actorHeader ? { actorHeader: req.actorHeader } : {}),
      handle: async m => {
        if (m.kind === 'file') {
          if (m.index !== files.length) throw failBuild(msg`出图页交回的文件序号不对：该是第 ${files.length + 1} 个，来的是第 ${Number(m.index) + 1} 个`)
          if (typeof m.name !== 'string' || typeof m.data !== 'string') throw failBuild(msg`出图页交回的第 ${files.length + 1} 个文件不完整：要有 name 和 data`)
          files.push({ name: m.name, ...(typeof m.role === 'string' && m.role ? { role: m.role } : {}), data: new Uint8Array(Buffer.from(m.data, 'base64')) })
        } else if (m.kind === 'done') {
          summary = summaryOf(m.summary)
        } else if (m.kind === 'plan' || m.kind === 'frame') {
          // a render page from before mode=build draws instead
          throw failBuild(msg`这个服务的出图页还不会生成成品（更新 Bowerbird 后重启服务）`)
        } else throw failBuild(msg`出图页交来了不认识的消息：${String(m.kind)}`)
      },
      finish: outcome => {
        if (!outcome.ok) throwBuildError(outcome)
        if (!('streamed' in outcome) || !files.length) throw failBuild(msg`出图页没有交回成品`)
        return { files, summary }
      }
    })
  }

  return Object.assign(single, { renderStream: stream, build })
}
