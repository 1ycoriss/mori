#!/usr/bin/env node
/**
 * 投递的护栏。这是系统里唯一会对外产生后果的地方，所以测得细。
 * 不连 SMTP，transport 用替身。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-send-'))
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
  '请于 12 月 2 日 16:00 参加面试。',
].join('\n'), 'utf8')

const { createDraft, editDraft, confirmDraft, getDraft, saveDraft } = await import('../lib/draft.mjs')
const { sendDraft, SendBlocked } = await import('../lib/send.mjs')

const config = { user: 'me@example.com', smtp: { host: 'smtp.invalid', port: 465, secure: true } }
const fakeChat = async () => '张蓉蓉您好，确认参加 12 月 2 日 16:00 的面试。'

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

function makeTransport(behaviour = 'ok') {
  const calls = []
  return {
    calls,
    async sendMail(options) {
      calls.push(options)
      if (behaviour === 'fail') throw new Error('SMTP 550 mailbox unavailable')
      return { messageId: '<sent-1@example.com>' }
    },
  }
}

// 1. 正常路径
const draft = await createDraft(mailPath, { chatFn: fakeChat })
confirmDraft(draft.id)
const transport = makeTransport()
const sent = await sendDraft(draft.id, { transport, config })

await check('确认后能发出，并记录 sent', () => {
  assert.equal(sent.status, 'sent')
  assert.equal(transport.calls.length, 1)
  assert.equal(transport.calls[0].to, 'hr@example.com')
  assert.equal(getDraft(draft.id).status, 'sent')
})

await check('发出去的正文就是草稿正文', () => {
  assert.equal(transport.calls[0].text, '张蓉蓉您好，确认参加 12 月 2 日 16:00 的面试。')
})

await check('发出的邮件归档进 vault', () => {
  assert.ok(sent.archivePath, '应当有归档路径')
  assert.ok(fs.existsSync(path.join(VAULT, sent.archivePath)))
  assert.match(fs.readFileSync(path.join(VAULT, sent.archivePath), 'utf8'), /source: "mail-out"/)
})

await check('同一封不会再发第二次', async () => {
  const again = makeTransport()
  await assert.rejects(() => sendDraft(draft.id, { transport: again, config }), /已经发送过/)
  assert.equal(again.calls.length, 0)
})

// 2. 占位符护栏
await check('正文里还有【待确认】就不许发', async () => {
  const withPlaceholder = await createDraft(mailPath, { chatFn: async () => '【待确认：几点到】好的。' })
  confirmDraft(withPlaceholder.id)
  const guard = makeTransport()
  await assert.rejects(() => sendDraft(withPlaceholder.id, { transport: guard, config }), /占位符/)
  assert.equal(guard.calls.length, 0, '被拦下时绝不能真的投递')
  assert.equal(getDraft(withPlaceholder.id).status, 'confirmed', '状态不应被污染')
})

// 3. 未确认
await check('没确认不发', async () => {
  const fresh = await createDraft(mailPath, { chatFn: fakeChat })
  const guard = makeTransport()
  await assert.rejects(() => sendDraft(fresh.id, { transport: guard, config }), /还没确认/)
  assert.equal(guard.calls.length, 0)
})

// 4. 卡在 sending
await check('卡在「发送中」的草稿不自动重试', async () => {
  const stuck = await createDraft(mailPath, { chatFn: fakeChat })
  confirmDraft(stuck.id)
  const state = getDraft(stuck.id)
  state.status = 'sending'
  saveDraft(state)
  const guard = makeTransport()
  await assert.rejects(() => sendDraft(stuck.id, { transport: guard, config }), /发送中/)
  assert.equal(guard.calls.length, 0)
})

// 5. 投递失败
await check('投递失败标为 send-failed，可以人工重试', async () => {
  const failing = await createDraft(mailPath, { chatFn: fakeChat })
  confirmDraft(failing.id)
  await assert.rejects(() => sendDraft(failing.id, { transport: makeTransport('fail'), config }), /550/)
  assert.equal(getDraft(failing.id).status, 'send-failed')

  // 人工确认失败后重新确认并发送
  confirmDraft(failing.id)
  const retry = makeTransport()
  const ok = await sendDraft(failing.id, { transport: retry, config })
  assert.equal(ok.status, 'sent')
  assert.equal(retry.calls.length, 1)
})

await check('空收件人拦下', async () => {
  const draft2 = await createDraft(mailPath, { chatFn: fakeChat })
  const state = getDraft(draft2.id)
  state.to = ''
  state.status = 'confirmed'
  saveDraft(state)
  await assert.rejects(() => sendDraft(draft2.id, { transport: makeTransport(), config }), SendBlocked)
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
fs.rmSync(temp, { recursive: true, force: true })
process.stdout.write(failed.length === 0 ? '\n投递护栏通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1
