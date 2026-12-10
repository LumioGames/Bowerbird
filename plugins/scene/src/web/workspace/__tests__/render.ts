/**
 * Rendering the workspace parts in jsdom: @testing-library/react's `render` and `cleanup` (devDependencies of the
 * scene plugin, as in packages/web), React's own `act` for the events. Events are plain DOM events, which React picks
 * up at the root.
 */
import * as React from 'react'
import { act } from 'react'
import { cleanup as tlCleanup, render as tlRender } from '@testing-library/react'

// the events below go through React's own `act` too
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// jsdom has no ResizeObserver (Radix's checkbox measures itself); a silent one, as the shell's own tests use
;(globalThis as Record<string, unknown>).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }

export interface Rendered {
  container: HTMLElement
  rerender(node: React.ReactElement): void
  unmount(): void
}

export function render(node: React.ReactElement): Rendered {
  const r = tlRender(node)
  return { container: r.container, rerender: n => r.rerender(n), unmount: () => r.unmount() }
}

export function cleanup(): void { tlCleanup() }

const PointerCtor: typeof MouseEvent = (globalThis as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent

export const fire = {
  click(el: Element) { act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) }) },
  dblclick(el: Element) {
    act(() => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }))
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }))
    })
  },
  keyDown(el: Element, key: string, init: KeyboardEventInit = {}) {
    let ev!: KeyboardEvent
    act(() => { ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }); el.dispatchEvent(ev) })
    return ev
  },
  /** Type into a React-controlled input. */
  input(el: HTMLInputElement, value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  },
  wheel(el: Element, init: WheelEventInit) {
    let ev!: WheelEvent
    act(() => { ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }); el.dispatchEvent(ev) })
    return ev
  },
  pointerDown(el: Element, init: MouseEventInit = {}) {
    act(() => { el.dispatchEvent(new PointerCtor('pointerdown', { bubbles: true, cancelable: true, button: 0, ...init })) })
  },
  pointerMove(init: MouseEventInit = {}) {
    act(() => { window.dispatchEvent(new PointerCtor('pointermove', { bubbles: true, cancelable: true, ...init })) })
  },
  pointerUp(init: MouseEventInit = {}) {
    act(() => { window.dispatchEvent(new PointerCtor('pointerup', { bubbles: true, cancelable: true, ...init })) })
  }
}

/** Give every element a layout box (jsdom has none): `width` × `height` at the page's left edge. */
export function fakeLayout(width: number, height: number): () => void {
  const proto = HTMLElement.prototype
  const saved = {
    cw: Object.getOwnPropertyDescriptor(proto, 'clientWidth'),
    ch: Object.getOwnPropertyDescriptor(proto, 'clientHeight'),
    rect: proto.getBoundingClientRect
  }
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return width } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get() { return height } })
  proto.getBoundingClientRect = function () { return { left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0, toJSON() { return {} } } as DOMRect }
  return () => {
    if (saved.cw) Object.defineProperty(proto, 'clientWidth', saved.cw); else delete (proto as { clientWidth?: number }).clientWidth
    if (saved.ch) Object.defineProperty(proto, 'clientHeight', saved.ch); else delete (proto as { clientHeight?: number }).clientHeight
    proto.getBoundingClientRect = saved.rect
  }
}

/** A 2D context that records the calls a test cares about (jsdom has no canvas). */
export function recordingContext(calls: Array<[string, unknown[]]> = []): { ctx: CanvasRenderingContext2D; calls: Array<[string, unknown[]]> } {
  const state: Record<string, unknown> = { fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1, lineWidth: 1, font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic' }
  const ctx = new Proxy(state, {
    get(target, key: string) {
      if (key in target) return target[key]
      if (key === 'measureText') return (s: string) => ({ width: s.length * 6 })
      if (key === 'createPattern') return () => ({})
      return (...args: unknown[]) => { calls.push([key, args]) }
    },
    set(target, key: string, value) { target[key] = value; return true }
  }) as unknown as CanvasRenderingContext2D
  return { ctx, calls }
}
