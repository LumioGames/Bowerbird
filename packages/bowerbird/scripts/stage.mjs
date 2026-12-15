#!/usr/bin/env node
// prepack for the `bowerbird` package:
// 1. Checks that `packages/bowerbird/package.json` has zero `@bowerbird/*` dependencies and covers every
//    third-party runtime dependency of the internal runtime packages and the built-in plugins.
// 2. Bundles the internal `@bowerbird/{cli,core,mcp,plugin-sdk,schema,server}` runtime into `dist/main.js`
//    with all third-party packages kept external so npm installs native/runtime dependencies normally.
// 3. Stages the built-in plugins (`package.json`, bundled `dist/server.js`, `dist/web.js`, the scripts the web part
//    fetches at run time listed in PLUGIN_WEB_SCRIPTS, and static assets such as `dist/hdri/`) with zero
//    `@bowerbird/*` runtime imports or dependencies, and copies `packages/web/dist`.
//    Shared plugin code (`@bowerbird/three-kit`) is bundled into each plugin that uses it, like the runtime packages.
// 4. Copies LICENSE and THIRD_PARTY_NOTICES.md into the package and each staged plugin (scripts/copy-legal.mjs).
// Run `pnpm build` first. Test plugins under fixtures/ are never included; @bowerbird/web stays private.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

/** Directories under `<repo>/plugins/` that ship with the main package. */
export const BUILTIN_PLUGINS = ['image', 'video', 'audio', 'model', 'scene', 'doc', 'search-keyword', 'version-snapshot', 'gen-image', 'gen-model', 'modeling']
/** Internal `@bowerbird/<pkg>` packages bundled into the `bowerbird` package at pack time (never published as deps). */
export const RUNTIME_PACKAGES = [
  '@bowerbird/cli',
  '@bowerbird/core',
  '@bowerbird/server',
  '@bowerbird/mcp',
  '@bowerbird/schema',
  '@bowerbird/plugin-sdk',
  '@bowerbird/pipeline-kit'
]

/**
 * Internal packages only plugins use, bundled into each plugin's `dist/server.js` (and, at build time, its
 * `dist/web.js`); never published. Optional here: a repository without them stages as before.
 */
export const PLUGIN_KITS = ['@bowerbird/three-kit', '@bowerbird/modeling-kernel']

/**
 * Script files a plugin's web part fetches at run time besides its entry, by plugin directory (paths relative to the
 * plugin). Every other `.js` under a plugin's `dist/` is unbundled server code and is not copied, so each one is named
 * here; it is copied as built, without its `.map`. The modeling sandbox starts its Worker from this file (ADR-126).
 */
export const PLUGIN_WEB_SCRIPTS = { modeling: ['dist/sandbox-worker.js'] }

const RUNTIME_SET = new Set([...RUNTIME_PACKAGES, ...PLUGIN_KITS])
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'))

/** Extract npm package name from a bare specifier (`@scope/pkg/sub` → `@scope/pkg`, `pkg/sub` → `pkg`). */
function packageNameOf(spec) {
  return spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
}

/** Read `<repo>/packages/<pkg>/package.json` for every package in RUNTIME_PACKAGES and PLUGIN_KITS. */
function readRuntimePackages(repo) {
  const out = new Map()
  const dir = path.join(repo, 'packages')
  if (!fs.existsSync(dir)) return out
  for (const d of fs.readdirSync(dir)) {
    const f = path.join(dir, d, 'package.json')
    if (!fs.existsSync(f)) continue
    const pkg = readJson(f)
    if (pkg.name && RUNTIME_SET.has(pkg.name)) out.set(pkg.name, { dir: path.join(dir, d), pkg })
  }
  return out
}

/**
 * Map every runtime `@bowerbird/<pkg>` export specifier to its compiled JS path under `<repo>/packages/<pkg>/dist/`.
 * A subpath pattern (`"./*": "./dist/*.js"`) is kept in `patterns` and matched by `resolveExport`.
 */
