/**
 * Grid cell for documents: no image thumbnail; the title and the opening lines (pipeline-and-cache.md
 * 「文档类资产不生成图片缩略图」, design-system `.bb-cell__doc`). Source and config files show their opening lines as
 * written, monospace and unwrapped; JSON is monospace too — with the type mark the shell draws in the corner (the
 * asset's badge, ADR-094), prose, JSON and source cells are told apart at a glance.
 */
import type { GridCellProps } from '@bowerbird/plugin-sdk/web'
import { cn } from '@bowerbird/plugin-sdk/web'
import { kindOfName } from '../shared/text.js'

export function DocGridCell({ asset, size }: GridCellProps) {
  const title = asset.cellText?.title || asset.name
  const excerpt = asset.cellText?.excerpt ?? ''
  const kind = kindOfName(asset.name, asset.bundle) ?? 'text'
  const big = size >= 360
  return (
    <div data-doc-kind={kind} className="size-full overflow-hidden px-3 pt-3 text-left [mask-image:linear-gradient(#000_60%,transparent)]">
      <b className={big ? 'block pt-8 text-[20px] font-semibold leading-[26px] text-ink-1' : 'block pt-5 text-[13px] font-semibold leading-[18px] text-ink-1'}>{title}</b>
      {!excerpt ? null : kind === 'source' ? (
        <pre className={cn('m-0 overflow-hidden whitespace-pre font-mono text-ink-2', big ? 'mt-2 text-[12px] leading-5' : 'mt-1 text-[10px] leading-[15px]')}>{excerpt}</pre>
      ) : (
        <p className={cn('text-ink-2', big ? 'mt-2 text-[13px] leading-5' : 'mt-1 text-[11px] leading-[15px]', kind === 'json' && cn('break-all font-mono', big ? 'text-[12px]' : 'text-[10px]'))}>{excerpt}</p>
      )}
    </div>
  )
}
