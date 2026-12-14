/**
 * Web-side plugin interfaces (plugin-system.md「网页接口」, web-shell.md「插槽」).
 * A plugin's web entry default-exports a `WebPlugin`. React, react-dom and this module are provided
 * by the shell at runtime (shared instances), so plugin UIs share the shell's components and theme.
 */
import type { ComponentType } from 'react'
import type {
  ApiClient, AssetDetail, AssetSummary, CheckView, CompareMode, CompareModeSupport, VersionView, LibraryInfo, JobInfo
} from '@bowerbird/schema'
import type { Locale } from '@bowerbird/schema/locale'

export type { CompareMode, CompareModeSupport }

/**
 * Reads an asset's content — the current file or a past version — without the viewer knowing which.
 * Also resolves dependencies by slot name through the .bmeta `slot` relations (ADR-018).
 */
export interface FileSource {
  /** URL of the main file (current or version content). Bundles: the entry file. */
  readonly url: string
  /** The version this source reads; null = current content. */
  readonly version: Pick<VersionView, 'n' | 'hash'> | null
  fetch(signal?: AbortSignal): Promise<ArrayBuffer>
  /** URL of the dependency the file names `slot` (e.g. `chest_basecolor.png`), or null if no relation fills it. */
  slotUrl(slot: string): string | null
  fetchSlot(slot: string, signal?: AbortSignal): Promise<ArrayBuffer | null>
  /** Files inside a bundle asset, relative to the bundle folder. */
  bundleUrl(inner: string): string
}

export interface CompareSide {
  asset: AssetDetail
  source: FileSource
  /** 'A' (left) or 'B' (right). */
  label: 'A' | 'B'
  /** Set when this side is a version of the asset. */
  version: VersionView | null
}

export type ViewerMode = 'detail' | 'quicklook' | 'review' | 'compare'

export interface ViewerProps {
  asset: AssetDetail
  source: FileSource
  mode?: ViewerMode
}

export interface CompareProps {
  left: CompareSide
  right: CompareSide
  mode: CompareMode
  /** Wipe divider position 0..1, drawn and driven by the shell. */
  split: number
  /**
   * An element in the compare page's top bar, before「技术信息」, where the view may put its own options (e.g. the
   * model's「对齐」) with a portal. Null or absent when the host has no such bar: keep the options on the stage then.
   */
  toolbar?: HTMLElement | null
}

export interface GridCellProps {
  asset: AssetSummary
  /** Cell edge in px. */
  size: number
  /** Pointer state from the shell: hovering and the horizontal position 0..1 (video scrub, model turntable). */
  hover: { active: boolean; x: number }
  /** Thumbnail URL if any. */
  thumbnail: string | null
}

/** What `FormatView.render` is asked for (ADR-077). */
export interface RenderOptions {
  /** Output size in pixels (pixel ratio 1). */
  width: number
  height: number
  /** Format-specific parameters, passed through from `bb render --param` / MCP `params`. */
  params: Record<string, unknown>
  signal?: AbortSignal
  /**
   * The shell's services for this library (`render` is a plain function, outside any `useShell()`): library settings
   * through `api`, `lookdevContributions()`, `fileSource` for other assets. The render page always passes it.
   */
  shell?: ShellApi
  /** false: the caller used its default size (no --size); the plugin may use the asset's own (a scene's defaults.size). */
  sizeGiven?: boolean
}

/** One frame's identity in a streamed render. */
export interface RenderFrameInfo {
  /** Seconds on the asset's own clock (a scene's timeline time). */
  time: number
  shot?: string
  /** Camera name used for this frame; absent for an auto-framed view. */
  camera?: string
}
export interface RenderPlan { frames: number; width: number; height: number; fps: number | null }
export interface RenderSink {
  /** Once, before the first frame. */
  plan(plan: RenderPlan): Promise<void>
  /** Each frame in order as soon as it is drawn; resolves once the caller has stored it (back-pressure). */
  frame(png: Blob, info: RenderFrameInfo): Promise<void>
}
export interface RenderSummary {
  /** One or two lines for the command's text output. */
  lines: string[]
  /** What `--json` prints under `summary`. */
  data: Record<string, unknown>
  /** Worth a look but did not stop the render. */
  warnings: string[]
}

/**
 * One file `FormatView.build` makes. `name`: a file name only, written next to the asset; `role`: the role of the
 * source relation the product points back at the asset with.
 */
export interface BuildOutput { name: string; data: Blob; role?: string }
/** What `FormatView.build` hands back: the files it made and the summary the command prints. */
export interface BuildResult { outputs: BuildOutput[]; summary: RenderSummary }
/** What `FormatView.build` is asked for: this format's own `params`, a way to stop, and the shell for this library. */
export interface BuildOptions { params: Record<string, unknown>; signal?: AbortSignal; shell?: ShellApi }

