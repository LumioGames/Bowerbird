/**
 * Runs a model source's default export and hands back the model, its steps and parameter table, or the one error
 * (contract.ts). A stand-in until the kernel is moved in (card K1): it throws.
 */
import type { RunOutcome } from '../contract.js'

export function runModel(
  entryDefault: unknown,                                  // 入口源默认导出的东西
  opts: {
    entry: string
    files: Readonly<Record<string, Uint8Array>>
    params?: Readonly<Record<string, number>>
    untilStep?: number
    sites: { prefix: string; lineOffset: number }         // 调用栈里以 prefix 开头的文件名就是源；去掉 prefix 得路径，行号减 lineOffset
  }
): Omit<Extract<RunOutcome, { ok: true }>, 'ms'> | Omit<Extract<RunOutcome, { ok: false }>, 'ms'> {
  throw new Error('建模内核还没搬进来')
}