function runtimeExportMap(runtimePkgs) {
  const map = new Map()
  map.patterns = []
  for (const [name, { dir, pkg }] of runtimePkgs) {
    const exp = pkg.exports
    if (typeof exp === 'string') {
      map.set(name, path.resolve(dir, exp))
    } else if (exp && typeof exp === 'object') {
      for (const [sub, target] of Object.entries(exp)) {
        // Never allow browser/test/CSS subpaths into Node server/CLI bundles.
        if (sub === './package.json' || sub === './web' || sub === './testing' || sub.endsWith('.css')) continue
        const rel = typeof target === 'string' ? target : (target?.default ?? target?.import)
        if (typeof rel !== 'string') continue
        if (sub.includes('*')) {
          const [subHead, subTail] = sub.replace(/^\.\//, '').split('*')
          const [relHead, relTail] = rel.split('*')
          map.patterns.push({ head: `${name}/${subHead}`, tail: subTail, dir, relHead, relTail })
          continue
        }
        const key = sub === '.' ? name : `${name}/${sub.replace(/^\.\//, '')}`
        map.set(key, path.resolve(dir, rel))
      }
    } else if (typeof pkg.main === 'string') {
      map.set(name, path.resolve(dir, pkg.main))
    } else {
      map.set(name, path.join(dir, 'dist/index.js'))
    }
  }
  return map
}

/**
 * The compiled JS path of an internal specifier: an exact export, or one matched by a subpath pattern. Browser code
 * (`<pkg>/web/…`) never resolves here, so it cannot reach a Node server bundle.
 */
function resolveExport(exportMap, spec) {
  const exact = exportMap.get(spec)
  if (exact) return exact
  for (const { head, tail, dir, relHead, relTail } of exportMap.patterns ?? []) {
    if (!spec.startsWith(head) || !spec.endsWith(tail) || spec.length < head.length + tail.length) continue
    const star = spec.slice(head.length, spec.length - tail.length)
    if (!star || star.startsWith('web/') || star === 'web' || star.split('/').includes('..')) return undefined
    return path.resolve(dir, relHead + star + relTail)
  }
  return undefined
}

/**
 * Bundle one compiled Node ESM entry, inlining internal `@bowerbird/<pkg>` runtime packages and keeping every
 * third-party package external. Verifies via esbuild's metafile that zero third-party files were bundled and
 * zero `@bowerbird/<pkg>` imports remain external.
 */
async function bundleInternal({ repo, entry, outfile, exportMap }) {
  const realRepo = fs.realpathSync(repo)
  const internalOnly = {
    name: 'bowerbird-internal-only',
    setup(b) {
      b.onResolve({ filter: /^[^./]/ }, args => {
        if (path.isAbsolute(args.path)) return null
        if (args.path.startsWith('node:')) return { path: args.path, external: true }
        if (args.path.startsWith('@bowerbird/')) {
          const target = resolveExport(exportMap, args.path)
          if (!target) {
            return { errors: [{ text: `unexpected internal import ${args.path} (not a runtime export)` }] }
          }
          if (!fs.existsSync(target)) {
            return { errors: [{ text: `${path.relative(repo, target)} is missing — run pnpm build` }] }
          }
          return { path: target }
        }
        return { path: args.path, external: true }
      })
    }
  }

  fs.mkdirSync(path.dirname(outfile), { recursive: true })
  const result = await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    sourcemap: true,
    metafile: true,
    plugins: [internalOnly],
    logLevel: 'warning'
  })

  const realEntry = fs.realpathSync(entry)
  for (const inputPath of Object.keys(result.metafile.inputs)) {
    const abs = path.resolve(inputPath)
    const real = fs.existsSync(abs) ? fs.realpathSync(abs) : abs
    if (real.includes(`${path.sep}node_modules${path.sep}`)) {
      throw new Error(`refusing to bundle third-party file into ${path.relative(repo, outfile)}: ${inputPath}`)
    }
    if (!real.startsWith(realRepo + path.sep) && real !== realEntry) {
      throw new Error(`refusing to bundle file outside repo into ${path.relative(repo, outfile)}: ${inputPath}`)
    }
  }

  const externalPackages = new Set()
  for (const output of Object.values(result.metafile.outputs)) {
    for (const imp of output.imports) {
      if (!imp.external) continue
      if (imp.path.startsWith('node:')) continue
      if (imp.path.startsWith('@bowerbird/')) {
        throw new Error(`bundled ${path.relative(repo, outfile)} still has external internal import: ${imp.path}`)
      }
      externalPackages.add(packageNameOf(imp.path))
    }
  }
  return { externalPackages }
}

/**
 * Copy static non-JS runtime assets (e.g. plugins/model/dist/hdri/*.hdr), the built web bundle and the scripts the
 * web part fetches (`scripts`, from PLUGIN_WEB_SCRIPTS).
 */
