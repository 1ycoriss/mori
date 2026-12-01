#!/usr/bin/env node
/**
 * 复盘已入库的邮件，按同一套标准找出「不该收进来的」。
 *   node scripts/purge-mail.mjs            只看，不删
 *   node scripts/purge-mail.mjs --apply    真删（git 里有历史，可恢复）
 */
import fs from 'node:fs'
import path from 'node:path'
import { VAULT, toRepoPath } from '../src/lib/paths.mjs'
import { parseNote } from '../src/lib/index.mjs'
import { judge } from '../src/lib/mail-filter.mjs'
import { commitPaths } from '../src/lib/git.mjs'

const apply = process.argv.includes('--apply')
const beforeIndex = process.argv.indexOf('--before')
const before = beforeIndex > -1 ? process.argv[beforeIndex + 1] : null
const MAIL = path.join(VAULT, 'mail')

const files = []
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.name.endsWith('.md')) files.push(full)
  }
}
if (fs.existsSync(MAIL)) walk(MAIL)

// 按时间清理：用于撤销「本来就不该回填」的历史，不做重要性判断
if (before) {
  const stale = files.filter((file) => {
    const { fields } = parseNote(fs.readFileSync(file, 'utf8'))
    return String(fields.received_at ?? '') < before
  })
  console.log(`早于 ${before} 的邮件：${stale.length} 封`)
  if (apply && stale.length > 0) {
    for (const file of stale) fs.rmSync(file, { force: true })
    const commit = commitPaths(stale.map((file) => toRepoPath(file)), `chore: 清理 ${before} 之前的邮件 ${stale.length} 封`)
    console.log(`已删除，commit ${commit}`)
  } else {
    console.log('这是预演。加 --apply 才会真的删除。')
  }
  process.exit(0)
}

console.log(`待复盘：${files.length} 封`)

const dropped = []
const kept = []
let byRule = 0
let byModel = 0

for (const [index, file] of files.entries()) {
  const { fields, body } = parseNote(fs.readFileSync(file, 'utf8'))
  const message = { subject: fields.subject ?? '', from: fields.from ?? '', text: body }

  // 入库时已经判过重要性的，直接沿用，不重复花钱
  const stored = fields.category
  const verdict = stored
    ? { important: true, category: stored, reason: fields.category_reason ?? '', by: 'stored' }
    : await judge(message)

  if (verdict.by === 'rule') byRule += 1
  else if (verdict.by === 'model') byModel += 1

  if (verdict.important) {
    kept.push(toRepoPath(file))
  } else {
    dropped.push({ file, path: toRepoPath(file), subject: message.subject, from: message.from, reason: verdict.reason })
    console.log(`  [丢] ${message.subject.slice(0, 30)}  ← ${message.from.slice(0, 30)}  | ${verdict.reason}`)
  }
  if ((index + 1) % 20 === 0) console.log(`  …已处理 ${index + 1}/${files.length}`)
}

console.log(`\n保留 ${kept.length} 封，丢弃 ${dropped.length} 封（规则 ${byRule}，模型 ${byModel}）`)

if (!apply) {
  console.log('\n这是预演。加 --apply 才会真的删除。')
} else if (dropped.length > 0) {
  for (const item of dropped) fs.rmSync(item.file, { force: true })
  const commit = commitPaths(dropped.map((item) => item.path), `chore: 过滤非重要邮件 ${dropped.length} 封`)
  console.log(`\n已删除 ${dropped.length} 封，commit ${commit}`)
}
