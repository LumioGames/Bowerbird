import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from '../helpers/test'
import { idOf, startBB, waitReady } from '../helpers/b-server'
import { browseFolder, cell, dialog, toast } from '../helpers/b-ui'
import { contextMenu, openNewMenu, viewRow } from '../helpers/a-app'
import type { Bowerbird } from '../helpers/server'
// @ts-expect-error — the sample generator is plain JS
import { buildChest, writeGlb } from '../../fixtures/scripts/lib/models.mjs'
// @ts-expect-error — the sample generator is plain JS
import { svgToPng } from '../../fixtures/scripts/lib/images.mjs'

let bb: Bowerbird

test.beforeAll(async () => {
  bb = await startBB({ library: 'empty' })
  fs.writeFileSync(path.join(bb.root, 'crate.glb'), writeGlb(buildChest({ name: 'crate' })))
  fs.writeFileSync(path.join(bb.root, 'tile.png'), await svgToPng('<svg width="32" height="32" xmlns="http://www.w3.org/2000/svg"><rect width="32" height="32" fill="red"/></svg>'))
  await waitReady(bb, 2)
})
test.afterAll(async () => { await bb?.stop() })

test('新建空场景，放进模型并从提示条打开场景', async ({ page }) => {
  await browseFolder(page, bb, '')
  const ready = async (name: string) => {
    const id = await idOf(bb, name)
    await expect.poll(async () => (await bb.api.assets.get(bb.lib, id)).thumbState, { timeout: 60_000 }).toBe('ready')
    await expect(cell(page, name).locator('[data-thumb-box] img')).toBeVisible()
  }
  await ready('crate.glb')
  await ready('tile.png')
  const issues = async () => (await bb.api.libraries.get(bb.lib)).stats.issueAssets
  const before = await issues()
  const menu = await openNewMenu(page)
  await menu.getByRole('menuitem', { name: /新建场景/ }).click()
  await dialog(page).getByRole('button', { name: '开始' }).click()
  await expect(page).toHaveURL(/\/asset\//)
  await browseFolder(page, bb, '')
  const scene = '新场景.scene.json'
  await ready(scene)
  const id = await idOf(bb, scene)
  expect((await bb.api.assets.get(bb.lib, id)).issues).toEqual([])
  await viewRow(page, 'issues').click()
  await expect(page).toHaveURL(/\/issues/)
  await expect(before ? page.getByText(new RegExp(`^${before} 个资产 ·`)) : page.getByText('资产库没有问题')).toBeVisible()
  expect(await issues()).toBe(before)

  await browseFolder(page, bb, '')
  const imageId = await idOf(bb, 'tile.png')
  const loaded = page.waitForResponse(r => r.url().includes('/actions?') && r.url().includes(imageId))
  const imageMenu = await contextMenu(page, cell(page, 'tile.png'))
  const response = await loaded
  expect(response.ok()).toBe(true)
  expect((await response.json()).actions).not.toContainEqual(expect.objectContaining({ id: 'bowerbird.scene:place' }))
  await expect(imageMenu.getByRole('menuitem', { name: /放进场景/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  const modelMenu = await contextMenu(page, cell(page, 'crate.glb'))
  await modelMenu.getByRole('menuitem', { name: /放进场景…/ }).click()
  await dialog(page).getByRole('radio', { name: /新场景/ }).click()
  await dialog(page).getByRole('button', { name: '选择', exact: true }).click()
  await toast(page, '已把 1 个模型放进').getByRole('button', { name: '打开' }).click()
  await expect(page).toHaveURL(new RegExp('/asset/' + id))
  await expect(page.locator('[data-scene-outliner] [role=treeitem][data-path="crate"]')).toBeVisible()
})
