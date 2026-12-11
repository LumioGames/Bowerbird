import * as React from 'react'
import { useShell, type FileSource } from '@bowerbird/plugin-sdk/web'
import { useT } from '../i18n'
import { NoWebGLError, describeFailure } from '@bowerbird/three-kit/web/failure'
import { StageLooks } from '@bowerbird/three-kit/web/lookdev/looks'
import { rememberShell } from '@bowerbird/three-kit/web/lookdev/shell'
import { lookdevStore } from '@bowerbird/three-kit/web/lookdev/store'
import { analyze } from '@bowerbird/three-kit/web/three/analyze'
import { getHub, pixelRatio } from '@bowerbird/three-kit/web/three/hub'
import { loadModel } from '@bowerbird/three-kit/web/three/load'
import { ModelStage } from '@bowerbird/three-kit/web/three/stage'
import { initialState, ViewerEngine } from '@bowerbird/three-kit/web/viewer/engine'
import { Seg } from '@bowerbird/three-kit/web/viewer/ui'

const channels = ['full', 'wire', 'normal', 'uv'] as const

export function CandidateViewer({ name, url }: { name: string; url: string }) {
  const shell = useShell()
  const tr = useT()
  const element = React.useRef<HTMLCanvasElement>(null)
  const engine = React.useRef<ViewerEngine | null>(null)
  const [channel, setChannel] = React.useState<typeof channels[number]>('full')
  const [error, setError] = React.useState<unknown>(null)
  const [ready, setReady] = React.useState(false)

  React.useEffect(() => {
    const canvas = element.current
    const hub = getHub()
    if (!canvas || !hub) { setError(new NoWebGLError()); return }
    rememberShell(shell)
    lookdevStore.attach(shell)
    const abort = new AbortController()
    const view = new ViewerEngine(hub, canvas, { ...initialState(true), turn: false }, { compact: true, pixelRatio })
    engine.current = view
    const resize = () => view.resize(canvas.clientWidth, canvas.clientHeight)
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()
    const source: FileSource = {
      url, version: null, slotUrl: () => null, fetchSlot: async () => null,
      bundleUrl: () => { throw new Error('Candidate has no bundle files') },
      fetch: async signal => {
        const res = await fetch(url, { signal })
        if (!res.ok) throw new Error('HTTP ' + res.status)
        return res.arrayBuffer()
      }
    }
    void loadModel(source, name, { signal: abort.signal }).then(model => {
      if (abort.signal.aborted) { model.dispose(); return }
      const stage = new ModelStage(model, analyze(model))
      view.looks = new StageLooks(hub, stage, { name, path: name, tags: [] }, shell, {
        onReady: () => view.invalidate(), onError: (_id, e) => { if (!abort.signal.aborted) setError(e) }
      })
      view.attach(stage)
      setReady(true)
    }).catch(e => { if (!abort.signal.aborted) setError(e) })
    return () => { abort.abort(); observer.disconnect(); view.dispose(); engine.current = null }
  }, [name, url, shell])

  return <div className="relative size-full min-h-0 overflow-hidden">
    <canvas ref={element} aria-label={name} aria-busy={!ready && !error} className="absolute inset-0 size-full touch-none"
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); engine.current?.pointerDown(e.clientX, e.clientY, e.shiftKey) }}
      onPointerMove={e => engine.current?.pointerMove(e.clientX, e.clientY)}
      onLostPointerCapture={() => engine.current?.pointerUp()} onWheel={e => engine.current?.wheel(e.deltaY)}
      onDoubleClick={() => engine.current?.frameAll()} />
    {error ? <p role="status" className="absolute inset-x-4 top-1/2 text-center text-xs text-ink-2">{describeFailure(error, tr).title}</p> :
      ready && <div className="absolute inset-x-0 bottom-3 flex justify-center">
        <Seg value={channel} label={tr('channel')} items={channels.map(ch => ({ value: ch, label: tr(`ch.${ch}`) }))}
          onChange={ch => { setChannel(ch); const v = engine.current; if (v) v.setState({ ...v.st, ch }) }} />
      </div>}
  </div>
}
