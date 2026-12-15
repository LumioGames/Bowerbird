/**
 * Official optional built-in 3D model generation plugin (`bowerbird.gen-model`, Tripo3D MCP / REST).
 * - Supports `mcp-stdio` (`uvx tripo-mcp`), `mcp-http` (Streamable HTTP MCP), and `http-api` (Tripo REST v3)
 * - Auto-crops 2×2 turnaround sheets (`.bmeta.views`) via `cropTurnaroundViews` for `multiview_to_model`
 * - Saves remote `taskId` into `job.saveCheckpoint` so service restarts resume polling without double-charging
 * - Provides 4-step environment diagnostics (never installs software silently) + read-only local MCP scan
 */
import fs from 'node:fs'
import path from 'node:path'
import { TripoRest, tripoBase } from './rest.js'
import { setTimeout as delay } from 'node:timers/promises'
import type { ViewGrid } from '@bowerbird/schema'
import { defineServerPlugin, LocalizedError, type CandidateFile, type PluginContext } from '@bowerbird/plugin-sdk'
import { msg } from './messages.en.js'
import { materializeMessage, type DiagnosticStep, type DynamicParamSchema, type IoRouteRule } from '@bowerbird/schema'
import {
  cropTurnaroundViews, gatewayError, gatewayFailureMessage, gatewayKey, installCommandFor, invalidGatewayUrl, invalidMcpUrl, isGatewayUrl, isMcpUrl,
  locateExecutable, McpClientPool, redactGatewayText, scanLocalMcpConfigs, summarizeDiagnostics, type McpTransportConfig
} from '@bowerbird/pipeline-kit'

const IO_ROUTES: IoRouteRule[] = [
  { id: 'model-to-model', accepts: [{ kind: 'model', min: 1, max: 1 }], produces: 'model', modeLabel: '重拓扑 / 绑骨' },
  { id: 'text-to-3d', accepts: [{ kind: 'text', min: 1, max: 1 }], produces: 'model', modeLabel: '文生 3D' },
  { id: 'image-to-3d', accepts: [{ kind: 'image', min: 1, max: 1 }], produces: 'model', modeLabel: '单图生 3D' },
  { id: 'multiview-to-3d', accepts: [{ kind: 'image', views: true, min: 1, max: 4 }], produces: 'model', modeLabel: '四视图生 3D' }
]

const EXPECTED_TOOLS: Record<string, string> = {
  text_to_model: '文生 3D',
  image_to_model: '单图生 3D',
  multiview_to_model: '四视图生 3D',
  retopo_model: '自动重拓扑',
  rig_model: '自动绑骨'
}

interface ModelParams {
  model?: string
  prompt?: string
  n?: number
  topology?: 'quad' | 'tri'
  maxTriangles?: number
  retopo?: boolean
  pbrBake?: boolean
  autoRig?: boolean
  modelOperation?: 'retopology' | 'rig'
}

const pools = new WeakMap<PluginContext, McpClientPool>()

function readTransport(ctx: PluginContext): 'mcp-stdio' | 'mcp-http' | 'http-api' {
  const t = ctx.settings.get<string>('transport')
  return t === 'mcp-http' || t === 'http-api' ? t : 'mcp-stdio'
}

function buildMcpConfig(ctx: PluginContext): McpTransportConfig {
  const transport = readTransport(ctx)
  const apiKey = gatewayKey(ctx.settings.get('apiKey'))
  if (transport === 'mcp-http') {
    const url = (ctx.settings.get<string>('httpUrl') ?? 'http://127.0.0.1:8931/mcp').trim()
    if (!isMcpUrl(url)) throw new LocalizedError(invalidMcpUrl)
    return {
      kind: 'http',
      url,
      ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {})
    }
  }
  const command = (ctx.settings.get<string>('command') ?? 'uvx').trim() || 'uvx'
  const rawArgs = ctx.settings.get<string | string[]>('args') ?? 'tripo-mcp'
  const args = Array.isArray(rawArgs) ? rawArgs.map(String) : String(rawArgs).trim().split(/\s+/).filter(Boolean)
  // uvx can download and install a missing tool on first use. Launch an installed entry point directly.
  const launcher = path.basename(command).replace(/\.exe$/i, '')
  const managed = ['uvx', 'npx', 'bunx'].includes(launcher)
  if (['uv', 'npm', 'pnpm', 'yarn', 'bun', 'pip', 'pipx'].includes(launcher)) {
    throw new LocalizedError(materializeMessage(msg`请配置本机已安装的 MCP 可执行文件`))
  }
  if (managed && (!args[0] || args[0].startsWith('-') || !/^[\w.-]+$/.test(args[0]))) {
    throw new LocalizedError(materializeMessage(msg`请配置已安装的 MCP 可执行文件`))
  }
  return {
    kind: 'stdio',
    command: managed ? args[0]! : command,
    args: managed ? args.slice(1) : args,
    ...(apiKey ? { env: { TRIPO_API_KEY: apiKey } } : {})
  }
}

