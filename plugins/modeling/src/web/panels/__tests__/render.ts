/**
 * Rendering the panels in jsdom: @testing-library/react's `render` and `cleanup` (devDependencies of the plugin), React's
 * own `act` for the events. Events are plain DOM events, which React picks up at the root. Also the made-up model, steps
 * and part the tests share.
 */
import * as React from 'react'
import { act } from 'react'
import { cleanup as tlCleanup, render as tlRender } from '@testing-library/react'
import type { BuiltMesh, BuiltModel, BuiltNode, PartStats, SourceSite, StepRecord } from '@bowerbird/modeling-kernel/contract'

// the events below go through React's own `act` too
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
// jsdom has no ResizeObserver (Radix's slider measures itself); a silent one, as the shell's own tests use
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

export const fire = {
  click(el: Element) { act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) }) },
  keyDown(el: Element, key: string, init: KeyboardEventInit = {}) {
    let ev!: KeyboardEvent
    act(() => { ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }); el.dispatchEvent(ev) })
    return ev
  },
  /** Type into a React-controlled input or text area. */
  input(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    act(() => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  },
  focus(el: HTMLElement) { act(() => { el.focus() }) },
  blur(el: HTMLElement) { act(() => { el.blur() }) }
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function mesh(): BuiltMesh {
  return {
    positions: new Float32Array(0), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0),
    triFace: new Uint32Array(0), faces: [], edges: new Float32Array(0), edgeNames: []
  }
}

function node(name: string, path: string, parent: number | null, kind: BuiltNode['kind'], material: number | null = null): BuiltNode {
  return {
    name, path, parent, kind, matrix: IDENTITY, mesh: kind === 'part' ? mesh() : null, material: kind === 'part' ? material : null,
    joint: kind === 'joint' ? { kind: 'hinge', axis: [0, 1, 0], range: [0, 1.5] } : null
  }
}

/**
 * A stool: the seat (oak) with an anchor on it, a group of two legs (one of pine, which is only named; one with no
 * material) and a hinge. The anchor comes last in `nodes`, so the tree order is not the array's.
 */
export function sampleModel(): BuiltModel {
  return {
    name: 'stool',
    params: { height: 0.45 },
    nodes: [
      node('stool', '', null, 'group'),
      node('seat', 'seat', 0, 'part', 0),
      node('legs', 'legs', 0, 'group'),
      node('front', 'legs.front', 2, 'part', 1),
      node('back', 'legs.back', 2, 'part', null),
      node('hinge', 'hinge', 0, 'joint'),
      node('top', 'seat.top', 1, 'anchor')
    ],
    materials: [
      { name: 'oak', color: '#8a5a2b', roughness: 0.7, metallic: 0, colorImage: null, normalImage: null, defined: true },
      { name: 'pine', color: '#8c8c8c', roughness: 0.8, metallic: 0, colorImage: null, normalImage: null, defined: false }
    ],
    images: [],
    bounds: { min: [-0.16, 0, -0.16], max: [0.16, 0.45, 0.16] }
  }
}

const site = (line: number): SourceSite => ({ file: 'modeling/stool.model.ts', line, column: 5 })

/** Steps of three parts' worth: the seat's are not all together, one step is of no part, one has no site. */
export function sampleSteps(): StepRecord[] {
  return [
    { index: 0, op: 'cylinder', label: "cylinder('seat', p.seat, 0.03)", site: site(6), parts: ['seat'] },
    { index: 1, op: 'bevel', label: "bevel(seat, 'top', 0.004)", site: site(7), parts: ['seat'] },
    { index: 2, op: 'box', label: "box('leg', 0.03, p.height - 0.03, 0.03)", site: site(9), parts: ['leg'] },
    { index: 3, op: 'material', label: 'material(leg, oak)', site: site(10), parts: ['leg'] },
    { index: 4, op: 'at', label: 'at(seat, local(leg, { y: p.height - 0.03 }))', site: site(11), parts: ['seat', 'leg'] },
    { index: 5, op: 'assembly', label: "assembly('stool', [seat, leg])", site: null, parts: [] }
  ]
}

export function samplePart(): PartStats {
  return { path: 'seat', material: 'oak', bounds: { min: [-0.16, 0.42, -0.16], max: [0.16, 0.45, 0.16] }, faces: 3, triangles: 128 }
}

export const SITE = site(6)
