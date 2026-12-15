import { isDeepStrictEqual } from 'node:util'
import { joinMessages, type MessageTemplate } from '@bowerbird/schema'
import { CoreError } from '../contracts.js'
import { msg } from '../messages.en.js'
import type { Setting } from './manifest.js'

function invalid(p: Setting, value: unknown): MessageTemplate | undefined {
  if (Array.isArray(p.enum) && !p.enum.some(option => isDeepStrictEqual(option, value))) return msg`可选值：${joinMessages(p.enum.map(option => typeof option === 'string' ? option : JSON.stringify(option)), msg`、`)}`
  if (p.type === 'string' && typeof value !== 'string') return msg`需要字符串`
  if (p.type === 'boolean' && typeof value !== 'boolean') return msg`需要布尔值（true 或 false）`
  if (p.type === 'array' && !Array.isArray(value)) return msg`需要数组`
  if (p.type === 'number' && !Number.isFinite(value)) return msg`需要数字`
  if (p.type === 'integer' && !Number.isInteger(value)) return msg`需要整数`
  if (typeof value === 'number') {
    if (typeof p.minimum === 'number' && value < p.minimum) return msg`最小值为 ${p.minimum}`
    if (typeof p.maximum === 'number' && value > p.maximum) return msg`最大值为 ${p.maximum}`
  }
}

export function checkSetting(key: string, p: Setting, value: unknown): void {
  const reason = invalid(p, value)
  if (reason) throw new CoreError('validation_failed', msg`设置项「${key}」无效：${reason}`, { key })
}

export function settingValue(p: Setting, value: unknown): unknown {
  return value === undefined || invalid(p, value) ? p.default : value
}
