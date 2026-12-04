import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TagInput } from './blocks'

afterEach(() => { cleanup() })

describe('TagInput autocomplete (ADR-103)', () => {
  const suggestions = [
    { name: '3D设定图', count: 12, aliases: ['3d-sheet'] },
    { name: '揭晓鱼卡', count: 8 },
    { name: '角色', count: 20 }
  ]

  it('suggests matching existing tags (including spacing variants and aliases) while typing and adds the canonical tag on click', () => {
    const onAdd = vi.fn()
    render(<TagInput placeholder="添加标签" onAdd={onAdd} suggestions={suggestions} existing={new Set(['角色'])} />)
    const input = screen.getByPlaceholderText('添加标签')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '3D 设定' } })

    const option = screen.getByRole('option', { name: /3D设定图/ })
    expect(option).toBeTruthy()
    // already-present tag is excluded
    expect(screen.queryByRole('option', { name: /角色/ })).toBeNull()

    fireEvent.mouseDown(option)
    expect(onAdd).toHaveBeenCalledWith('3D设定图')
    expect((input as HTMLInputElement).value).toBe('')
  })

  it('matches aliases and suggests the canonical tag name', () => {
    const onAdd = vi.fn()
    render(<TagInput placeholder="添加标签" onAdd={onAdd} suggestions={suggestions} />)
    const input = screen.getByPlaceholderText('添加标签')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '3d-sheet' } })

    const option = screen.getByRole('option', { name: /3D设定图/ })
    fireEvent.mouseDown(option)
    expect(onAdd).toHaveBeenCalledWith('3D设定图')
  })
})
