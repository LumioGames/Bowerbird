/**
 * Shader files and post maths of LookDev (ADR-075 §5, §6, ADR-079): uniforms and the entry signature are read
 * from the file, params must fit them, compile errors come back with the file's own line, and the Babylon preset
 * uses Babylon's own kernel and colour curves.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { bindParams, checkEntry, shaderError, signatureOf, uniformsOf, ShaderFileError, USER_BEGIN } from '@bowerbird/three-kit/web/lookdev/glsl'
import { babylonCurves, babylonKernel, parseCube } from '@bowerbird/three-kit/web/lookdev/post'
import { BACKGROUND_FIELDS, POST_FIELDS, PRESET_VALUES, SURFACE_FIELDS } from '@bowerbird/three-kit/shared/lookdev/format'
import { describeLookdevError } from '@bowerbird/three-kit/web/lookdev/errors'
import { inLocale } from '../i18n'

const PROJECT_SHADER = `
// a comment with uniform float notThis;
uniform vec3 projectHemiSky;
uniform float projectHemiI, projectSunI;
uniform vec3 projectSunDir; /* uniform vec3 alsoNot; */
vec3 projectShade(vec3 albedo, vec3 N, vec3 V) {
  return albedo * projectHemiSky * projectHemiI + projectSunI * max(dot(N, -projectSunDir), 0.0) + V * 0.0;
}
`

describe('reading a shader file', () => {
  it('finds the uniforms (not in comments) with their lines', () => {
    expect(uniformsOf(PROJECT_SHADER).map(u => [u.type, u.name, u.line])).toEqual([['vec3', 'projectHemiSky', 3], ['float', 'projectHemiI', 4], ['float', 'projectSunI', 4], ['vec3', 'projectSunDir', 5]])
  })
  it('reads the entry signature and checks it against the inputs asked for', () => {
    expect(signatureOf(PROJECT_SHADER, 'projectShade')).toMatchObject({ ret: 'vec3', params: [{ type: 'vec3', name: 'albedo' }, { type: 'vec3', name: 'N' }, { type: 'vec3', name: 'V' }], line: 6 })
    expect(() => checkEntry('project.glsl', PROJECT_SHADER, 'projectShade', ['baseColor', 'normal', 'viewDir'], SURFACE_FIELDS)).not.toThrow()
    expect(() => checkEntry('project.glsl', PROJECT_SHADER, 'projectShade', ['baseColor', 'alpha', 'viewDir'], SURFACE_FIELDS)).toThrow(ShaderFileError)
    expect(() => checkEntry('project.glsl', PROJECT_SHADER, 'projectPost', [], SURFACE_FIELDS)).toThrow(/projectPost/)
  })
  it('checks depth, normal, and time signatures in post, surface, and background shaders', () => {
    const post = 'vec4 outline(sampler2D src, sampler2D depth, sampler2D norm, vec2 uv, vec2 res, float t) { return texture2D(src, uv) + texture2D(depth, uv) * 0.0 + texture2D(norm, uv) * 0.0 + vec4(res * 0.0, t * 0.0, 0.0); }'
    expect(() => checkEntry('outline.glsl', post, 'outline', ['source', 'depth', 'normal', 'uv', 'resolution', 'time'], POST_FIELDS)).not.toThrow()
    expect(() => checkEntry('outline.glsl', 'vec4 bad(float depth) { return vec4(depth); }', 'bad', ['depth'], POST_FIELDS)).toThrow(ShaderFileError)
    const water = 'vec3 water(vec3 base, float t) { return base * (0.5 + 0.5 * sin(t)); }'
    expect(() => checkEntry('water.glsl', water, 'water', ['baseColor', 'time'], SURFACE_FIELDS)).not.toThrow()
    const sky = 'vec3 sky(vec3 dir, float t) { return dir * 0.5 + 0.5 + t * 0.0; }'
    expect(() => checkEntry('sky.glsl', sky, 'sky', ['viewDir', 'time'], BACKGROUND_FIELDS)).not.toThrow()
  })
  it('needs a value for every uniform and a uniform for every value', () => {
    const ok = bindParams('project.glsl', PROJECT_SHADER, { projectHemiSky: '#FFFBF2', projectHemiI: 0.74, projectSunI: { from: 'sun.strength' }, projectSunDir: [0, -1, 0] })
    expect([...ok.keys()]).toEqual(['projectHemiSky', 'projectHemiI', 'projectSunI', 'projectSunDir'])
    expect(ok.get('projectSunI')!.bound).toEqual({ kind: 'light', from: 'sun.strength' })
    const miss = (() => { try { bindParams('project.glsl', PROJECT_SHADER, { projectHemiSky: '#FFFFFF', projectHemiI: 1, projectSunI: 1 }) } catch (e) { return e as ShaderFileError } })()
    expect(miss).toMatchObject({ code: 'missingParam', reason: 'projectSunDir', line: 5 })
    expect(() => bindParams('project.glsl', PROJECT_SHADER, { projectHemiSky: '#FFFFFF', projectHemiI: 1, projectSunI: 1, projectSunDir: [0, 1, 0], extra: 2 })).toThrow(expect.objectContaining({ code: 'param', reason: 'extra' }))
    expect(() => bindParams('project.glsl', PROJECT_SHADER, { projectHemiSky: 1, projectHemiI: 1, projectSunI: 1, projectSunDir: [0, 1, 0] })).toThrow(expect.objectContaining({ code: 'uniform' }))
  })
})

describe('compile errors', () => {
  it("are reported at the file's own line", () => {
    const user = 'uniform float a;\nvec3 f(vec3 c) {\n  return c * b;\n}\n'
    const mat = new THREE.ShaderMaterial({ fragmentShader: `uniform float x;\n${USER_BEGIN}\n${user}void main() {}` })
    const prefix = '#define A\n#define B\nprecision highp float;\n'
    // three's final source: '#version 300 es' + prefix (3 lines) + the material's source; the bad line is the file's 3rd
    const line = 1 + 3 + 2 + 3
    const renderer = { properties: { get: () => ({ currentProgram: { diagnostics: { runnable: false, fragmentShader: { log: `ERROR: 0:${line}: 'b' : undeclared identifier`, prefix }, vertexShader: { log: '', prefix: '' } } } }) } } as unknown as THREE.WebGLRenderer
    const e = shaderError(renderer, mat, 'look.glsl')!
    expect(e).toMatchObject({ file: 'look.glsl', line: 3, code: 'compile' })
    expect(describeLookdevError(e, inLocale('zh-CN'))).toBe("look.glsl 第 3 行编译不过：'b' : undeclared identifier")
  })
})

describe('Babylon preset maths', () => {
  it('picks the nearest «best» kernel and normalised Gaussian weights', () => {
    const k = babylonKernel(64 * 0.5)
    expect(k.offsets.length).toBe(33)
    expect(k.offsets[0]).toBe(-16)
    expect(k.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10)
    expect(k.weights[16]).toBeGreaterThan(k.weights[0]!)
    expect(babylonKernel(10).offsets.length).toBe(9)
  })
  it('turns global saturation into the curves Babylon binds', () => {
    const v = Object.fromEntries(Object.entries(PRESET_VALUES.babylon).map(([k, s]) => [k, s.def]))
    const c = babylonCurves({ ...v, globalSaturation: 10 })
    expect(c.neu.map(x => +x.toFixed(6))).toEqual([1, 1, 1, 1.1])
    expect(c.pos.map(x => +x.toFixed(6))).toEqual([0, 0, 0, 0])
    expect(c.neg.map(x => +x.toFixed(6))).toEqual([0, 0, 0, 0])
  })
})

describe('LUT files', () => {
  it('reads a .cube and refuses one whose size does not match', () => {
    const lines = ['TITLE "id"', 'LUT_3D_SIZE 2']
    for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) lines.push(`${r} ${g} ${b}`)
    expect(parseCube(lines.join('\n'), 'id.cube').image.width).toBe(2)
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0', 'bad.cube')).toThrow(ShaderFileError)
  })
})
