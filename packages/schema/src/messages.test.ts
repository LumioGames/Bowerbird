import { describe, expect, it } from 'vitest'
import {
  AssetDetail, Issue, JobInfo, LocalizedMessage, RenderResultFields, createMessageTag, decodeMessage, encodeMessage,
  formatMessage, joinMessages, localizeMessage, materializeMessage, messageOf, messageSource, msg
} from './index.js'

describe('message templates', () => {
  const t = createMessageTag({
    '从 {0} 移到 {1}': 'To {1} from {0}',
    '根目录': 'root',
    '、': ', ',
    '失败：{0}': 'Failed: {0}'
  })

  it('keeps the key and unexpanded arguments, and substitutes only once', () => {
    const path = '$&/{1}\n{0}'
    const value = t`从 ${path} 移到 ${2}`
    expect(value.template).toBe('从 {0} 移到 {1}')
    expect(value.args).toEqual([path, 2])
    expect(formatMessage(value)).toBe(`从 ${path} 移到 2`)
    expect(formatMessage(value, 'en-GB')).toBe(`To 2 from ${path}`)
    expect(formatMessage(t`未知 ${path}`, 'en')).toBe(`未知 ${path}`)
    expect(formatMessage(msg`根目录`, 'en')).toBe('根目录')
    expect(formatMessage('根目录', 'en')).toBe('根目录')
    expect(formatMessage(t`toString`, 'en')).toBe('toString')
  })

  it('binds dictionaries per package and checks their placeholder sets', () => {
    const other = createMessageTag({ 根目录: 'root folder' })
    expect(formatMessage(other`根目录`, 'ja')).toBe('root folder')
    expect(formatMessage(t`根目录`, 'ko')).toBe('root')
    expect(() => createMessageTag({ '从 {0} 移到 {1}': 'Move {0}' })).toThrow()
  })

  it('translates arguments and separators, retaining foreign errors verbatim', () => {
    const list = joinMessages([t`根目录`, 'a', 'b'], t`、`)
    const value = t`从 ${list} 移到 ${t`根目录`}`
    expect(formatMessage(value)).toBe('从 根目录、a、b 移到 根目录')
    expect(formatMessage(value, 'en')).toBe('To root from root, a, b')
    expect(formatMessage(t`失败：${new Error('EIO {0}')}`, 'en')).toBe('Failed: EIO {0}')
    expect(messageOf({ message: 'plain', errorI18n: { source: 'bad' } })).toBe('plain')
    expect(messageOf({ message: 'plain', messageTemplate: { template: '{0}', args: [{}] } })).toBe('plain')
    expect(messageOf(42)).toBe('42')
    expect(localizeMessage(materializeMessage(value), 'ko')).toBe('To root from root, a, b')
  })

  it('falls back to the original error if a foreign wrapper refers to itself', () => {
    const error = new Error('original')
    Object.assign(error, { messageTemplate: t`失败：${error}` })
    expect(formatMessage(error, 'en')).toBe('original')
  })
})

