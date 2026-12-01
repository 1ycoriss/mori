#!/usr/bin/env node
/**
 * 回填：给所有还没描述过的图片补机器描述。幂等，可以反复跑。
 *   node scripts/enrich-all.mjs            快速档（默认）
 *   node scripts/enrich-all.mjs --precise  精确档（原图 + 开思考）
 */
import { findPendingImages, enrichNote } from '../src/lib/enrich.mjs'

const precise = process.argv.includes('--precise')
const pending = findPendingImages({ precise })
console.log(`待补描述的图片：${pending.length} 张（${precise ? '精确档' : '快速档'}）`)

for (const relPath of pending) {
  try {
    const result = await enrichNote(relPath, { precise })
    console.log(`  ${result.status.padEnd(9)} ${relPath}  ${result.summary ?? ''}`)
  } catch (error) {
    console.log(`  FAIL      ${relPath}  ${error.message}`)
    process.exitCode = 1
  }
}
