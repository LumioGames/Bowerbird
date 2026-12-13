/**
 * Reading a turnaround picture for the sheet check and blockout: the file's pixels (decoded by pipeline-kit; the plugin
 * does not depend on an image library itself) and its grid in the shape the shared code takes.
 */
import fs from 'node:fs/promises'
import type { ViewGrid } from '@bowerbird/schema'
import type { LibraryReader } from '@bowerbird/plugin-sdk'
import { decodeRgba } from '@bowerbird/pipeline-kit'
import type { SheetViewKey } from '../../shared/views.js'

export type Picture = { width: number; height: number; rgba: Uint8Array }

export const decodePicture: (bytes: Uint8Array) => Promise<Picture> = decodeRgba

/** The grid as the shared code reads it: a cell that names no view is ''. */
export function gridOf(views: ViewGrid): { rows: number; cols: number; cells: string[] } {
  return { rows: views.rows, cols: views.cols, cells: views.cells.map(c => c ?? '') }
}

/** A library asset's picture, decoded; null when the library has no file for it. */
export async function readPicture(library: LibraryReader, id: string): Promise<Picture | null> {
  const file = await library.filePath(id)
  if (!file) return null
  return decodePicture(new Uint8Array(await fs.readFile(file)))
}

/** 正面、侧面、背面、顶面: how a sentence names each view. */
export const VIEW_NAME: Record<SheetViewKey, string> = { front: '正面', side: '侧面', back: '背面', top: '顶面' }
