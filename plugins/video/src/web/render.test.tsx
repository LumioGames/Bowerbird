import { expect, it, vi } from 'vitest'
import { openVideo } from './render.js'

it.each([3, 4])('reports an unsupported codec in every language on an English page (code %i)', async code => {
  const lang = document.documentElement.lang
  document.documentElement.lang = 'en'
  const video = document.createElement('video')
  const create = vi.spyOn(document, 'createElement').mockReturnValueOnce(video)
  video.load = vi.fn()
  Object.defineProperty(video, 'error', { value: { code } })
  try {
    const result = openVideo('test.mov', 'ProRes 4444')
    video.dispatchEvent(new Event('error'))
    const message = '这台电脑的浏览器放不了这种视频（ProRes 4444）'
    await expect(result).rejects.toMatchObject({
      message, retryable: false, errorI18n: { source: message, translations: {
        en: "This computer's browser cannot play this video (ProRes 4444)",
        ja: 'このコンピュータのブラウザではこの形式の動画を再生できません（ProRes 4444）',
        ko: '이 컴퓨터의 브라우저에서는 이런 동영상을 재생할 수 없어요(ProRes 4444)'
      } }
    })
  } finally {
    create.mockRestore()
    document.documentElement.lang = lang
  }
})