const DEFAULT_COUNT = 1

function buildModelSchema(ctx: PluginContext, fromModel = false): DynamicParamSchema {
  const versions = ['v3.1-20260211', 'v3.0-20250812']
  return {
    endpointLabel: readTransport(ctx) === 'http-api' ? 'REST' : 'MCP',
    refControlMode: 'none',
    editMaskMode: 'none',
    schema: {
      type: 'object',
      properties: {
        ...(fromModel ? { modelOperation: {
          type: 'string', title: '模型处理', enum: ['retopology', 'rig'], enumNames: ['重拓扑', '人形绑骨'], default: 'retopology'
        } } : { model: {
          type: 'string',
          title: '模型版本',
          enum: versions,
          enumNames: versions.map(v => 'Tripo3D ' + v.split('-')[0]),
          default: ctx.settings.get<string>('modelVersion') ?? versions[0]
        } }),
        prompt: {
          type: 'string',
          title: '补充说明',
          'x-widget': 'textarea',
          'x-placeholder': '描述材质、轮廓与目标尺寸约束…'
        },
        n: {
          type: 'integer',
          title: '数量 (n)',
          enum: [1, 2],
          enumNames: ['×1', '×2'],
          'x-widget': 'segmented',
          default: DEFAULT_COUNT
        },
        topology: {
          type: 'string',
          title: '拓扑',
          enum: ['quad', 'tri'],
          enumNames: ['Quad', 'Tri'],
          'x-widget': 'segmented',
          default: ctx.settings.get<string>('topology') ?? 'quad'
        },
        maxTriangles: {
          type: 'integer',
          title: '面数上限',
          minimum: 500,
          maximum: 50000,
          default: ctx.settings.get<number>('maxTriangles') ?? 5000
        },
        retopo: {
          type: 'boolean',
          title: '自动重拓扑',
          default: ctx.settings.get<boolean>('retopo') ?? true
        },
        pbrBake: {
          type: 'boolean',
          title: '2K PBR 烘焙',
          default: ctx.settings.get<boolean>('pbrBake') ?? true
        },
        autoRig: { type: 'boolean', title: '生成后绑定人形骨骼', default: ctx.settings.get<boolean>('autoRig') ?? false }
      }
    }
  }
}

