import { describe, expect, it } from 'vitest'
import { createMessageTag, formatMessage, messageOf } from '@bowerbird/schema'
import { CoreError, type CallContext } from './contracts.js'

describe('CoreError', () => {
  const msg = createMessageTag({ '找不到 {0}': 'Missing {0}', '失败：{0}': 'Failed: {0}' })

  it('retains the original message, code and details for old and new callers', () => {
    const ctx: CallContext = { actor: 'user:test', isLocal: true }
    const template = msg`找不到 ${'a.png'}`
    const error = new CoreError('not_found', template, { id: 'a' })
    expect(error).toMatchObject({ name: 'CoreError', code: 'not_found', details: { id: 'a' }, message: '找不到 a.png' })
    expect(messageOf(error)).toBe(template)
    expect(formatMessage(messageOf(error), ctx.locale)).toBe(error.message)
    expect(formatMessage(messageOf(error), 'en')).toBe('Missing a.png')
    expect(messageOf(new CoreError('conflict', '旧消息'))).toBe('旧消息')
  })

  it('resolves nested errors at the output boundary, including errors from other bundles', () => {
    const inner = new CoreError('not_found', msg`找不到 ${'x'}`)
    const outer = new CoreError('conflict', msg`失败：${inner}`)
    const foreign = { message: outer.message, messageTemplate: outer.messageTemplate }
    expect(outer.message).toBe('失败：找不到 x')
    expect(formatMessage(messageOf(foreign), 'ko')).toBe('Failed: Missing x')
    expect(formatMessage(outer, 'en')).toBe('Failed: Missing x')
    expect(outer.message).toBe('失败：找不到 x')
  })

  it('keeps the original failure when an array slips through', () => {
    const error = new CoreError('validation_failed', msg`列表 ${['a', 'b'] as any}`)
    expect(error.message).toBe('列表 a,b')
  })

  it('keeps in-process arguments out of ordinary JSON logs', () => {
    const error = new CoreError('not_found', msg`找不到 ${1n}`)
    expect(formatMessage(error, 'en')).toBe('Missing 1')
    expect(JSON.parse(JSON.stringify(error))).toEqual({ name: 'CoreError', code: 'not_found' })
  })
})
