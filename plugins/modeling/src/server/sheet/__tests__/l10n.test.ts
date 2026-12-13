/**
 * The modeling plugin's text for the shell in every language (ADR-061), as tests/contract/plugin-text.test.ts checks
 * the other built-in plugins: each manifest string, each string `activate()` registers (the blockout creator's name,
 * form and input role) and the blockout job's fixed messages and message shapes.
 */
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPluginForTest, manifestStrings, manifestTextProblems, registeredStrings } from '@bowerbird/plugin-sdk/testing'

const DIR = path.resolve(import.meta.dirname, '../../../..')

/** What a blockout job says, as the shell receives it. */
const JOB_TEXT = [
  '正在量 chest_id.png', '已生成 chest.model.ts：3 个部件', '试运行：会在 props/chest 生成 chest.model.ts，3 个部件',
  'ID 图所属的设计对象没有写目标尺寸', '这张图没有标四视图的格子',
  'chest_id.png 没有部件清单：在它的 bowerbird-modeling.parts 里写上每种颜色是哪个部件',
  'chest_id.png 的部件清单有问题：部件清单第 4 项的名字「Lid」不合格',
  '只能替换模型源：work/old_chest.model.ts 不是', 'props/chest 里已经有 chest.model.ts：换一个名字（参数 name），或用 --replace 替换它',
  '当前内核版本不支持替换已有资产', '试运行：会替换 work/old_chest.model.ts，3 个部件', '已替换 work/old_chest.model.ts：3 个部件'
]

describe('modeling plugin text in every language', () => {
  it('manifest, blockout and its job messages are translated', async () => {
    const p = await loadPluginForTest(DIR)
    const reg = registeredStrings(p.ctx.registered)
    for (const s of ['粗模', 'id-map', '名字']) expect(reg).toContain(s)
    expect(manifestStrings(p.manifest)).toEqual(expect.arrayContaining(['四视图一致性容差（%）']))
    expect(manifestTextProblems(p.manifest, [...manifestStrings(p.manifest), ...reg, ...JOB_TEXT])).toEqual([])
  })
})
