/**
 * Where the scene's timeline is, for the parts of the page that follow it every frame (the timeline, the details):
 * a small store they subscribe to, so a frame re-renders them and not the whole viewer.
 */
import * as React from 'react'

/** Where a scene's timeline is: its time, whether it plays, the shot there and the camera drawing it. */
export interface SceneMoment {
  time: number
  playing: boolean
  /** The shot playing (its name), or null. */
  shot: string | null
  /** The path of the scene camera drawing it; null: a free camera. */
  camera: string | null
  /** The camera follows the shots (nothing picked by hand). */
  following: boolean
  projection: 'persp' | 'ortho'
  fov: number
}

const NO_MOMENT: SceneMoment = { time: 0, playing: false, shot: null, camera: null, following: true, projection: 'persp', fov: 35 }

export class MomentStore {
  private current: SceneMoment = NO_MOMENT
  private readonly subs = new Set<() => void>()

  readonly get = (): SceneMoment => this.current
  readonly subscribe = (fn: () => void): (() => void) => { this.subs.add(fn); return () => { this.subs.delete(fn) } }

  set(m: SceneMoment): void {
    const c = this.current
    if (c.time === m.time && c.playing === m.playing && c.shot === m.shot && c.camera === m.camera && c.following === m.following && c.projection === m.projection && c.fov === m.fov) return
    this.current = m
    for (const fn of [...this.subs]) fn()
  }
}

/** One part of the moment (re-rendering only when it changes). */
export function useMomentPart<V>(store: MomentStore, part: (m: SceneMoment) => V): V {
  const get = () => part(store.get())
  return React.useSyncExternalStore(store.subscribe, get, get)
}
