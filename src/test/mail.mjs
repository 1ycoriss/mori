#!/usr/bin/env node
/**
 * 邮件入库与去重。不连 IMAP，fetchNew 用替身。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-mail-'))
process.env.PA_ROOT = temp

const { checkMail } = await import('../lib/mail.mjs')

const messages = [
  {
    uid: 11,
    messageId: '<a@example.com>',
    from: '教务 <office@example.edu>',
    to: 'me <me@example.com>',
    subject: '关于提交材料的通知',
    date: new Date('2026-12-01T09:30:00+08:00'),
    text: '请于 12 月 20 日前提交材料。',
    inReplyTo: '',
    references: '',
  },
  {
    uid: 12,
    messageId: '<b@example.com>',
    from: '同事 <peer@example.com>',
    to: 'me <me@example.com>',
    subject: '周五的会改到下午',
    date: new Date('2026-12-01T10:00:00+08:00'),
    text: '会议改到下午三点。',
    inReplyTo: '',
    references: '',
  },
]

const fetchFn = async () => ({ messages, maxUid: 12, state: { lastUid: 0 } })
const judgeFn = async () => ({ important: true, category: '测试', reason: '替身', by: 'test' })

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

const first = await checkMail({ fetchFn, judgeFn })

await check('两封新邮件都入库', () => {
  assert.equal(first.length, 2)
  assert.deepEqual(first.map((item) => item.status), ['created', 'created'])
})

await check('邮件落在 vault/mail 而不是 inbox', () => {
  const dir = path.join(temp, 'vault/mail')
  const files = fs.readdirSync(dir, { recursive: true }).filter((item) => String(item).endsWith('.md'))
  assert.equal(files.length, 2)
})

await check('frontmatter 带上发件人和主题', () => {
  const dir = path.join(temp, 'vault/mail')
  const file = fs.readdirSync(dir, { recursive: true })
    .map(String)
    .find((item) => item.endsWith('.md'))
  const text = fs.readFileSync(path.join(dir, file), 'utf8')
  assert.match(text, /^source: "mail"$/m)
  assert.match(text, /^subject: "关于提交材料的通知"$/m)
  assert.match(text, /^from: "教务 <office@example\.edu>"$/m)
  assert.match(text, /^kind: "mail"$/m)
})

await check('游标推进到最大 UID', () => {
  const state = JSON.parse(fs.readFileSync(path.join(temp, '.local/state/mail.json'), 'utf8'))
  assert.equal(state.lastUid, 12)
})

// 同一批邮件再检查一次（模拟 UID 变化、客户端重放）
const replay = await checkMail({ fetchFn, judgeFn })

await check('重复检查不重复入库', () => {
  assert.deepEqual(replay.map((item) => item.status), ['duplicate', 'duplicate'])
  const dir = path.join(temp, 'vault/mail')
  const files = fs.readdirSync(dir, { recursive: true }).filter((item) => String(item).endsWith('.md'))
  assert.equal(files.length, 2, '文件数不应增加')
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
fs.rmSync(temp, { recursive: true, force: true })
process.stdout.write(failed.length === 0 ? '\n邮件入库与去重通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1