/** Extract a JSON object or URL / task_id from an MCP tool call result. */
function parseMcpPayload(res: { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> }): Record<string, unknown> {
  if (res.structuredContent && typeof res.structuredContent === 'object') return res.structuredContent
  const text = res.content.map(c => c.text ?? '').join('\n').trim()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch { /* fallback regex */ }
  const out: Record<string, unknown> = { text }
  const taskM = /task[_\s-]?id["':\s]+([a-zA-Z0-9_-]+)/i.exec(text)
  if (taskM) out.task_id = taskM[1]
  const urlM = /(https?:\/\/[^\s"'<>]+\.(?:glb|fbx|gltf)(?:\?[^\s"'<>]*)?)/i.exec(text)
  if (urlM) out.model_url = urlM[1]
  const fileM = /((?:\/|[A-Za-z]:\\)[^\s"'<>]+\.(?:glb|fbx|gltf))/i.exec(text)
  if (fileM) out.file_path = fileM[1]
  return out
}

function modelUrl(output: Record<string, unknown>): string | undefined {
  for (const value of [output.pbr_model, output.pbr_model_url, output.model, output.model_url, output.base_model_url, output.url]) {
    const url = value && typeof value === 'object' && 'url' in value ? value.url : value
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) return url
  }
}

function hasModel(payload: Record<string, unknown>) {
  const out = (payload.output ?? payload) as Record<string, unknown>
  return Boolean(modelUrl(out) || out.glb_base64 || out.file_path)
}

async function resolveModelBytes(payload: Record<string, unknown>, signal: AbortSignal, localDir?: string): Promise<{ bytes: Uint8Array; ext: string }> {
  if (typeof payload.glb_base64 === 'string') {
    return { bytes: new Uint8Array(Buffer.from(payload.glb_base64, 'base64')), ext: 'glb' }
  }
  if (localDir && typeof payload.file_path === 'string') {
    const file = fs.realpathSync(path.resolve(localDir, payload.file_path))
    const rel = path.relative(fs.realpathSync(localDir), file)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !/\.(glb|gltf|fbx)$/i.test(file) || !fs.statSync(file).isFile()) {
      throw new LocalizedError(materializeMessage(msg`模型文件必须位于当前任务输出目录内`))
    }
    return { bytes: await fs.promises.readFile(file), ext: path.extname(file).slice(1).toLowerCase() }
  }
  const url = modelUrl(payload)
  if (typeof url === 'string' && /^https?:\/\//.test(url)) {
    const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) })
    if (!res.ok) throw new LocalizedError(materializeMessage(msg`下载生成的 3D 模型失败（HTTP ${res.status}）`))
    const extM = /\.(glb|fbx|gltf)(?:\?|$)/i.exec(url)
    return { bytes: new Uint8Array(await res.arrayBuffer()), ext: extM ? extM[1]!.toLowerCase() : 'glb' }
  }
  throw new LocalizedError(materializeMessage(msg`Tripo 响应中未找到可用的模型文件`))
}

