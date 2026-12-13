/**
 * The step list: steps grouped by their first part, each row its number, label and line; the current step outlined,
 * the failed one red with its sentence;「回到最后」.
 */
import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelError } from '@bowerbird/modeling-kernel/contract'
import { StepList, type StepListProps } from '../StepList'
import { cleanup, fire, render, sampleSteps } from './render'

afterEach(cleanup)

function setup(over: Partial<StepListProps> = {}) {
  const props: StepListProps = { steps: sampleSteps(), current: null, error: null, onStep: vi.fn(), ...over }
  const r = render(<StepList {...props} />)
  const row = (i: number) => r.container.querySelector<HTMLElement>(`[data-step="${i}"]`)
  const groups = () => [...r.container.querySelectorAll<HTMLElement>('[data-step-group]')].map(g => ({
    part: g.dataset.stepGroup,
    steps: [...g.querySelectorAll<HTMLElement>('[data-step]')].map(el => Number(el.dataset.step))
  }))
  const toEnd = () => [...r.container.querySelectorAll('button')].find(b => b.textContent === '回到最后')!
  return { ...r, props, row, groups, toEnd }
}

const ERROR: ModelError = {
  code: 'NAME-005', message: "第 10 行：材质 oka 不存在。现有的材质：oak。是不是要写 oak？",
  site: { file: 'modeling/stool.model.ts', line: 10, column: 5 }, step: 3, names: ['oak'], closest: 'oak'
}

describe('StepList', () => {
  it('groups the steps by their first part, in the order the parts first come', () => {
    const { groups } = setup()
    expect(groups()).toEqual([
      { part: 'seat', steps: [0, 1, 4] },
      { part: 'leg', steps: [2, 3] },
      { part: '', steps: [5] }
    ])
  })

  it('each row is its number, its label and its line', () => {
    const { row } = setup()
    const r = row(1)!
    expect(r.querySelector('[data-step-number]')!.textContent).toBe('2')
    expect(r.querySelector('[data-step-label]')!.textContent).toBe("bevel(seat, 'top', 0.004)")
    expect(r.querySelector('[data-step-line]')!.textContent).toBe('7')
    expect(row(5)!.querySelector('[data-step-line]')).toBeNull()
  })

  it('a click goes to that step', () => {
    const s = setup()
    fire.click(s.row(2)!.querySelector('button')!)
    expect(s.props.onStep).toHaveBeenCalledWith(2)
  })

  it('outlines the current step and dims the ones not done yet', () => {
    const { row } = setup({ current: 1 })
    expect(row(1)!.querySelector('button')!.getAttribute('aria-current')).toBe('step')
    expect(row(1)!.dataset.current).toBe('true')
    expect(row(0)!.dataset.current).toBeUndefined()
    expect(row(0)!.dataset.later).toBeUndefined()
    expect(row(2)!.dataset.later).toBe('true')
  })

  it('「回到最后」 empties the current step; there is nothing to go back to at the end', () => {
    const s = setup({ current: 2 })
    fire.click(s.toEnd())
    expect(s.props.onStep).toHaveBeenCalledWith(null)
    s.rerender(<StepList {...s.props} current={null} />)
    expect(s.toEnd().disabled).toBe(true)
  })

  it('the failed step is red and carries the sentence', () => {
    const { row, container } = setup({ steps: sampleSteps().slice(0, 4), error: ERROR })
    expect(row(3)!.dataset.error).toBe('true')
    expect(row(3)!.textContent).toContain(ERROR.message)
    expect(row(2)!.dataset.error).toBeUndefined()
    expect(container.querySelectorAll('[data-step-error]').length).toBe(1)
  })

  it('an error of no step in the list is said below the steps', () => {
    const { container } = setup({ steps: sampleSteps().slice(0, 2), error: { ...ERROR, step: null, code: 'syntax', message: '第 3 行：少了一个右括号' } })
    const e = container.querySelector<HTMLElement>('[data-step-error]')!
    expect(e.closest('[data-step]')).toBeNull()
    expect(e.textContent).toContain('少了一个右括号')
  })

  it('says so when there are no steps', () => {
    const { container } = setup({ steps: [] })
    expect(container.textContent).toContain('还没有步骤')
  })
})
