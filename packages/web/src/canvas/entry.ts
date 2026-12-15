import { toAssetSummary, type AssetDetail } from '@bowerbird/schema'
import type { CanvasSeed } from './navigation'
import {
  assetMedia, blankNode, currentCandidate, kindFromFormat, defaultNodeSize, uid,
  type CanvasBoardState, type CanvasNode
} from './types'

/** Apply a menu choice after loading the draft, without moving or replacing existing nodes. */
export function seedBoard(lib: string, board: CanvasBoardState, seed: CanvasSeed, asset?: AssetDetail): CanvasBoardState {
  const kind = seed.output === 'text' ? 'doc' : kindFromFormat(seed.output)
  const node = { ...blankNode(kind, 280, 160), id: seed.nodeId, creatorId: seed.creatorId }
  if (!asset) return { ...board, nodes: [node], edges: [] }

  const nodes = [...board.nodes]
  // A center currently previewing a candidate would submit that candidate. Connect the actual menu asset.
  let source = nodes.find(n => n.assetId === asset.id && !currentCandidate(n))
  if (!source) {
    const kind = kindFromFormat(asset.format)
    source = {
      id: uid('asset'), title: asset.name, kind, ...assetMedia(lib, toAssetSummary(asset)), ...defaultNodeSize(kind),
      x: Math.max(48, ...nodes.map(n => n.x + n.w + 64)), y: 56
    }
    nodes.push(source)
  }
  node.x = source.x + source.w + 96
  node.y = source.y
  while (nodes.some(n => overlaps(n, node))) node.y += node.h + 40
  const edge = { id: uid('e'), from: source.id, to: node.id, relType: 'source', role: seed.role }
  return { ...board, nodes: [...nodes, node], edges: [...board.edges, edge] }
}

function overlaps(a: CanvasNode, b: CanvasNode) {
  return a.x < b.x + b.w + 28 && a.x + a.w + 28 > b.x && a.y < b.y + b.h + 28 && a.y + a.h + 28 > b.y
}
