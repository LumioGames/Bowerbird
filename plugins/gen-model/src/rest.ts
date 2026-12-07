import fs from 'node:fs'
import path from 'node:path'
import { normalizeImagePng } from '@bowerbird/pipeline-kit'

const publicBase = 'https://openapi.tripo3d.ai/v3'

export function tripoBase(configured?: string) {
  const base = configured?.trim().replace(/\/+$/, '') || publicBase
  if (base === 'https://api.tripo3d.ai/v2') return publicBase
  if (base === 'https://api.tripo3d.com/v2') return 'https://openapi.tripo3d.com/v3'
  return base
}

export class TripoRest {
  readonly v3: boolean
  constructor(private base: string, private key: string, private signal: AbortSignal) {
    this.v3 = base.endsWith('/v3')
  }

  private async request(route: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const res = await fetch(this.base + route, {
      ...init, headers: { Authorization: 'Bearer ' + this.key, ...init?.headers },
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(60_000)])
    })
    if (!res.ok) throw new Error(`Tripo ${route} 请求失败（HTTP ${res.status}）`)
    const reply = await res.json() as { code?: number; data?: Record<string, unknown> }
    if (reply.code || !reply.data) throw new Error(`Tripo ${route} 响应无效（${reply.code ?? 'data'}）`)
    return reply.data
  }

  async balance() {
    await this.request(this.v3 ? '/account/balance' : '/openapi/user/balance')
  }

  async upload(file: string, model = false) {
    const ext = path.extname(file).slice(1).toLowerCase()
    let type = ext === 'jpg' ? 'jpeg' : ext
    const formats = model ? ['glb', 'fbx', 'obj', 'stl'] : ['png', 'jpeg', 'webp']
    if (!formats.includes(type)) throw new Error('Tripo 不支持此输入文件格式')
    let name = path.basename(file)
    let blob: Blob
    if (this.v3 && type === 'webp') {
      const png = await normalizeImagePng(await fs.promises.readFile(file))
      blob = new Blob([new Uint8Array(png)], { type: 'image/png' })
      name = path.parse(name).name + '.png'
      type = 'png'
    } else {
      blob = await fs.openAsBlob(file, { type: model ? 'application/octet-stream' : 'image/' + type })
    }
    if (this.v3 && blob.size > (model ? 150 : 20) * 1024 * 1024) throw new Error('文件超过 Tripo 上传大小限制')
    const form = new FormData()
    form.append('file', blob, name)
    const data = await this.request(this.v3 ? '/files' : '/openapi/upload/sts', { method: 'POST', body: form })
    const token = this.v3 ? data.file_token : data.image_token
    if (typeof token !== 'string' || !token) throw new Error('Tripo 未返回上传标识')
    return { type, file_token: token }
  }

  async generationArgs(tool: string, args: Record<string, unknown>) {
    const { image, images, views, prompt, model_version, ...common } = args
    const body: Record<string, unknown> = this.v3 ? { model: model_version, ...common } : { type: tool, model_version, ...common }
    if (tool === 'text_to_model') body.prompt = prompt
    if (typeof image === 'string') {
      const uploaded = await this.upload(image)
      if (this.v3) body.input = uploaded.file_token
      else body.file = uploaded
    }
    if (views || images) {
      // Tripo accepts front, left, back, right. A top view cannot fill the right slot.
      const v = views as Record<string, string> | undefined
      const slots = v ? [v.front, v.side, v.back, undefined] : images as string[]
      if (!slots[0] || slots.filter(Boolean).length < 2) throw new Error('多视图需要正面和至少一个侧面或背面')
      const uploaded = await Promise.all(Array.from({ length: 4 }, (_, i) => slots[i] ? this.upload(slots[i]!) : undefined))
      if (this.v3) body.inputs = uploaded.map(f => f?.file_token ?? '')
      else body.files = uploaded.map(f => f ?? {})
    }
    return body
  }

  async submit(route: string, body: Record<string, unknown>) {
    const data = await this.request(this.v3 ? route : '/openapi/task', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    if (typeof data.task_id !== 'string' || !data.task_id) throw new Error('Tripo 未返回任务 ID')
    return data.task_id
  }

  status(id: string) {
    return this.request((this.v3 ? '/tasks/' : '/openapi/task/') + encodeURIComponent(id))
  }
}
