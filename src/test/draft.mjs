#!/usr/bin/env node
/**
 * 草稿的生死线：只有人确认过的最终版才有资格被投递。
 * 不调模型，chat 用替身。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-draft-'))
process.env.PA_ROOT = temp
const { VAULT } = await import('../lib/paths.mjs')

const mailDir = path.join(temp, 'vault/mail/2026-11-30')
fs.mkdirSync(mailDir, { recursive: true })
const mailPath = 'mail/2026-11-30/143011-面试通知.md'

fs.writeFileSync(path.join(VAULT, mailPath), [
  '---',
  'id: "m1"',
  'source: "mail"',
  'external_id: "<x@example.com>"',
  'received_at: "2026-11-30T14:30:11+08:00"',
  'kind: "mail"',
  'title: "面试通知"',
  'from: "张蓉蓉 <hr@example.com>"',
  'subject: "面试通知"',
  'in_reply_to: ""',
  'references: ""',
  'attachments: []',
  '---',
  '',
  '请于 12 月 2 日 16:00 到南京市江宁区参加面试，携带简历。',
].join('\n'), 'utf8')

const { createDraft, editDraft, confirmDraft, getDraft, listDrafts, extractAddress } = await import('../lib/draft.mjs')

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

const fakeChat = async () => '张蓉蓉您好，确认参加 12 月 2 日 16:00 的面试，会携带简历。'

const draft = await createDraft(mailPath, { chatFn: fakeChat })

await check('草稿落到 draft 状态，并解析出收件人', () => {
  assert.equal(draft.status, 'draft')
  assert.equal(draft.to, 'hr@example.com')
  assert.equal(draft.subject, 'Re: 面试通知')
  assert.match(draft.body, /确认参加/)
})

await check('从 "姓名 <地址>" 里取地址', () => {
  assert.equal(extractAddress('张蓉蓉 <hr@example.com>'), 'hr@example.com')
  assert.equal(extractAddress('hr@example.com'), 'hr@example.com')
  assert.equal(extractAddress('张蓉蓉'), '')
})

await check('没确认就不能拿去发', () => {
  assert.notEqual(draft.status, 'confirmed')
})

const edited = editDraft(draft.id, '改成这一版：确认参加。')

await check('修改是整段替换，并留下痕迹', () => {
  assert.equal(edited.body, '改成这一版：确认参加。')
  assert.equal(edited.status, 'draft')
  assert.equal(edited.edits.length, 1)
})

const confirmed = confirmDraft(draft.id)

await check('确认后状态变为 confirmed', () => {
  assert.equal(confirmed.status, 'confirmed')
  assert.ok(confirmed.confirmedAt)
})

await check('发出去的正文就是确认时的正文', () => {
  assert.equal(getDraft(draft.id).body, '改成这一版：确认参加。')
})

await check('没有收件人不能确认', async () => {
  fs.writeFileSync(path.join(VAULT, mailPath), fs.readFileSync(path.join(VAULT, mailPath), 'utf8').replace('张蓉蓉 <hr@example.com>', '张蓉蓉'), 'utf8')
  const noTo = await createDraft(mailPath, { chatFn: fakeChat })
  assert.throws(() => confirmDraft(noTo.id), /收件人/)
})

await check('空正文不能确认', async () => {
  // 上一条用例把发件人改成了没有地址的形式，这里先恢复
  fs.writeFileSync(
    path.join(VAULT, mailPath),
    fs.readFileSync(path.join(VAULT, mailPath), 'utf8').replace('from: "张蓉蓉"', 'from: "张蓉蓉 <hr@example.com>"'),
    'utf8',
  )
  const empty = await createDraft(mailPath, { chatFn: fakeChat })
  editDraft(empty.id, '   ')
  assert.throws(() => confirmDraft(empty.id), /空/)
})

await check('草稿可枚举', () => {
  assert.ok(listDrafts().length >= 3)
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
fs.rmSync(temp, { recursive: true, force: true })
process.stdout.write(failed.length === 0 ? '\n草稿流程通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1
