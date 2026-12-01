#!/usr/bin/env node
/**
 * 账本的两条安全性质：
 * 1. 文件被写上 BOM 也不能丢记录（真实踩过）。
 * 2. 账本整个丢了，仍能从 vault 的 frontmatter 重建去重索引。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-ledger-'))
process.env.PA_ROOT = temp

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

fs.mkdirSync(path.join(temp, 'vault/inbox/2026-12-01'), { recursive: true })
fs.mkdirSync(path.join(temp, '.local/state'), { recursive: true })

// 一条现场记录：只有在 vault 里，账本里没有
fs.writeFileSync(
  path.join(temp, 'vault/inbox/2026-12-01/090000-现场记录.md'),
  [
    '---',
    'id: "x"',
    'source: "feishu"',
    'external_id: "om_from_vault"',
    'received_at: "2026-12-01T09:00:00+08:00"',
    'kind: "text"',
    'title: "现场记录"',
    'attachments: []',
    '---',
    '',
    '内容',
  ].join('\n'),
  'utf8',
)

// 账本被写上 BOM（PowerShell 的 Set-Content 就会这样）
const bom = '\uFEFF'
fs.writeFileSync(
  path.join(temp, '.local/state/ledger.jsonl'),
  `${bom}${JSON.stringify({ channel: 'feishu', externalId: 'om_with_bom', relPath: 'vault/inbox/x.md', commit: 'abc1234', at: '', title: 'BOM 记录' })}\n`,
  'utf8',
)

const { lookup, ledgerHealth } = await import('../lib/ledger.mjs')

await check('账本带 BOM 仍能读到记录', () => {
  const hit = lookup('feishu', 'om_with_bom')
  assert.ok(hit, '应当命中 BOM 文件里的那条')
  assert.equal(hit.commit, 'abc1234')
})

await check('账本缺失时从 vault 重建索引', () => {
  const hit = lookup('feishu', 'om_from_vault')
  assert.ok(hit, '应当从 frontmatter 反推出来')
  assert.match(hit.relPath, /现场记录\.md$/)
})

await check('不存在的消息不会被误判为已处理', () => {
  assert.equal(lookup('feishu', 'om_never_seen'), undefined)
})

await check('坏行计数可见', () => {
  assert.equal(ledgerHealth().corruptedLines, 0)
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
fs.rmSync(temp, { recursive: true, force: true })
process.stdout.write(failed.length === 0 ? '\n账本安全性质通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1