/** What the render worker hands `renderThumbnail` / `renderSummary` besides the file (added later: a plugin may ignore it). */
export interface ThumbnailOptions {
  /** The page's shell for the library the task is from; null: the page has none to give (the plugin fails the task as retryable). */
  shell?: ShellApi | null
}

/** The viewer's state in the page address (query string). */
export interface ViewParams {
  get(key: string): string | null
  /**
   * Replace the given keys (null removes one) in the page address, without a new history entry. Throws on a key the
   * shell owns: `tab`, `relTo`, `relType`, `relSlot`.
   */
  set(values: Record<string, string | null>): void
}

/* ───────────── LookDev contributions (ADR-075 §8) ───────────── */

/**
 * A LookDev preset a plugin brings: the same JSON as a library `*.lookdev.json` (`doc`), shown in the model viewer's
 * list once the plugin is installed, as `<plugin id>:<name>`. Files the document names (shaders, textures, HDRs, LUTs)
 * are read through `fetchFile`, with the path as written in the document.
 */
export interface LookdevPresetDef {
  /** Unique within the plugin; the preset's id is `<plugin id>:<name>`. */
  name: string
  /** Shown in the list; defaults to `doc.name`. */
  title?: string
  doc: unknown
  fetchFile?(path: string, signal?: AbortSignal): Promise<Blob>
}

/** GLSL a part runs, the same contract as a library shader file (ADR-075 §5, §6). */
export interface LookdevGlslDef {
  /** GLSL source; declares its own uniforms. */
  glsl: string
  /** Function to call. */
  entry: string
  /** Fields passed to `entry`, in order (surface fields for shading, post fields for post steps, view fields for backgrounds). */
  inputs: string[]
  space: 'linear' | 'gamma'
  /** Parameters (uniform names) with their defaults; a LookDev document may override them. */
  params?: Record<string, unknown>
}

/**
 * An extra pass a shading part draws after the main one (e.g. an outline: back faces only, vertices pushed out
 * along the normal). Declarative, so parts need no three.js object (plugins do not share one, ADR-030).
 */
export interface LookdevExtraPass {
  /** Which faces: front, back or both. */
  side: 'front' | 'back' | 'double'
  /** World-space push along the vertex normal, as a param name or a number (metres). */
  extrude?: string | number
  /** Fragment colour for this pass. */
  shader: LookdevGlslDef
}

export interface LookdevShadingPart extends LookdevGlslDef { passes?: LookdevExtraPass[] }

/** A post step: one or more full-screen passes; each reads the previous step (`source`) or an earlier pass (`pass:<n>`). */
export interface LookdevPostPart {
  passes: Array<LookdevGlslDef & { scale?: number; reads?: string[] }>
}

export type LookdevBackgroundPart = LookdevGlslDef

/** Everything a web plugin adds to LookDev; parts are named `<plugin id>:<key>` in LookDev documents. */
export interface LookdevContribution {
  presets?: LookdevPresetDef[]
  shading?: Record<string, LookdevShadingPart>
  post?: Record<string, LookdevPostPart>
  background?: Record<string, LookdevBackgroundPart>
}

/** Browser-rendered thumbnail set returned to the server (ADR-025). */
export interface RenderedSet {
  thumb?: Blob
  poster?: Blob
  scrub?: Blob
  turnaround?: Blob
  preview?: Blob
  aspect?: number
  /** Tech info read in the browser (e.g. full FBX info). */
  tech?: Record<string, number | string | boolean>
}