describe('stored messages', () => {
  const value = { source: '失败', translations: { ja: '失敗', en: 'Failed' } }
  it('uses the current language, English, then the source', () => {
    expect(localizeMessage(value, 'ja-JP')).toBe('失敗')
    expect(localizeMessage(value, 'ko')).toBe('Failed')
    expect(localizeMessage(value, 'zh')).toBe('失败')
    expect(localizeMessage({ source: '失败', translations: {} }, 'en')).toBe('失败')
    expect(localizeMessage('旧消息', 'en')).toBe('旧消息')
    const foreign = { source: 'Failed', sourceLocale: 'en', translations: { 'zh-CN': '失败' } } as const
    expect(localizeMessage(foreign, 'ja')).toBe('Failed')
    expect(messageSource(encodeMessage(foreign))).toBe('失败')
    const korean = { source: '실패', sourceLocale: 'ko', translations: { en: 'Failed' } } as const
    expect(messageSource(encodeMessage(korean))).toBe('실패')
  })

  it('round-trips with stable field and locale order, and compares by Chinese text', () => {
    const stored = encodeMessage(value)
    expect(stored).toBe('@bb-msg:1:{"source":"失败","translations":{"en":"Failed","ja":"失敗"}}')
    expect(decodeMessage(stored)).toEqual(value)
    expect(encodeMessage({ translations: { en: 'Failed', ja: '失敗' }, source: '失败' })).toBe(stored)
    expect(messageSource(stored)).toBe(messageSource('失败'))
    expect(messageSource(encodeMessage({ source: '失败', translations: { en: 'Failure' } }))).toBe('失败')
  })

  it.each([
    '', '旧消息', '{"dryRun":true,"preview":{"source":"x"}}', JSON.stringify(value),
    '@bb-msg:2:' + JSON.stringify(value), '@bb-msg:1:{', '@bb-msg:1:null', '@bb-msg:1:[]',
    '@bb-msg:1:{"source":"x"}', '@bb-msg:1:{"source":"x","translations":{"en":1}}',
    '@bb-msg:1:{"source":"x","translations":{"__proto__":"x"}}', '@bb-msg:1:{"source":"x","sourceLocale":"fr","translations":{}}',
    '@bb-msg:1:{"source":"x","translations":{"fr":"x"}}', '@bb-msg:1:{"source":"x","translations":{},"dryRun":true}'
  ])('preserves untagged text, machine data and invalid records (%s)', raw => {
    expect(encodeMessage(raw)).toBe(raw)
    expect(decodeMessage(raw)).toBe(raw)
    expect(messageSource(raw)).toBe(raw)
  })

  it('bounds each text and the serialized record without truncating legacy strings', () => {
    const long = 'x'.repeat(16_385)
    const oversized = { source: '原文', translations: { en: long } }
    expect(LocalizedMessage.safeParse(oversized).success).toBe(false)
    expect(encodeMessage(oversized)).toBe('原文')
    const t = createMessageTag({ '失败：{0}': 'Failed: {0}' })
    const wrapper = t`失败：${oversized}`
    expect(encodeMessage(wrapper)).toBe('失败：原文')
    expect(formatMessage(messageOf({ messageTemplate: wrapper }), 'en')).toBe(`Failed: ${long}`)
    expect(encodeMessage({ source: '原文', translations: { en: 1 } } as unknown as LocalizedMessage)).toBe('原文')
    const expanded = { source: '原文', translations: { en: '\u0000'.repeat(16_384) } }
    expect(LocalizedMessage.safeParse(expanded).success).toBe(false)
    const raw = '@bb-msg:1:' + JSON.stringify(expanded)
    expect(decodeMessage(raw)).toBe(raw)
    expect(encodeMessage(long)).toBe(long)
  })

  it('keeps legacy API strings and validates the optional fields, including open-ended issue details', () => {
    const failure = { error: value.source, errorI18n: value, failureReason: 'codec' }
    const job = { id: 'j', kind: 'create', status: 'failed', attempts: 1, outputs: [], createdAt: '', updatedAt: '' }
    expect(JobInfo.parse(job)).toEqual(job)
    expect(JobInfo.parse({ ...job, ...failure, message: '失败', messageI18n: value })).toMatchObject({ ...failure, messageI18n: value })
    expect(AssetDetail.shape.stages.parse([{ ...failure, stage: 'thumbnail', status: 'failed' }])[0]).toMatchObject(failure)
    expect(Issue.shape.details.parse({ ...failure, stage: 'probe', other: 1 })).toEqual({ ...failure, stage: 'probe', other: 1 })
    expect(RenderResultFields.parse({ error: 'old', retryable: false })).toEqual({ error: 'old', retryable: false })
    expect(RenderResultFields.parse({ ...failure, retryable: false })).toMatchObject(failure)
    expect(JobInfo.safeParse({ ...job, message: value }).success).toBe(false)
    expect(JobInfo.safeParse({ ...job, messageI18n: 'bad' }).success).toBe(false)
    expect(Issue.shape.details.safeParse({ errorI18n: 1 }).success).toBe(false)
    expect(RenderResultFields.safeParse({ errorI18n: { ...value, translations: { en: 1 } } }).success).toBe(false)
  })
})
