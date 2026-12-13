/**
 * The sandbox's worker (dist/sandbox-worker.js, scripts/build-worker.mjs): the only place a model source is evaluated
 * (ADR-122). The sandbox frame starts one per run from a blob: URL and posts it one `RunInput`; it answers with the
 * `RunOutcome` (typed arrays transferred) and the frame ends it. Before the run, the time a source can read is fixed
 * and unseeded random numbers are refused (execute.ts `sealClocks`), and the network block is checked before any source
 * is touched (self-check.ts, ADR-127). sucrase and the kernel are bundled in here only.
 */
import * as kernel from '@bowerbird/modeling-kernel'
import { runModel } from '@bowerbird/modeling-kernel/run/run-model'
import type { RunInput, RunOutcome } from '@bowerbird/modeling-kernel/contract'
import { execute, sealClocks, transferables } from './execute.js'
import { KERNEL_SPECIFIER } from './link.js'
import { checkNetworkCut } from './self-check.js'

const builtins: Record<string, unknown> = { [KERNEL_SPECIFIER]: kernel }
let started = false

self.onmessage = (event: MessageEvent<RunInput>) => {
  if (started) return                                    // one run per worker
  started = true
  const now = sealClocks(self as unknown as Parameters<typeof sealClocks>[0])
  const checkNetwork = () => checkNetworkCut(self as unknown as Parameters<typeof checkNetworkCut>[0])
  const outcome = execute(event.data, { builtins, runModel, now, checkNetwork })
  answer(outcome)
}

function answer(outcome: RunOutcome): void {
  try {
    self.postMessage(outcome, transferables(outcome))
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e)
    const fallback: RunOutcome = {
      ok: false,
      error: { code: 'thrown', message: `运行的结果传不出沙箱（${reason}）：结果里有不能复制的东西，这是建模内核的问题，不是源写错了。`, site: null, step: null },
      steps: [],
      ms: outcome.ms
    }
    self.postMessage(fallback)
  }
}
