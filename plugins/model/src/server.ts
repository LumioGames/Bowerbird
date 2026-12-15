/**
 * bowerbird.model — server part: GLB, glTF and FBX identification — as a model, or as an animation when the file
 * holds clips and no mesh (ADR-086) — technical information, slot names (ADR-018; an animation names the model it
 * plays on the same way, ADR-088), the agent summary text, and the one built-in check — model size against the
 * design object (ADR-020).
 * Thumbnails are rendered in the browser (ADR-025), so there is no `thumbnail()` here; `renderInputs` names the
 * LookDev files they depend on (ADR-075 §11).
 * Uses only @bowerbird/plugin-sdk and @bowerbird/schema (engineering.md hard rule 2).
 */
import { defineServerPlugin, type AssetFile, type CheckResult, type FormatHandler, type Validator } from '@bowerbird/plugin-sdk'
import { matchAnimation, matchBuffer, matchModel } from './server/match.js'
import { animationProbeResult, animationSummary, kindOf, modelSummary, probeResult, readModel } from './server/probe.js'
import { existingModelSlot, modelSlotFor } from './server/pair.js'
import { FORMAT_ANIMATION, FORMAT_MODEL } from '@bowerbird/three-kit/shared/anim'
import { compareSize, sizeFromTech, sizeMessage, SIZE_CHECK, SIZE_TOLERANCE, type Size3 } from '@bowerbird/three-kit/shared/size'
import { renderInputs } from '@bowerbird/three-kit/server/render-inputs'

export const SIZE_RULE = SIZE_CHECK

function modelHandler(ctx: Parameters<typeof renderInputs>[0]): FormatHandler {
  return {
    id: FORMAT_MODEL,
    match: matchModel,
    async probe(asset) { return probeResult(await readModel(asset)) },
    async summarize(asset) {
      const textI18n = modelSummary(await readModel(asset), asset.name)
      return { text: textI18n.source, textI18n }
    },
    renderInputs: asset => renderInputs(ctx, asset.path)
  }
}

/** Animation only: clips and no mesh. Its probe says which model it plays on, as a slot name. */
function animationHandler(ctx: Parameters<typeof renderInputs>[0]): FormatHandler {
  return {
    id: FORMAT_ANIMATION,
    match: matchAnimation,
    async probe(asset) {
      const info = await readModel(asset)
      return animationProbeResult(info, await modelSlotFor(asset, info.anim.targets))
    },
    async summarize(asset) {
      // the model it plays on: the slotted relation the probe keeps, else a `uses` to a model made by hand
      const slot = existingModelSlot(asset)
      const uses = asset.relations.filter(r => r.type === 'uses')
      let model: string | null = null
      for (const r of [...uses.filter(r => r.slot === slot), ...uses.filter(r => !r.slot)]) {
        const target = await ctx.library.get(r.to).catch(() => null)
        if (target?.format === FORMAT_MODEL) { model = target.name; break }
      }
      const textI18n = animationSummary(await readModel(asset), asset.name, model)
      return { text: textI18n.source, textI18n }
    },
    renderInputs: asset => renderInputs(ctx, asset.path)
  }
}

const buffer: FormatHandler = {
  id: 'gltf-buffer',
  match: matchBuffer,
  async probe(asset) { return { tech: { bytes: asset.size }, auxiliary: true } }
}

/** Bounds of the model: read from GLB / glTF; for FBX the ones the browser reported (`RenderedSet.tech`). */
async function modelSize(asset: AssetFile): Promise<Size3 | null> {
  const kind = kindOf(asset.ext)
  if (kind === 'glb' || kind === 'gltf') {
    try { return (await readModel(asset)).size } catch { return null }
  }
  return sizeFromTech(asset.tech)
}

export async function checkSize(asset: AssetFile): Promise<CheckResult[]> {
  const target = asset.designObject?.targetSize
  if (!target) return []
  const size = await modelSize(asset)
  if (!size) return []
  const c = compareSize(size, target)
  return [{
    rule: SIZE_RULE,
    verdict: c.ok ? 'pass' : 'fail',
    message: sizeMessage(c),
    values: {
      model: [size.x, size.y, size.z],
      target: [target.w, target.h, target.d],
      axes: c.axes.map(a => ({ axis: a.axis, model: a.model, target: a.target, ok: a.ok })),
      tolerance: { ...SIZE_TOLERANCE },
      designObject: asset.designObject?.id
    }
  }]
}

const sizeCheck: Validator = {
  id: SIZE_RULE,
  appliesTo: asset => asset.format === FORMAT_MODEL,
  check: checkSize
}

export default defineServerPlugin({
  activate(ctx) {
    ctx.register.format(modelHandler(ctx))
    ctx.register.format(animationHandler(ctx))
    ctx.register.format(buffer)
    ctx.register.validator(sizeCheck)
  }
})
