import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readScene } from '../shared/read'
it('the version 3 examples in docs/usage.md read', () => {
  const md = fs.readFileSync(path.resolve(__dirname, '../../../../docs/usage.md'), 'utf8')
  const a = md.indexOf('### 3D 场景文件'), b = md.indexOf('### 出图')
  const blocks = [...md.slice(a, b).matchAll(/```json\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1]!))
  expect(blocks.length).toBe(2)
  for (const j of blocks) { const r = readScene(j, 's.scene.json'); expect(r.sourceVersion).toBe(3) }
})
