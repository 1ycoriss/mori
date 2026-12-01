#!/usr/bin/env node
/**
 * M0 验收：三种输入 + 重放不重复 + 退出码。
 * 全程在临时目录里跑，不污染真实 vault。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-m0-'))
process.env.PA_ROOT = temp
for (const dir of ['vault/inbox', 'vault/attachments']) {
  fs.mkdirSync(path.join(temp, dir), { recursive: true })
}

const { capture } = await import('../lib/capture.mjs')
const { VAULT } = await import('../lib/paths.mjs')

// 1x1 透明 PNG，够用来验证附件落盘与引用
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const results = []
async function check(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

const textNote = await capture({
  channel: 'test',
  externalId: 'msg-text',
  text: '记住：周五前交体检报告',
})

const imageNote = await capture({
  channel: 'test',
  externalId: 'msg-image',
  kind: 'image',
  text: '报名页面截图',
  files: [{ buffer: PNG, filename: 'shot.png' }],
})

const replay = await capture({
  channel: 'test',
  externalId: 'msg-text',
  text: '记住：周五前交体检报告',
})

const inboxFiles = () => fs.readdirSync(path.join(VAULT, 'inbox'), { recursive: true })
  .filter((item) => String(item).endsWith('.md'))

await check('文字入库', () => {
  assert.equal(textNote.status, 'created')
  assert.ok(fs.existsSync(path.join(VAULT, textNote.relPath)))
  assert.ok(textNote.commit, '应当产生 commit')
})

await check('图片入库并引用', () => {
  assert.equal(imageNote.status, 'created')
  const body = fs.readFileSync(path.join(VAULT, imageNote.relPath), 'utf8')
  assert.match(body, /!\[图片\]\(\.\.\/\.\.\/attachments\//)
  const attachments = fs.readdirSync(path.join(temp, 'vault/attachments'), { recursive: true })
    .filter((item) => String(item).endsWith('.png'))
  assert.equal(attachments.length, 1, '相同图片应只存一份')
})

await check('重放不产生新文件', () => {
  assert.equal(replay.status, 'duplicate')
  assert.equal(replay.relPath, textNote.relPath)
  assert.equal(inboxFiles().length, 2, '两次真实输入只应有两个文件')
})

await check('账本记录全部写入', () => {
  const ledger = fs.readFileSync(path.join(temp, '.local/state/ledger.jsonl'), 'utf8')
    .trim().split('\n')
  assert.equal(ledger.length, 2, '重放不应写入账本')
})

await check('frontmatter 可解析', async () => {
  const raw = fs.readFileSync(path.join(VAULT, textNote.relPath), 'utf8')
  assert.match(raw, /^---\nid: "[0-9a-f-]{36}"\nsource: "test"\n/)
})

// 只有 @、没有正文的消息，不该在资料库里留下空文件
const emptyNote = await capture({ channel: 'test', externalId: 'msg-empty', text: '   ' })

await check('空消息不产生文件，但仍记账', () => {
  assert.equal(emptyNote.status, 'empty')
  assert.equal(inboxFiles().length, 2, '空消息不应新增文件')
  const lines = fs.readFileSync(path.join(temp, '.local/state/ledger.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 3)
  assert.equal(JSON.parse(lines[2]).skipped, true)
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
fs.rmSync(temp, { recursive: true, force: true })
process.stdout.write(failed.length === 0 ? '\nM0 验收通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1

