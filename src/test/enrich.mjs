#!/usr/bin/env node
/**
 * 图片描述的两级结构与幂等性。
 * 用注入的 describe 替身，不真的调模型。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-enrich-'))
process.env.PA_ROOT = temp

const noteDir = path.join(temp, 'vault/inbox/2026-12-01')
const attachDir = path.join(temp, 'vault/attachments/2026-12-01')
fs.mkdirSync(noteDir, { recursive: true })
fs.mkdirSync(attachDir, { recursive: true })
fs.writeFileSync(path.join(attachDir, 'abc.png'), Buffer.from('not-a-real-image'))

const notePath = path.join(noteDir, '090000-图片.md')
const original = [
  '---',
  'id: "x"',
  'source: "feishu"',
  'external_id: "om_img"',
  'received_at: "2026-12-01T09:00:00+08:00"',
  'kind: "image"',
  'title: "（图片）"',
  'attachments:',
  '  - "attachments/2026-12-01/abc.png"',
  '---',
  '',
  '![图片](../../../attachments/2026-12-01/abc.png)',
  '',
  '手写的一行笔记，不能被机器覆盖。',
].join('\n')
fs.writeFileSync(notePath, original, 'utf8')

const { enrichNote } = await import('../lib/enrich.mjs')
const { VAULT } = await import('../lib/paths.mjs')

const calls = []
const describe = async ({ precise }) => {
  calls.push(precise ? 'precise' : 'fast')
  return promises[precise ? 'precise' : 'fast']
}

const promises = {
  fast: JSON.stringify({
    summary: '快速档：一张商品页截图',
    fields: [{ k: '品名', v: '某酸奶' }],
    tags: ['快照'],
  }),
  precise: JSON.stringify({
    summary: '精确档：一张商品页截图',
    fields: [
      { k: '品名', v: '某酸奶' },
      { k: '价格', v: '¥205.11' },
      { k: '保质期', v: '35天（不确定）' },
    ],
    tags: ['快照', '价格'],
  }),
}

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

const read = () => fs.readFileSync(notePath, 'utf8')
const relPath = path.relative(VAULT, notePath).split(path.sep).join('/')

const first = await enrichNote(relPath, { describe })

await check('快速档写出描述与来源', () => {
  assert.equal(first.status, 'enriched')
  assert.equal(first.mode, 'fast')
  const text = read()
  assert.match(text, /^description: "快速档：一张商品页截图"$/m)
  assert.match(text, /^enriched_mode: "fast"$/m)
  assert.match(text, /^enriched_by: "deepseek-v4-flash"$/m)
  assert.match(text, /## 机器描述/)
})

await check('用户手写内容没被覆盖', () => {
  assert.match(read(), /手写的一行笔记，不能被机器覆盖。/)
})

await check('重复跑同一档会跳过', async () => {
  const again = await enrichNote(relPath, { describe })
  assert.equal(again.status, 'skipped')
})

const precise = await enrichNote(relPath, { precise: true, describe })

await check('精确档替换而不是追加', () => {
  assert.equal(precise.status, 'enriched')
  assert.equal(precise.mode, 'precise')
  const text = read()
  assert.match(text, /^enriched_mode: "precise"$/m)
  assert.match(text, /^enriched_precise_at:/m)
  assert.equal((text.match(/## 机器描述/g) ?? []).length, 1, '只能有一个机器描述小节')
  assert.match(text, /35天（不确定）/)
  assert.doesNotMatch(text, /快速档：一张商品页截图/, '旧描述应被替换')
})

await check('精确档保留首次写入的时间', () => {
  assert.match(read(), /^enriched_at: /m)
})

await check('精确档重复跑会跳过', async () => {
  const again = await enrichNote(relPath, { precise: true, describe })
  assert.equal(again.status, 'skipped')
})

await check('调用顺序符合两级设计', () => {
  assert.deepEqual(calls, ['fast', 'precise'])
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
fs.rmSync(temp, { recursive: true, force: true })
process.stdout.write(failed.length === 0 ? '\n图片描述两级结构通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1