export interface FormatView {
  Viewer: ComponentType<ViewerProps>
  /** Read-only preview for a staged file that has no library asset or dependency slots yet. */
  CandidateViewer?: ComponentType<{ name: string; url: string }>
  /** Without it the shell shows two Viewers side by side. The wipe divider is the shell's. */
  Compare?: ComponentType<CompareProps>
  /**
   * Whether this pair can be compared by this plugin (the other side may be another format) and which modes;
   * unavailable modes carry a reason the shell shows as a toast when clicked. null = not handled.
   */
  compareModes?(left: AssetDetail, right: AssetDetail): CompareModeSupport[] | null
  GridCell?: ComponentType<GridCellProps>
  /**
   * The thumbnail the page's render worker takes (ADR-025). `options.shell` is the page's shell for this library (its
   * settings, `lookdevContributions()`, `fileSource` for other assets): the worker always passes it, so a plugin need
   * not wait for a component to mount. Throw an error with `message` and `retryable` to fail the task.
   */
  renderThumbnail?(asset: AssetDetail, source: FileSource, options?: ThumbnailOptions): Promise<RenderedSet>
  /**
   * One picture on request (`bb render`, ADR-077): the same code as the viewer, run in a headless browser.
   * `params` are this format's own (the model plugin: lookdev, view, projection, camera, clip, time, channel, background).
   * Returns a PNG. Throw with a sentence naming what is wrong (a field, a file, a line); nothing falls back.
   */
  render?(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob>
  /**
   * A sequence of frames on request (`bb render --param frames=N --param fps=M`), prepared once in a single WebGL
   * session so multi-frame exports avoid reloading the model/LookDev on every frame. Returns PNG blobs in frame order.
   */
  renderSequence?(asset: AssetDetail, source: FileSource, options: RenderOptions): Promise<Blob[]>
  /**
   * Frames handed over one by one: `sink.plan` once, then `sink.frame` for each frame in order. The next frame is not
   * drawn until the promise of `sink.frame` settles. Resolves with the summary the command prints.
   */
  renderStream?(asset: AssetDetail, source: FileSource, options: RenderOptions, sink: RenderSink): Promise<RenderSummary>
  /** The summary picture the render worker takes, with the same `options` as `renderThumbnail`. */
  renderSummary?(asset: AssetDetail, source: FileSource, options?: ThumbnailOptions): Promise<Blob>
  /**
   * Files made from this asset in the browser (a model source's GLB): each output is written next to the asset with a
   * source relation back to it. Throw with a sentence naming what is wrong; nothing is written then.
   */
  build?(asset: AssetDetail, source: FileSource, options: BuildOptions): Promise<BuildResult>
  /** Tech keys to show in the compare table, in order, with display labels. */
  techLabels?: Record<string, string>
  /**
   * The inspector's「技术信息」rows in the page language, in place of one row per tech key — e.g. a model's
   *「贴图 · 3 张 · 最大 1024」. The compare table keeps one row per key (`techLabels`), since it needs the raw values for
   * differences. Null or absent: the shell lists the keys.
   */
  techRows?(asset: AssetDetail, locale: Locale): Array<[label: string, value: string]> | null
  /**
   * The grid badge in the shell's language. The server part writes one badge when it reads the file
   * (`ProbeResult.badge`, e.g.「2,480 面」); the shell shows what this returns for it (grid, list, quick look,
   * detail). Return the badge unchanged (or null) for text it does not know. Called often: keep it cheap and pure.
   */
  formatBadge?(badge: string, locale: Locale): string | null
  /**
   * One sentence on what this kind of file can do once opened, in `locale` — e.g.「能看通道、分屏，还能和四视图对照。」.
   * The first time the grid shows a file of this format, the shell points at it with this sentence under the format's
   * name (ADR-064). Absent, null or empty: no hint for this format.
   */
  intro?(locale: Locale): string | null
}

/**
 * How the shell shows the results of one of this plugin's validators (manifest `contributes.validators`) in the
 * review tab and queue. The validator writes a rule id, a verdict, one message and its measured `values`; these
 * turn them into the shell's language. Absent, or returning null, the shell shows the rule id and the message.
 */
export interface ValidatorView {
  /** Name of the check, e.g.「尺寸与设计对象」. */
  label?(check: CheckView, locale: Locale): string | null
  /** The check's sentence, usually rebuilt from `check.rule` and `check.values`. */
  message?(check: CheckView, locale: Locale): string | null
}

export interface InspectorSectionDef {
  id: string
  title: string
  appliesTo?(asset: AssetDetail): boolean
  Component: ComponentType<{ asset: AssetDetail }>
}
export interface DetailTabDef {
  id: string
  title: string
  appliesTo?(asset: AssetDetail): boolean
  Component: ComponentType<{ asset: AssetDetail }>
}
export interface ToolbarItemDef {
  id: string
  title: string
  /** lucide icon name or a component. */
  icon?: string | ComponentType<{ className?: string }>
  /** Text next to the icon (e.g. a quota). */
  Label?: ComponentType
  /** Popover content opened by the button. */
  Popover?: ComponentType<{ close(): void }>
  onClick?(): void
}
export interface SidebarSectionDef {
  id: string
  title: string
  Component: ComponentType
}
export interface PageDef {
  id: string
  title: string
  Component: ComponentType<{ params: Record<string, string> }>
}
export interface SettingsPageDef {
  id: string
  title: string
  Component: ComponentType
}

export interface UiContributions {
  inspectorSections?: InspectorSectionDef[]
  detailTabs?: DetailTabDef[]
  toolbarItems?: ToolbarItemDef[]
  sidebarSections?: SidebarSectionDef[]
  pages?: PageDef[]
  settingsPages?: SettingsPageDef[]
}

/** One plugin's contributions to a plugin-defined extension point; the kernel and shell do not look inside `items`. */
export interface Contribution { plugin: string; items: unknown[] }

export interface WebPlugin {
  /** Keyed by format id from the manifest. */
  formats?: Record<string, FormatView>
  /** Keyed by validator id from the manifest (`contributes.validators[].id`, the `validator` of a `CheckView`). */
  validators?: Record<string, ValidatorView>
  ui?: UiContributions
  /** LookDev presets and parts for the model viewer (ADR-075 §8). */
  lookdev?: LookdevContribution
  /**
   * Web-side contributions to plugin-defined extension points (ADR-116), keyed `"<definer plugin id>:<point id>"`
   * (e.g. an inspector panel for a component the definer's scene plugin hosts). The shell does not look inside the
   * items; the defining plugin reads them with `shell.webContributions(point)`. Ignored while the definer is not
   * enabled or does not declare the point.
   */
  contributes?: Record<string, unknown[]>
}

export function defineWebPlugin(plugin: WebPlugin): WebPlugin { return plugin }

/* ───────────── services the shell gives to plugin UIs ───────────── */

export interface ToastOptions {
  /** Main sentence. */
  title: string
  description?: string
  kind?: 'info' | 'success' | 'warning' | 'error'
  /** Shows「撤销」and keeps the toast longer (ADR-021). */
  undo?: () => void | Promise<void>
  /** Custom action button (e.g.「查看」「挑选…」「切回」). */
  action?: { label: string; onClick: () => void }
  durationMs?: number
}

export interface ConfirmOptions {
  title: string
  body?: string | import('react').ReactNode
  confirmLabel: string
  cancelLabel?: string
  danger?: boolean
}

export type ShellRoute =
  | { to: 'browse'; folder?: string; view?: string; query?: string }
  /** `tab`: 'view' | 'relations' | 'versions' | 'review' | 'overview' or a plugin detail-tab id (the shell maps them to its own ids). */
  | { to: 'asset'; id: string; tab?: string }
  | { to: 'compare'; left: string; right: string; leftVersion?: string; rightVersion?: string }
  | { to: 'plugin-page'; plugin: string; page: string; params?: Record<string, string> }
  | { to: 'settings'; section?: string }

export interface ShellApi {
  readonly library: Pick<LibraryInfo, 'id' | 'name' | 'isLocal' | 'versionStore' | 'hasCreators'>
  readonly api: ApiClient
  /** Current actor (`user:<name>` or `user:unnamed`). */
  readonly actor: string
  readonly theme: 'dark' | 'light'
  /**
   * UI language, one of `LOCALES` (ADR-061). Plugins carry their own strings; `useMessages` looks them up in this
   * language, then English, then Chinese. More languages may be added later: treat unknown ones like English.
   */
  readonly locale: Locale
  /** Data dir-independent key/value storage in the browser (per plugin), e.g. remembered viewer options. */
  readonly storage: { get<T>(key: string): T | undefined; set(key: string, value: unknown): void }
  toast(options: ToastOptions): void
  confirm(options: ConfirmOptions): Promise<boolean>
  navigate(route: ShellRoute): void
  /** The shell's asset picker (search + browse); resolves null when cancelled. */
  pickAsset(options?: { title?: string; formats?: string[]; exclude?: string[] }): Promise<AssetSummary | null>
  /** File source for an asset (optionally a version hash). */
  fileSource(asset: AssetDetail, versionHash?: string | null): FileSource
  /** Subscribe to job updates (creation progress). */
  onJob(handler: (job: JobInfo) => void): () => void
  /**
   * Subscribe to asset changes in this library, from the shell's event stream: e.g. a viewer reloads the files it
   * read when one of them changes on disk (`kind: 'updated'` with `fields` containing `content`, ADR-075 §9).
   */
  onAssetChange(handler: (change: AssetChangeEvent) => void): () => void
  /** LookDev contributions of the enabled web plugins, with the plugin id each came from (ADR-075 §8). */
  lookdevContributions(): Array<{ plugin: string; contribution: LookdevContribution }>
  /**
   * What the enabled plugins' manifests contribute to a plugin-defined extension point (`<definer>:<point>`), sorted
   * by plugin id; same shape as the server's `ctx.contributions`. Empty while the definer is not enabled or does not
   * declare the point.
   */
  contributions(point: string): Contribution[]
  /** Like `contributions`, for the contributions in the enabled plugins' web modules (`defineWebPlugin({ contributes })`). */
  webContributions(point: string): Contribution[]
  /**
   * Read-only library-scope settings of another plugin, manifest defaults filled in, frozen all the way down (same fetch as
   * `api.plugins.librarySettings`). Rejects unless the calling plugin lists `pluginId` in its manifest `reads.settings`.
   */
  settingsOf(lib: string, pluginId: string): Promise<Readonly<Record<string, unknown>>>
  /** The viewer's state in the page address; null where there is no address (render page, workers, quick look). */
  readonly viewParams?: ViewParams | null
}

export type AssetChangeEvent =
  | { kind: 'created'; id: string; path: string }
  | { kind: 'updated'; id: string; fields: string[] }
  | { kind: 'removed'; id: string }
