import { describe, expect, it } from 'vitest'
import { formatMessage, messageOf } from '@bowerbird/schema'
import { LocalizedError, jobMessage, type ActionResult, type JobContext } from './index.js'

describe('plugin job messages', () => {
  it('accepts old progress and action results, including dry-run JSON, alongside localized messages', () => {
    const calls: unknown[] = []
    const job: Pick<JobContext, 'progress'> = { progress(...args) { calls.push(args) } }
    const preview = JSON.stringify({ dryRun: true, preview: 'p' })
    const action = { label: '打开', page: 'view' }
    const legacy: ActionResult = { message: '完成' }
    const message = jobMessage('进度', { en: 'Progress' })
    const result: ActionResult = { message }
    job.progress(0)
    job.progress(0.1, legacy.message)
    job.progress(0.2, result.message, action)
    job.progress(1, preview)
    expect(calls).toEqual([[0], [0.1, '完成'], [0.2, { source: '进度', translations: { en: 'Progress' } }, action], [1, preview]])
  })

  it('carries translations on an ordinary Error without relying on a class identity', () => {
    const value = jobMessage('失败', { en: 'Failed' })
    const error = new LocalizedError(value)
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe('失败')
    expect(error.errorI18n).toEqual(value)
    expect(formatMessage(messageOf({ errorI18n: value, message: error.message }), 'en')).toBe('Failed')
    expect(formatMessage(error, 'ja')).toBe('Failed')
    expect(messageOf(new Error('EIO'))).toBe('EIO')
  })
})
