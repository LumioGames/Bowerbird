import type { ViewGridLike } from './grid.js'
import { formatMessage, joinMessages, type MessageTemplate } from '@bowerbird/schema'
import { msg } from './summary.en.js'

/** `2 行 2 列 · 正面 侧面 / 背面 顶面` (copy.md「检查器的格子」). Empty cells read as「空」. */
export function describeGrid(grid: ViewGridLike): string {
  return formatMessage(gridMessage(grid))
}

export function gridMessage(grid: ViewGridLike): MessageTemplate {
  const names = { front: msg`正面`, side: msg`侧面`, back: msg`背面`, top: msg`顶面` }
  const rows = []
  for (let r = 0; r < grid.rows; r++) {
    const cells = grid.cells.slice(r * grid.cols, (r + 1) * grid.cols).map(v => v ? names[v] : msg`空`)
    rows.push(joinMessages(cells, ' '))
  }
  return msg`${grid.rows} 行 ${grid.cols} 列 · ${joinMessages(rows, ' / ')}`
}
