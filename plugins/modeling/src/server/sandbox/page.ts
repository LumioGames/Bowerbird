/**
 * The sandbox frame's page, served by this plugin's own route (ADR-126): the shell holds it in an
 * `<iframe sandbox="allow-scripts">`, and its policy comes in this response's header, so it does not inherit the shell
 * page's policy. The text is fixed: nothing from the request or the library goes into it.
 *
 * Its one inline script passes messages (the names of plugins/modeling/src/web/sandbox/protocol.ts): it says `ready` to
 * its parent, keeps the worker's text from `init` as a blob: URL, starts a new Worker for each `run` and hands it the
 * input (typed arrays transferred), sends back the Worker's answer as `result` with the run's id and ends that Worker;
 * a Worker that fails is a `worker` result, one still going at the run's time limit is ended and is a `timeout`
 * result; `cancel` ends a Worker without an answer. It listens to its parent only, and does nothing as a top-level
 * page. The script never makes code out of a string: the Worker does that, for the model sources only (ADR-122).
 */
import type { Route } from '@bowerbird/plugin-sdk'

/** 沙箱页面响应头里的策略，一字不改（ADR-126）。 */
export const SANDBOX_POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:"

/** The frame's script. Plain old JavaScript in a string: it is never compiled with the plugin. */
const SCRIPT = `
(function () {
  'use strict';
  var host = window.parent;
  if (!host || host === window) return;
  var workerUrl = null;
  var runs = new Map();

  function buffersIn(value) {
    var found = new Set();
    var seen = new Set();
    var stack = [value];
    while (stack.length > 0) {
      var v = stack.pop();
      if (v === null || typeof v !== 'object' || seen.has(v)) continue;
      seen.add(v);
      if (ArrayBuffer.isView(v)) { if (v.buffer instanceof ArrayBuffer) found.add(v.buffer); continue; }
      if (v instanceof ArrayBuffer) { found.add(v); continue; }
      var keys = Object.keys(v);
      for (var i = 0; i < keys.length; i++) stack.push(v[keys[i]]);
    }
    return Array.from(found);
  }

  function failure(code, message, ms) {
    return { ok: false, error: { code: code, message: message, site: null, step: null }, steps: [], ms: ms };
  }

  function answer(id, outcome) {
    var message = { type: 'result', id: id, outcome: outcome };
    var transfer = [];
    try { transfer = buffersIn(outcome); } catch (e) { transfer = []; }
    try {
      host.postMessage(message, '*', transfer);
    } catch (e) {
      try {
        host.postMessage(message, '*');
      } catch (e2) {
        host.postMessage({ type: 'result', id: id, outcome: failure('worker', String(e2 && e2.message || e2), 0) }, '*');
      }
    }
  }

  function stop(id) {
    var run = runs.get(id);
    if (!run) return;
    runs.delete(id);
    clearTimeout(run.timer);
    run.worker.terminate();
  }

  function start(id, input, timeoutMs) {
    stop(id);
    if (workerUrl === null) { answer(id, failure('sandbox', '沙箱还没收到 Worker 的代码，没有运行。', 0)); return; }
    var limit = typeof timeoutMs === 'number' && timeoutMs > 0 ? Math.min(timeoutMs, 2147483647) : 20000;
    var began = performance.now();
    var elapsed = function () { return Math.round(performance.now() - began); };
    var worker;
    try { worker = new Worker(workerUrl); } catch (e) { answer(id, failure('worker', String(e && e.message || e), 0)); return; }
    var run = { worker: worker, timer: 0 };
    runs.set(id, run);
    var finish = function (outcome) {
      if (runs.get(id) !== run) return;
      stop(id);
      answer(id, outcome);
    };
    worker.onmessage = function (event) { finish(event.data); };
    worker.onmessageerror = function () { finish(failure('worker', 'messageerror', elapsed())); };
    worker.onerror = function (event) {
      event.preventDefault();
      finish(failure('worker', String(event.message || ''), elapsed()));
    };
    run.timer = setTimeout(function () { finish(failure('timeout', '运行超时', elapsed())); }, limit);
    try {
      worker.postMessage(input, buffersIn(input));
    } catch (e) {
      finish(failure('worker', String(e && e.message || e), elapsed()));
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== host) return;
    var m = event.data;
    if (m === null || typeof m !== 'object') return;
    if (m.type === 'init' && typeof m.worker === 'string') {
      workerUrl = URL.createObjectURL(new Blob([m.worker], { type: 'text/javascript' }));
    } else if (m.type === 'run' && typeof m.id === 'number') {
      start(m.id, m.input, m.timeoutMs);
    } else if (m.type === 'cancel' && typeof m.id === 'number') {
      stop(m.id);
    }
  });

  host.postMessage({ type: 'ready' }, '*');
})();
`

const PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>bowerbird.modeling sandbox</title></head><body><script>' + SCRIPT + '</script></body></html>'

/** 沙箱页面的全文：固定的文本，不含请求里和资产库里的任何内容。 */
export function sandboxPage(): string {
  return PAGE
}

/** GET sandbox：200，`Content-Type: text/html; charset=utf-8`，`Content-Security-Policy: SANDBOX_POLICY`，`Cache-Control: no-cache`，正文是 sandboxPage()。 */
export const sandboxRoute: Route = {
  method: 'GET',
  path: 'sandbox',
  async handler() {
    return {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': SANDBOX_POLICY,
        'Cache-Control': 'no-cache'
      },
      body: sandboxPage()
    }
  }
}
