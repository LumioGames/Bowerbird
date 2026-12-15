import { describe, expect, it } from 'vitest'
import { defineMessages, localizedMessage, translate } from './i18n'

const m = defineMessages({
  'zh-CN': { play: '播放', frameOf: '帧 {i} / {n}', only: '只有中文' },
  en: { play: 'Play', frameOf: 'Frame {i} / {n}' },
  ja: { play: '再生' }
})

describe('plugin messages', () => {
  it('renders all locales for a headless worker, including fallback and parameters', () => {
    expect(localizedMessage(m, 'play')).toEqual({ source: '播放', translations: { en: 'Play', ja: '再生', ko: 'Play' } })
    expect(localizedMessage(m, 'frameOf', { i: '$&{n}', n: 9 })).toEqual({
      source: '帧 $&{n} / 9',
      translations: { en: 'Frame $&{n} / 9', ja: 'Frame $&{n} / 9', ko: 'Frame $&{n} / 9' }
    })
  })
  it('uses the language, then English, then Chinese', () => {
    expect(translate(m, 'ja', 'play')).toBe('再生')
    expect(translate(m, 'ja', 'frameOf', { i: 2, n: 9 })).toBe('Frame 2 / 9')
    expect(translate(m, 'ko', 'only')).toBe('只有中文')
    expect(translate(m, 'zh-CN', 'frameOf', { i: 1, n: 3 })).toBe('帧 1 / 3')
  })
})
