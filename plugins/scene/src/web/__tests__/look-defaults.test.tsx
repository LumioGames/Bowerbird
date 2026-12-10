/**
 * The scene viewer does not write the model plugin's settings (closeout finding 8): the look on screen can become
 * this scene's default; the folder and library defaults are a link to the model plugin's settings page.
 */
import fs from 'node:fs'
import path from 'node:path'
import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LookDefaults } from '../viewer/LookDefaults'
import { cleanup, fire, render } from '../workspace/__tests__/render'

afterEach(cleanup)

describe('the look\'s defaults in the scene viewer', () => {
  it('this scene\'s default, and a link to the model plugin\'s settings for the folder and library ones', () => {
    const navigate = vi.fn()
    const save = vi.fn()
    const { container } = render(<LookDefaults shell={{ navigate }} canSave busy={false} onSaveScene={save} />)
    const scene = container.querySelector<HTMLButtonElement>('[data-look-scene-default]')!
    expect(scene.textContent).toBe('设为这个场景的默认')
    fire.click(scene)
    expect(save).toHaveBeenCalledTimes(1)
    const link = container.querySelector<HTMLButtonElement>('[data-model-settings]')!
    expect(link.textContent).toContain('「3D 模型」插件的设置')
    fire.click(link)
    expect(navigate).toHaveBeenCalledWith({ to: 'settings', section: 'bowerbird.model' })
    // nothing in the component offers a folder or library write
    expect(container.querySelectorAll('button')).toHaveLength(2)
  })

  it('this scene\'s default is off for a look the file cannot name, or while saving', () => {
    const { container, rerender } = render(<LookDefaults shell={{ navigate: vi.fn() }} canSave={false} busy={false} onSaveScene={vi.fn()} />)
    expect(container.querySelector<HTMLButtonElement>('[data-look-scene-default]')!.disabled).toBe(true)
    rerender(<LookDefaults shell={{ navigate: vi.fn() }} canSave busy onSaveScene={vi.fn()} />)
    expect(container.querySelector<HTMLButtonElement>('[data-look-scene-default]')!.disabled).toBe(true)
  })

  it('no part of the scene plugin\'s web side writes library settings of another plugin', () => {
    const dir = path.join(import.meta.dirname, '..')
    const files: string[] = []
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === '__tests__') continue
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name)) files.push(p)
      }
    }
    walk(dir)
    const writers = files.filter(f => /putLibrarySettings/.test(fs.readFileSync(f, 'utf8')))
    expect(writers.map(f => path.relative(dir, f))).toEqual([])
  })
})
