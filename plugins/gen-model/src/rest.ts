import fs from 'node:fs'
import path from 'node:path'
import { LocalizedError } from '@bowerbird/plugin-sdk'
import { materializeMessage } from '@bowerbird/schema'
import { msg } from './messages.en.js'
import {
  fetchGateway, gatewayDetail, gatewayObject, invalidGatewayUrl, isGatewayUrl, normalizeImagePng,
  readGatewayJson, unexpectedGatewayResponse
} from '@bowerbird/pipeline-kit'

const DEFAULT_BASE = 'https://openapi.tripo3d.ai/v3'

export function tripoBase(configured?: string): string {
  return configured?.trim().replace(/\/+$/, '') || DEFAULT_BASE
}

export class TripoRest {
  constructor(private base: string, private key: string, private signal: AbortSignal) {
    if (!isGatewayUrl(base)) throw new LocalizedError(invalidGatewayUrl)
  }

  private async request(route: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const res = await fetchGateway(this.base + route, {
      ...init,
      headers: { Authorization: 'Bearer ' + this.key, ...init?.headers },
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(60_000)])
    }, this.key)
    const reply = await readGatewayJson(res, this.key)
    const data = gatewayObject(reply?.data)
    if (res.ok && !reply?.code && data) return data
    const detail = gatewayDetail('tripo', reply, this.key)
    if (!detail) throw new LocalizedError(unexpectedGatewayResponse(res.status))
    // A polling route contains an untrusted task ID. The fixed endpoint name is sufficient here.
    const endpoint = route.startsWith('/tasks/') ? '/tasks' : route
    throw new LocalizedError(materializeMessage(msg`Tripo ${endpoint} 请求失败（HTTP ${res.status}）：${detail}`))
  }

  async balance() {
    await this.request('/account/balance')
  }

  async upload(file: string, model = false) {
    const ext = path.extname(file).slice(1).toLowerCase()
    let type = ext === 'jpg' ? 'jpeg' : ext
    const formats = model ? ['glb', 'fbx', 'obj', 'stl'] : ['png', 'jpeg', 'webp']
    if (!formats.includes(type)) throw new LocalizedError(materializeMessage(msg`Tripo 不支持此输入文件格式`))
    let name = path.basename(file)
    let blob: Blob
    if (type === 'webp') {
      const png = await normalizeImagePng(await fs.promises.readFile(file))
      blob = new Blob([new Uint8Array(png)], { type: 'image/png' })
      name = path.parse(name).name + '.png'
      type = 'png'
    } else {
      blob = await fs.openAsBlob(file, { type: model ? 'application/octet-stream' : 'image/' + type })
    }
    if (blob.size > (model ? 150 : 20) * 1024 * 1024) throw new LocalizedError(materializeMessage(msg`文件超过 Tripo 上传大小限制`))
    const form = new FormData()
    form.append('file', blob, name)
    const data = await this.request('/files', { method: 'POST', body: form })
    const token = data.file_token
    if (typeof token !== 'string' || !token) throw new LocalizedError(materializeMessage(msg`Tripo 未返回上传标识`))
    return { type, file_token: token }
  }

  async generationArgs(tool: string, args: Record<string, unknown>) {
    const { image, images, views, prompt, model_version, ...common } = args
    const body: Record<string, unknown> = { model: model_version, ...common }
    if (tool === 'text_to_model') body.prompt = prompt
    if (typeof image === 'string') {
      body.input = (await this.upload(image)).file_token
    }
    if (views || images) {
      // Tripo accepts front, left, back, right. A top view cannot fill the right slot.
      const v = views as Record<string, string> | undefined
      const slots = v ? [v.front, v.side, v.back, undefined] : images as string[]
      if (!slots[0] || slots.filter(Boolean).length < 2) throw new LocalizedError(materializeMessage(msg`多视图需要正面和至少一个侧面或背面`))
      const uploaded = await Promise.all(Array.from({ length: 4 }, (_, i) => slots[i] ? this.upload(slots[i]!) : undefined))
      body.inputs = uploaded.map(f => f?.file_token ?? '')
    }
    return body
  }

  async submit(route: string, body: Record<string, unknown>) {
    const data = await this.request(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    if (typeof data.task_id !== 'string' || !data.task_id) throw new LocalizedError(materializeMessage(msg`Tripo 未返回任务 ID`))
    return data.task_id
  }

  status(id: string) {
    return this.request('/tasks/' + encodeURIComponent(id))
  }
}
