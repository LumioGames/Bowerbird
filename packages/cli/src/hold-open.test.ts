/**
 * A command must not end before it has answered: while it waits for something that does not hold the event loop
 * (the scanner's wait for files still being written), the command itself holds it (hold-open.ts).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { holdOpen } from './hold-open.js'
import { main } from './main.js'

const timers = () => process.getActiveResourcesInfo().filter(r => r === 'Timeout').length

describe('holdOpen', () => {
  it('holds the event loop while the promise is pending, and lets go when it settles', async () => {
    const clear = vi.spyOn(globalThis, 'clearInterval')
    try {
      const before = timers()
      let release!: (v: string) => void
      // what the command waits for holds nothing itself (an unref'd timer, like the scanner's)
      const pending = new Promise<string>(r => { release = r })
      const held = holdOpen(pending)
      expect(timers()).toBe(before + 1)
      expect(clear).not.toHaveBeenCalled()
      release('answered')
      await expect(held).resolves.toBe('answered')
      expect(clear).toHaveBeenCalledTimes(1)
    } finally { clear.mockRestore() }
  })
  it('lets go when the promise rejects, and passes the error on', async () => {
    const clear = vi.spyOn(globalThis, 'clearInterval')
    try {
      await expect(holdOpen(Promise.reject(new Error('boom')))).rejects.toThrow('boom')
      expect(clear).toHaveBeenCalledTimes(1)
    } finally { clear.mockRestore() }
  })
})

describe('main() holds the event loop for the whole command', () => {
  it('while the command is pending there is one more timer; it is gone once the command has answered', async () => {
    const before = timers()
    let release!: () => void
    // a command that waits on something holding nothing itself
    const pending = new Promise<void>(r => { release = r })
    const said: string[] = []
    const code = main(['mcp'], { runMcpServer: () => pending, out: t => said.push(t), err: t => said.push(t), env: {}, cwd: os.tmpdir() })
    await new Promise(r => setImmediate(r))
    expect(timers()).toBe(before + 1)
    release()
    await expect(code).resolves.toBe(0)
    expect(timers()).toBe(before)
  })
})

/*
 * The symptom itself needs a real process: only there does an empty event loop end the command. This runs the built
 * command (`pnpm build` comes before `pnpm test`); without a build there is nothing to run.
 */
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url))

describe.skipIf(!fs.existsSync(entry))('the built command, run right after a file landed in the library (no server)', () => {
  it('answers, instead of ending without a word and with exit code 0', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-hold-'))
    try {
      const lib = path.join(tmp, 'lib')
      fs.mkdirSync(lib)
      const env = { ...process.env, BOWERBIRD_LANG: 'zh-CN', BOWERBIRD_HOME: path.join(tmp, 'home'), BOWERBIRD_ACTOR: 'agent:hold-open' }
      delete (env as Record<string, string | undefined>).BOWERBIRD_URL
      const bb = (...args: string[]) => spawnSync(process.execPath, [entry, ...args], { cwd: lib, env, encoding: 'utf8', timeout: 60_000 })
      const init = bb('init', '.', '--name', '刚落进来')
      expect(init.status, init.stderr).toBe(0)
      // inside the scanner's「still being written」window: the scan waits for it on a timer that holds nothing
      fs.writeFileSync(path.join(lib, 'just-landed.txt'), 'x')
      const r = bb('health')
      expect(r.status, r.stderr).toBe(0)
      expect(r.stdout).toContain('条问题')
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  }, 120_000)
})