export default defineServerPlugin({
  activate(ctx) {
    const mcpPool = new McpClientPool()
    pools.set(ctx, mcpPool)

    ctx.register.creator({
      id: 'generate',
      acceptsCandidates: true,
      displayName: '生成 3D 模型',
      ioRoutes: IO_ROUTES,
      inputs: [
        { role: 'turnaround', displayName: '四视图', formats: ['image'], views: true, required: false },
        { role: 'image', displayName: '单张图片', formats: ['image'], required: false },
        { role: 'model', displayName: '输入模型', formats: ['model'], required: false }
      ],
      params: buildModelSchema(ctx).schema,
      getParams(query) {
        return buildModelSchema(ctx, query.inputKinds.includes('model'))
      },
      async run(request, job) {
        const p = (request.params ?? {}) as ModelParams
        const transport = readTransport(ctx)
        const modelVersion = p.model ?? ctx.settings.get<string>('modelVersion') ?? 'v3.1-20260211'
        const topology = p.topology ?? ctx.settings.get<'quad' | 'tri'>('topology') ?? 'quad'
        const maxTriangles = Number(p.maxTriangles ?? ctx.settings.get<number>('maxTriangles') ?? 5000)
        const retopo = p.retopo ?? ctx.settings.get<boolean>('retopo') ?? true
        const pbrBake = p.pbrBake ?? ctx.settings.get<boolean>('pbrBake') ?? true
        const autoRig = p.autoRig ?? ctx.settings.get<boolean>('autoRig') ?? false
        const count = Number(p.n ?? (job.delivery === 'pick' && !job.replaceAssetId ? DEFAULT_COUNT : 1))
        if (!Number.isInteger(count) || count < 1 || count > 2) throw new LocalizedError(materializeMessage(msg`模型候选数量必须为 1 或 2`))
        if (retopo && (!['quad', 'tri'].includes(topology) || !Number.isInteger(maxTriangles) || maxTriangles < 500 || maxTriangles > 50000)) {
          throw new LocalizedError(materializeMessage(msg`请检查拓扑和面数上限`))
        }

        // Gather input images & design-object targetSize if present
        const jobDir = path.join(ctx.tmpDir, 'jobs', job.id)
        fs.mkdirSync(jobDir, { recursive: true })
        const images: Array<{ path: string; views?: ViewGrid | null; sheet: boolean }> = []
        let inputModel: { file: string; taskId?: string } | undefined
        let targetSizeNote = ''
        for (const inp of request.sourceInputs ?? request.inputs) {
          if (('candidate' in inp ? inp.candidate.kind : inp.asset.format) === 'model') {
            const file = 'candidate' in inp ? inp.candidate.path : await ctx.library.filePath(inp.asset.id)
            const meta = 'candidate' in inp ? inp.candidate.meta : (await ctx.library.get(inp.asset.id))?.provenance?.params
            if (!file || inputModel) throw new LocalizedError(materializeMessage(msg`此路线需要一个模型文件`))
            inputModel = { file, taskId: typeof meta?.remoteTaskId === 'string' ? meta.remoteTaskId : undefined }
          } else if ('candidate' in inp) {
            if (inp.candidate.kind !== 'image') throw new LocalizedError(materializeMessage(msg`此路线需要图片输入`))
            images.push({ path: inp.candidate.path, views: inp.candidate.views, sheet: !!inp.candidate.views })
          } else {
            if (inp.asset.format !== 'image') throw new LocalizedError(materializeMessage(msg`此路线需要图片输入`))
            const fp = await ctx.library.filePath(inp.asset.id)
            if (!fp) throw new LocalizedError(materializeMessage(msg`找不到输入图：${inp.asset.name}`))
            const detail = await ctx.library.get(inp.asset.id)
            images.push({ path: fp, views: detail?.views, sheet: !!detail?.views || inp.role === 'turnaround' })
            if (detail?.targetSize && !targetSizeNote) {
              const { w, h, d } = detail.targetSize
              targetSizeNote = `target physical size ${w}x${h}x${d}m`
            }
          }
        }
        const turnaround = images.find(i => i.sheet)
        if (images.length > 4 || (turnaround && images.length > 1)) throw new LocalizedError(materializeMessage(msg`请选择一张四视图或最多四张独立视图`))
        if (inputModel && images.length) throw new LocalizedError(materializeMessage(msg`模型处理仅接受一个模型`))
        if (p.modelOperation && !['rig', 'retopology'].includes(p.modelOperation)) throw new LocalizedError(materializeMessage(msg`未知模型处理方式`))
        if (job.replaceAssetId && job.delivery !== 'pick' && count > 1) throw new LocalizedError(materializeMessage(msg`替换资产时只能生成一个输出`))
        const promptText = [String(p.prompt ?? '').trim(), targetSizeNote].filter(Boolean).join(', ')
        let toolName = 'text_to_model'
        const toolArgs: Record<string, unknown> = {
          model_version: modelVersion,
          ...(retopo ? { face_limit: maxTriangles, quad: topology === 'quad' } : {}),
          pbr: pbrBake,
          ...(promptText ? { prompt: promptText } : {})
        }

        if (inputModel) {
          toolName = p.modelOperation === 'rig' ? 'rig_model' : 'retopo_model'
        } else if (turnaround) {
          toolName = 'multiview_to_model'
          const cropped = await cropTurnaroundViews(await fs.promises.readFile(turnaround.path), turnaround.views)
          const viewDir = path.join(jobDir, 'views')
          fs.mkdirSync(viewDir, { recursive: true })
          const viewPaths: Record<string, string> = {}
          for (const v of cropped) {
            const vp = path.join(viewDir, `${v.view}.png`)
            fs.writeFileSync(vp, v.bytes)
            viewPaths[v.view] = vp
          }
          toolArgs.views = viewPaths
        } else if (images.length > 1) {
          toolName = 'multiview_to_model'
          toolArgs.images = images.map(img => img.path)
        } else if (images.length) {
          toolName = 'image_to_model'
          toolArgs.image = images[0]!.path
        } else if (!promptText) {
          throw new LocalizedError(materializeMessage(msg`文生 3D 需要填写提示词或连接输入图`))
        }

        const apiKey = gatewayKey(ctx.settings.get('apiKey'))
        const rest = transport === 'http-api'
          ? new TripoRest(tripoBase(ctx.settings.get<string>('apiBase')), apiKey, job.signal)
          : undefined
        const cfg = rest || (request.dryRun && transport === 'mcp-stdio') ? undefined : buildMcpConfig(ctx)
        if (request.dryRun) {
          job.progress(1, JSON.stringify({ dryRun: true, transport, tool: toolName, modelVersion, topology, inputCount: images.length }))
          return
        }

        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
        const candidates: CandidateFile[] = []

        if (rest && !apiKey) throw new LocalizedError(materializeMessage(msg`请先配置 Tripo API Key`))
        const upstream = job.checkpoint
        if (upstream?.transport && upstream.transport !== transport) throw new LocalizedError(materializeMessage(msg`请恢复此任务原先使用的传输方式`))
        const taskIds: Array<string | null> = Array.isArray(upstream?.taskIds) ? [...upstream.taskIds] : []
        const rigIds: Array<string | null> = Array.isArray(upstream?.rigIds) ? [...upstream.rigIds] : []
        if (typeof upstream?.remoteTaskId === 'string') taskIds[Number(upstream.index ?? 0)] = upstream.remoteTaskId
        let restArgs: Record<string, unknown> | undefined
        if (cfg?.kind === 'stdio') cfg.cwd = jobDir
        const discovered = cfg ? (await mcpPool.inspect(cfg)).tools : []
        const tools = discovered.map(tool => tool.name)
        const findTool = (name: string) => [name, 'tripo_' + name, ...(name === 'retopo_model' ? ['tripo_smart_low_poly_model', 'tripo_smart_lowpoly'] : [])].find(n => tools.includes(n))
        const submitTool = findTool(toolName)
        const rigTool = findTool('rig_model')
        const statusTool = ['get_task', 'get_task_status', 'tripo_get_model_task', 'tripo_get_task'].find(name => tools.includes(name))
        if (cfg && !submitTool && taskIds.filter(Boolean).length < count) throw new LocalizedError(materializeMessage(msg`MCP 未提供生成工具：${toolName}`))
        if (cfg && autoRig && !rigTool && rigIds.filter(Boolean).length < count) throw new LocalizedError(materializeMessage(msg`MCP 未提供绑骨工具`))
        if (cfg?.kind === 'http' && images.length && taskIds.length < count) {
          const inline = async (file: string) => {
            const ext = path.extname(file).slice(1).toLowerCase()
            if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) throw new LocalizedError(materializeMessage(msg`远程 MCP 输入应为 PNG、WebP 或 JPEG`))
            const bytes = await fs.promises.readFile(file)
            return `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${bytes.toString('base64')}`
          }
          if (typeof toolArgs.image === 'string') toolArgs.image = await inline(toolArgs.image)
          if (Array.isArray(toolArgs.images)) toolArgs.images = await Promise.all(toolArgs.images.map(inline))
          if (toolArgs.views) {
            const views = Object.entries(toolArgs.views as Record<string, string>)
            toolArgs.views = Object.fromEntries(await Promise.all(views.map(async ([view, file]) => [view, await inline(file)])))
          }
        }
        const call = async (name: string, args: Record<string, unknown>) => {
          const fields = discovered.find(tool => tool.name === name)?.parameters
          const aliases: Record<string, string[]> = {
            model_version: ['model'], image: ['input', 'image_path', 'image_url', 'image_file'],
            images: ['inputs', 'image_paths', 'image_urls'], task_id: ['model_task_id', 'id'],
            original_model_task_id: ['input', 'model_task_id', 'task_id']
          }
          const adapted: Record<string, unknown> = {}
          for (const [field, value] of Object.entries(args)) {
            const key = fields ? [field, ...(aliases[field] ?? [])].find(k => fields.includes(k)) : field
            if (key) adapted[key] = value
            else if (field === 'views' && fields) {
              const view = value as Record<string, string>
              const multi = ['inputs', 'images', 'image_paths', 'image_urls'].find(k => fields.includes(k))
              if (multi) adapted[multi] = [view.front, view.side, view.back, '']
              else for (const [direction, file] of Object.entries(view)) {
                const slot = [direction, direction === 'side' ? 'left' : direction].find(k => fields.includes(k))
                if (slot) adapted[slot] = file
              }
            }
          }
          const res = await mcpPool.callTool(cfg!, name, adapted, { timeoutMs: 300_000, signal: job.signal })
          if (res.isError) {
            throw new LocalizedError(gatewayFailureMessage(msg`Tripo MCP 工具 ${name} 执行失败`, res.content, apiKey, 'mcp'))
          }
          return parseMcpPayload(res)
        }
        const waitForModel = async (id: string, i: number) => {
          if (!rest && !statusTool) throw new LocalizedError(materializeMessage(msg`MCP 未提供状态查询工具，远程任务 ID 已保存`))
          for (let poll = 0; poll < 240; poll++) {
            job.signal.throwIfAborted()
            const payload = rest ? await rest.status(id) : await call(statusTool!, { task_id: id })
            if (payload.files_expired || ['failed', 'cancelled', 'canceled', 'banned', 'expired', 'unknown'].includes(String(payload.status))) {
              const status = payload.files_expired ? 'expired' : String(payload.status)
              throw new LocalizedError(gatewayFailureMessage(msg`Tripo 任务无法继续（${status}）`, payload, apiKey, 'tripo'))
            }
            if (hasModel(payload)) return payload
            job.progress(0.2 + Math.min(1, Number(payload.progress) / 100 || 0) * 0.7, materializeMessage(msg`Tripo 建模中 (${i + 1}/${count})…`))
            await delay(1500, undefined, { signal: job.signal })
          }
          throw new LocalizedError(materializeMessage(msg`等待 Tripo 任务超时，可以重试以继续查询同一任务`))
        }
        const submitProcessing = async (rig: boolean, source: string) => {
          const options = rig ? { rig_type: 'biped', out_format: 'glb' } : { quad: topology === 'quad', face_limit: maxTriangles }
          if (rest) {
            const route = rig ? '/animations/rig' : '/mesh/decimate'
            const body = { input: source, model: rig ? 'v3.0-20260909' : 'v2.0', ...options }
            return { task_id: await rest.submit(route, body) } as Record<string, unknown>
          }
          return call((rig ? rigTool : submitTool)!, { original_model_task_id: source, ...options })
        }
        if (inputModel && toolName === 'retopo_model' && maxTriangles > (topology === 'quad' ? 10000 : 20000)) {
          throw new LocalizedError(materializeMessage(msg`独立重拓扑的面数上限为 Quad 10000 或 Tri 20000`))
        }
        let processingSource: string | undefined
        for (let i = 0; i < count; i++) {
          const save = () => job.saveCheckpoint?.({ remoteTaskId: taskIds[i], taskIds: [...taskIds], rigIds: [...rigIds], index: i, transport, toolName })
          let payload: Record<string, unknown> = {}
          if (!taskIds[i]) {
            job.progress(0.15, materializeMessage(msg`正在提交 Tripo 任务 (${i + 1}/${count})…`))
            if (inputModel) {
              processingSource ??= rest ? (await rest.upload(inputModel.file, true)).file_token : inputModel.taskId
              if (!processingSource) throw new LocalizedError(materializeMessage(msg`MCP 处理需要原模型任务 ID，本地模型请切换为 Tripo REST v3`))
              payload = await submitProcessing(toolName === 'rig_model', processingSource)
            } else if (rest) {
              restArgs ??= await rest.generationArgs(toolName, toolArgs)
              payload = { task_id: await rest.submit('/generation/' + toolName.replaceAll('_', '-'), restArgs) }
            } else payload = await call(submitTool!, toolArgs)
            if (typeof payload.task_id === 'string') {
              taskIds[i] = payload.task_id
              await save()
            }
          }
          const baseId = taskIds[i]
          if (baseId && !rigIds[i] && !hasModel(payload)) payload = await waitForModel(baseId, i)
          if (autoRig && toolName !== 'rig_model') {
            if (!rigIds[i]) {
              if (!baseId) throw new LocalizedError(materializeMessage(msg`绑骨需要生成网关返回模型任务 ID`))
              payload = await submitProcessing(true, baseId)
              if (typeof payload.task_id === 'string') {
                rigIds[i] = payload.task_id
                await save()
              }
            }
            if (rigIds[i] && !hasModel(payload)) payload = await waitForModel(rigIds[i]!, i)
          }
          const remoteTaskId = rigIds[i] ?? baseId
          const output = (payload.output ?? payload) as Record<string, unknown>
          const { bytes, ext } = await resolveModelBytes(output, job.signal, cfg?.kind === 'stdio' ? jobDir : undefined)
            .catch(e => { throw e instanceof LocalizedError ? e : gatewayError(e, apiKey) })
          const fileName = `model-${stamp}${count > 1 ? `-${i + 1}` : ''}.${ext}`
          const tempPath = path.join(jobDir, fileName)
          await fs.promises.writeFile(tempPath, bytes)
          const parameters = { modelVersion, ...(retopo ? { topology, maxTriangles } : {}), retopo, pbrBake, ...(autoRig || toolName === 'rig_model' ? { autoRig: true } : {}), ...(remoteTaskId ? { remoteTaskId } : {}) }
          candidates.push({
            cid: `m_${i + 1}`, label: `模型 #${i + 1}`, tempPath,
            mime: ext === 'glb' ? 'model/gltf-binary' : 'application/octet-stream', kind: 'model', inspect: true,
            meta: { ...parameters, size: bytes.byteLength },
            registerDefaults: { folder: request.folder, name: fileName, onConflict: 'keep-both',
              provenance: { method: `bowerbird.gen-model/${toolName}`, tool: `tripo-${rest ? 'rest' : 'mcp'} · ${modelVersion}`,
                ...(promptText ? { prompt: promptText } : {}), params: parameters } }
          })
        }

        if (job.delivery === 'pick' && job.stageCandidates) {
          await job.stageCandidates(candidates)
          job.progress(1, materializeMessage(msg`已生成 ${candidates.length} 个 3D 候选，待画布检验定稿`))
          return
        }

        for (const c of candidates) {
          const outReq = { ...(c.registerDefaults ?? {}), file: { kind: 'path' as const, path: c.tempPath, name: c.registerDefaults?.name ?? path.basename(c.tempPath) } }
          if (job.replaceAssetId && job.replaceAsset && candidates.length === 1) {
            await job.replaceAsset(job.replaceAssetId, outReq)
          } else {
            await job.register(outReq)
          }
        }
        fs.rmSync(jobDir, { recursive: true, force: true })
        job.progress(1, materializeMessage(msg`已生成并登记 ${candidates.length} 个 3D 模型`))
      }
    })

    // Read-only scan of local MCP configs (Claude Code / Cursor / Claude Desktop) for Tripo entries
    ctx.register.route({
      method: 'POST',
      path: 'scan-local-mcp',
      async handler() {
        const discovered = scanLocalMcpConfigs({ filter: /tripo/i })
        return { status: 200, body: { servers: discovered } }
      }
    })
  },

  async diagnose(activeCtx) {
    if (!activeCtx) {
      return summarizeDiagnostics([{ id: 'config', label: '插件状态', status: 'fail', detail: '插件尚未激活' }])
    }
    const transport = readTransport(activeCtx)
    const apiKey = gatewayKey(activeCtx.settings.get('apiKey'))
    const steps: DiagnosticStep[] = []
    let discoveredTools: Array<{ name: string; role?: string }> | undefined

    // Step 1: Configuration completeness
    if (transport === 'mcp-http' || transport === 'http-api') {
      const mcp = transport === 'mcp-http'
      const url = mcp ? (activeCtx.settings.get<string>('httpUrl') ?? '').trim() : tripoBase(activeCtx.settings.get<string>('apiBase'))
      if (!(mcp ? isMcpUrl(url) : isGatewayUrl(url))) {
        const detail = mcp ? invalidMcpUrl.source : invalidGatewayUrl.source
        return summarizeDiagnostics([{ id: 'config', label: '1. 配置完整性', status: 'fail', detail }])
      }
      steps.push({ id: 'config', label: '1. 配置完整性', status: 'pass', detail: mcp ? '已配置远程 MCP 地址' : '已配置 Tripo REST 接口' })
    } else {
      const cmd = (activeCtx.settings.get<string>('command') ?? 'uvx').trim()
      steps.push({
        id: 'config',
        label: '1. 配置完整性',
        status: cmd ? 'pass' : 'fail',
        detail: cmd ? `本机 MCP 命令：${cmd}` : '尚未填写本机运行器命令'
      })
    }

    // Step 2: Local runner probe (mcp-stdio only, NEVER auto-installs)
    if (transport === 'mcp-stdio') {
      const cmd = (activeCtx.settings.get<string>('command') ?? 'uvx').trim() || 'uvx'
      const cfg = buildMcpConfig(activeCtx)
      const executable = cfg.kind === 'stdio' ? cfg.command : cmd
      const found = locateExecutable(executable)
      if (found) {
        steps.push({ id: 'runtime', label: '2. 本机运行环境', status: 'pass', detail: `已找到可执行文件：${found}` })
      } else {
        steps.push({
          id: 'runtime',
          label: '2. 本机运行环境',
          status: 'fail',
          detail: `本机未检测到 ${executable}，请按下方命令安装后点击「重新检测」，或切换至远程 MCP / 直连 REST`,
          remediationCmd: executable === 'tripo-mcp' ? 'uv tool install tripo-mcp' : installCommandFor(executable)
        })
        steps.push({ id: 'handshake', label: '3. MCP 握手与工具列表', status: 'skipped', detail: '等待运行环境就绪后检测' })
        steps.push({
          id: 'auth',
          label: '4. 凭据检查',
          status: apiKey ? 'pass' : 'warn',
          detail: apiKey ? '已配置本机 Tripo API Key（writeOnly 保护）' : '尚未填写 Tripo API Key'
        })
        return summarizeDiagnostics(steps)
      }
    } else {
      steps.push({ id: 'runtime', label: '2. 本机运行环境', status: 'pass', detail: '远程 / HTTP 模式无需本机 CLI 运行器' })
    }

    // Step 3: Live MCP handshake or REST reachability
    if (transport === 'mcp-stdio' || transport === 'mcp-http') {
      try {
        const res = await pools.get(activeCtx)!.inspect(buildMcpConfig(activeCtx))
        discoveredTools = res.tools.map(t => ({ name: redactGatewayText(t.name, apiKey), role: EXPECTED_TOOLS[t.name.replace(/^tripo_/, '')] }))
        const recognized = discoveredTools.filter(t => t.role).length
        steps.push({
          id: 'handshake',
          label: '3. MCP 握手与工具列表',
          status: recognized ? 'pass' : 'warn',
          detail: redactGatewayText(`${res.serverName ?? 'MCP Server'} ${res.serverVersion ?? ''} · 发现 ${res.tools.length} 个工具，其中 ${recognized} 个支持生成或处理（${res.latencyMs} ms）`.trim(), apiKey),
          latencyMs: res.latencyMs
        })
      } catch (e) {
        steps.push({
          id: 'handshake',
          label: '3. MCP 握手与工具列表',
          status: 'fail',
          detail: e instanceof Error && 'errorI18n' in e ? e.message : 'MCP 握手失败，请检查地址、运行器和鉴权配置'
        })
      }
    } else {
      try {
        if (apiKey) {
          const rest = new TripoRest(tripoBase(activeCtx.settings.get<string>('apiBase')), apiKey, AbortSignal.timeout(8000))
          await rest.balance()
          steps.push({ id: 'handshake', label: '3. 服务接口', status: 'pass', detail: '已验证账户接口' })
        } else steps.push({ id: 'handshake', label: '3. 服务接口', status: 'skipped', detail: '等待配置访问凭据' })
      } catch (e) {
        steps.push({ id: 'handshake', label: '3. 服务接口', status: 'fail',
          detail: e instanceof LocalizedError ? e.message : '无法连接 REST 接口' })
      }
    }

    // Step 4: Credentials
    steps.push({
      id: 'auth',
      label: '4. 凭据鉴权',
      status: apiKey ? 'pass' : 'warn',
      detail: apiKey ? '已配置本机 Tripo API Key（不写入资产库）' : '尚未配置 Tripo API Key，请在插件设置中填写'
    })

    return summarizeDiagnostics(steps, discoveredTools)
  },

  async deactivate(ctx) {
    if (ctx) { await pools.get(ctx)?.closeAll(); pools.delete(ctx) }
  }
})