function copyPluginAssets(src, dst, manifest, scripts) {
  const srcDist = path.join(src, 'dist')
  const dstDist = path.join(dst, 'dist')
  fs.mkdirSync(dstDist, { recursive: true })
  const walk = (curSrc, curDst) => {
    for (const e of fs.readdirSync(curSrc, { withFileTypes: true })) {
      if (e.name === '.web-types' || e.name.endsWith('.tsbuildinfo')) continue
      const s = path.join(curSrc, e.name)
      const d = path.join(curDst, e.name)
      if (e.isDirectory()) {
        walk(s, d)
      } else {
        // Skip TypeScript declarations and unbundled server JS/maps; the server entry is bundled separately and
        // the web bundle is copied explicitly below.
        if (/\.(d\.ts(\.map)?|js(\.map)?)$/.test(e.name)) continue
        fs.mkdirSync(path.dirname(d), { recursive: true })
        fs.copyFileSync(s, d)
      }
    }
  }
  walk(srcDist, dstDist)
  if (manifest.web) {
    const webSrc = path.resolve(src, manifest.web)
    const webDst = path.resolve(dst, manifest.web)
    fs.mkdirSync(path.dirname(webDst), { recursive: true })
    fs.copyFileSync(webSrc, webDst)
    if (fs.existsSync(`${webSrc}.map`)) fs.copyFileSync(`${webSrc}.map`, `${webDst}.map`)
  }
  for (const rel of scripts) {
    const to = path.join(dst, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(path.join(src, rel), to)
  }
}

export async function stage({ repo, pkgDir }) {
  const runtimePkgs = readRuntimePackages(repo)
  const exportMap = runtimeExportMap(runtimePkgs)
  const outDist = path.join(pkgDir, 'dist')
  const outPlugins = path.join(pkgDir, 'plugins')
  const outWeb = path.join(pkgDir, 'web')
  const problems = []

  for (const name of RUNTIME_PACKAGES) {
    if (!runtimePkgs.has(name)) problems.push(`workspace package ${name} is missing`)
  }
  const cliMain = exportMap.get('@bowerbird/cli/main') ?? exportMap.get('@bowerbird/cli')
  if (!cliMain || !fs.existsSync(cliMain)) {
    problems.push('packages/cli/dist/main.js is missing — run pnpm build')
  }
  for (const [, target] of exportMap) {
    if (!fs.existsSync(target)) {
      const rel = path.relative(repo, target)
      if (rel !== 'packages/cli/dist/main.js') problems.push(`${rel} is missing — run pnpm build`)
    }
  }

  const plugins = []
  for (const dir of BUILTIN_PLUGINS) {
    const src = path.join(repo, 'plugins', dir)
    const pkg = readJson(path.join(src, 'package.json'))
    const m = pkg.bowerbird
    if (!m) { problems.push(`plugins/${dir} has no bowerbird manifest`); continue }
    for (const entry of [m.server, m.web].filter(Boolean)) {
      if (!fs.existsSync(path.join(src, entry))) problems.push(`plugins/${dir}/${entry.replace(/^\.\//, '')} is missing — run pnpm build`)
    }
    for (const rel of PLUGIN_WEB_SCRIPTS[dir] ?? []) {
      if (!fs.existsSync(path.join(src, rel))) problems.push(`plugins/${dir}/${rel} is missing — run pnpm build`)
    }
    plugins.push({ dir, src, pkg })
  }
  const webSrc = path.join(repo, 'packages', 'web', 'dist')
  if (!fs.existsSync(path.join(webSrc, 'index.html'))) problems.push('packages/web/dist/index.html is missing — run pnpm build')
  if (problems.length) throw new Error(`cannot stage the bowerbird package:\n  ${problems.join('\n  ')}`)

  fs.rmSync(outDist, { recursive: true, force: true })
  fs.rmSync(outPlugins, { recursive: true, force: true })
  fs.rmSync(outWeb, { recursive: true, force: true })

  const externalPackages = new Set()
  const mainOut = path.join(outDist, 'main.js')
  const mainBundle = await bundleInternal({ repo, entry: cliMain, outfile: mainOut, exportMap })
  for (const p of mainBundle.externalPackages) externalPackages.add(p)

  for (const { dir, src, pkg } of plugins) {
    const dst = path.join(outPlugins, dir)
    fs.mkdirSync(dst, { recursive: true })
    // Internal @bowerbird/* imports are bundled into dist/server.js; keep only real third-party runtime deps.
    const deps = Object.fromEntries(
      Object.entries(pkg.dependencies ?? {}).filter(([n, v]) => !n.startsWith('@bowerbird/') && !String(v).startsWith('workspace:'))
    )
    const manifest = {
      name: pkg.name, version: pkg.version, ...(pkg.description ? { description: pkg.description } : {}),
      license: pkg.license, type: pkg.type, ...(pkg.main ? { main: pkg.main } : {}), ...(pkg.exports ? { exports: pkg.exports } : {}),
      dependencies: deps, bowerbird: pkg.bowerbird
    }
    fs.writeFileSync(path.join(dst, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
    copyPluginAssets(src, dst, pkg.bowerbird, PLUGIN_WEB_SCRIPTS[dir] ?? [])
    if (pkg.bowerbird.server) {
      const serverSrc = path.resolve(src, pkg.bowerbird.server)
      const serverDst = path.resolve(dst, pkg.bowerbird.server)
      const pluginBundle = await bundleInternal({ repo, entry: serverSrc, outfile: serverDst, exportMap })
      for (const p of pluginBundle.externalPackages) externalPackages.add(p)
    }
  }
  fs.cpSync(webSrc, outWeb, { recursive: true })
  return { main: mainOut, plugins: plugins.map(p => p.dir), web: outWeb, externalPackages }
}

/** Third-party runtime dependencies required by all internal runtime packages and built-in plugins. */
export function expectedDependencies(repo) {
  const expected = new Map()
  const conflicts = []
  const record = (source, deps) => {
    for (const [n, v] of Object.entries(deps ?? {})) {
      if (n.startsWith('@bowerbird/') || String(v).startsWith('workspace:')) continue
      const cur = expected.get(n)
      if (!cur) {
        expected.set(n, { version: v, sources: [source] })
      } else {
        cur.sources.push(source)
        if (cur.version !== v) {
          conflicts.push(`conflicting versions for ${n}: ${cur.sources[0]} has ${cur.version}, ${source} has ${v}`)
        }
      }
    }
  }
  const runtimePkgs = readRuntimePackages(repo)
  for (const name of RUNTIME_PACKAGES) {
    const entry = runtimePkgs.get(name)
    if (!entry) { conflicts.push(`missing workspace package ${name}`); continue }
    record(name, entry.pkg.dependencies)
  }
  for (const name of PLUGIN_KITS) {
    const entry = runtimePkgs.get(name)
    if (entry) record(name, entry.pkg.dependencies)
  }
  for (const dir of BUILTIN_PLUGINS) {
    const pkg = readJson(path.join(repo, 'plugins', dir, 'package.json'))
    record(`plugins/${dir}`, pkg.dependencies)
  }
  return { expected, conflicts }
}

/** Problems with this package's dependencies (empty = fine). */
export function checkDependencies({ repo, pkgDir }) {
  const pkg = readJson(path.join(pkgDir, 'package.json'))
  const own = pkg.dependencies ?? {}
  const problems = []
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
    for (const n of Object.keys(pkg[field] ?? {})) {
      if (n.startsWith('@bowerbird/')) {
        problems.push(`${n} must not be listed in ${field} (bowerbird is self-contained and bundles @bowerbird/* at pack time)`)
      }
    }
  }
  const { expected, conflicts } = expectedDependencies(repo)
  problems.push(...conflicts)
  for (const [n, { version, sources }] of expected) {
    if (own[n] !== version) {
      problems.push(`${sources.join(', ')} need ${n}@${version}, the package has ${own[n] ?? 'nothing'}`)
    }
  }
  // Only what the runtime packages and the plugins' server code load: web-only libraries are bundled into
  // the web shell or each plugin's dist/web.js, and build tools belong to @bowerbird/plugin-build.
  for (const n of Object.keys(own)) {
    if (!expected.has(n) && !n.startsWith('@bowerbird/')) {
      problems.push(`${n} is not needed by any built-in plugin or runtime package`)
    }
  }
  return problems
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const repo = path.resolve(pkgDir, '../..')
  try {
    const problems = checkDependencies({ repo, pkgDir })
    if (problems.length) throw new Error(`bowerbird package.json is out of date:\n  ${problems.join('\n  ')}`)
    const r = await stage({ repo, pkgDir })
    const ownDeps = new Set(Object.keys(readJson(path.join(pkgDir, 'package.json')).dependencies ?? {}))
    const missingExternal = [...r.externalPackages].filter(p => !ownDeps.has(p)).sort()
    if (missingExternal.length) {
      throw new Error(`bundled runtime imports packages not declared in bowerbird/package.json dependencies: ${missingExternal.join(', ')}`)
    }
    // LICENSE and THIRD_PARTY_NOTICES.md into the package and each staged plugin (checks the notices are current)
    const { copyLegal } = await import(pathToFileURL(path.join(repo, 'scripts/copy-legal.mjs')).href)
    copyLegal([pkgDir, ...r.plugins.map(d => path.join(pkgDir, 'plugins', d))])
    process.stdout.write(`staged runtime dist/main.js, plugins ${r.plugins.join(', ')}, the web shell and the license files into ${path.relative(repo, pkgDir)}\n`)
  } catch (e) {
    process.stderr.write(`${e.message}\n`)
    process.exit(1)
  }
}
