#!/usr/bin/env node
/**
 * 检索、带出处问答、以及「问到数字就回原图重读精确档」。
 * 不调模型、不调视觉，chat 与 enrich 都用替身。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-ask-'))
process.env.PA_ROOT = temp

const inbox = path.join(temp, 'vault/inbox/2026-12-01')
fs.mkdirSync(inbox, { recursive: true })

const imageNote = path.join(inbox, '165143-图片.md')
fs.writeFileSync(imageNote, [
  '---',
  'id: "a"',
  'source: "feishu"',
  'external_id: "om_a"',
  'received_at: "2026-12-01T16:51:43+08:00"',
  'kind: "image"',
  'title: "（图片）"',
  'attachments:',
  '  - "vault/attachments/2026-12-01/x.jpg"',
  'description: "Chobani奶油曲奇味希腊酸奶翻趣杯商品页"',
  'tags: ["Chobani", "希腊酸奶"]',
  'enriched_at: "2026-12-01T16:55:12+08:00"',
  'enriched_mode: "fast"',
  '---',
  '',
  '## 机器描述',
  '',
  '| 项 | 值 |',
  '|---|---|',
  '| 品名 | Chobani奶油曲奇味希腊酸奶翻趣杯 |',
  '| 价格 | ¥205.11起 |',
].join('\n'), 'utf8')

fs.writeFileSync(path.join(inbox, '170000-体检.md'), [
  '---',
  'id: "b"',
  'source: "feishu"',
  'external_id: "om_b"',
  'received_at: "2026-12-01T17:00:00+08:00"',
  'kind: "text"',
  'title: "体检报告"',
  'attachments: []',
  '---',
  '',
  '记住：周五前交体检报告',
].join('\n'), 'utf8')

fs.writeFileSync(path.join(inbox, '171000-会议.md'), [
  '---',
  'id: "c"',
  'source: "feishu"',
  'external_id: "om_c"',
  'received_at: "2026-12-01T17:10:00+08:00"',
  'kind: "text"',
  'title: "周会"',
  'attachments: []',
  '---',
  '',
  '下周三开组会，讨论排期',
].join('\n'), 'utf8')

const { loadDocuments, searchIn, retrieve, tokenize } = await import('../lib/index.mjs')
const { ask, needsPrecise } = await import('../lib/ask.mjs')
const { VAULT } = await import('../lib/paths.mjs')

const results = []
function check(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

const docs = loadDocuments()

check('中文按二元组切词', () => {
  assert.deepEqual(tokenize('酸奶'), ['酸奶'])
  assert.ok(tokenize('Chobani酸奶').includes('chobani'))
})

check('能按描述命中图片笔记', () => {
  assert.equal(searchIn('上次那个酸奶', docs)[0].doc.path, 'inbox/2026-12-01/165143-图片.md')
})

check('能按标题命中文字笔记', () => {
  assert.equal(searchIn('体检', docs)[0].doc.path, 'inbox/2026-12-01/170000-体检.md')
})

check('无关问题没有结果', () => {
  assert.equal(searchIn('量子纠缠', docs).length, 0)
})

check('检索结果带路径、片段和全文', () => {
  const [hit] = retrieve('酸奶多少钱')
  assert.ok(hit.excerpt.length > 0)
  assert.match(hit.content, /¥205\.11/, '全文里要能读到价格')
})

check('精确意图识别', () => {
  assert.equal(needsPrecise('上次那个酸奶多少钱'), true)
  assert.equal(needsPrecise('那张酸奶的图是什么'), false)
})

const captured = []
const fakeChat = async (messages, options) => {
  captured.push({ messages, options })
  return '¥205.11 起，6 杯装。[vault/inbox/2026-12-01/165143-图片.md]'
}

const enrichCalls = []
const noopEnrich = async (relPath) => {
  enrichCalls.push(relPath)
  return { status: 'skipped' }
}

const basic = await ask('那张酸奶的图讲的是什么', { chatFn: fakeChat, enrichFn: noopEnrich })

check('回答里带出处', () => {
  assert.match(basic.answer, /165143-图片\.md/)
  assert.equal(basic.hits.length, 1)
})

check('不是精确问题就不重读原图', () => {
  assert.deepEqual(enrichCalls, [])
  assert.deepEqual(basic.refined, [])
})

check('送给模型的上下文包含原文价格', () => {
  const prompt = captured[0].messages[0].content
  assert.match(prompt, /¥205\.11/)
  assert.match(prompt, /只依据下面「资料」/)
})

// 精确档重读：替身把笔记里的价格改掉，模拟原图重读得到更准的值
const preciseCalls = []
const preciseEnrich = async (relPath) => {
  preciseCalls.push(relPath)
  const absolute = path.join(VAULT, relPath)
  fs.writeFileSync(absolute, fs.readFileSync(absolute, 'utf8').replace('¥205.11起', '¥199.00起'), 'utf8')
  return { status: 'enriched' }
}

captured.length = 0
const exact = await ask('上次那个酸奶多少钱', { chatFn: fakeChat, enrichFn: preciseEnrich })

check('问到金额时会回原图重读精确档', () => {
  assert.deepEqual(preciseCalls, ['inbox/2026-12-01/165143-图片.md'])
  assert.equal(exact.refined.length, 1)
})

check('重读后的内容替换了旧描述', () => {
  const prompt = captured[0].messages[0].content
  assert.match(prompt, /¥199\.00/, '应当用重读后的值')
  assert.doesNotMatch(prompt, /¥205\.11/)
})

const noHit = await ask('量子纠缠', { chatFn: fakeChat, enrichFn: noopEnrich })

check('查不到时不调模型', () => {
  assert.equal(noHit.hits.length, 0)
  assert.match(noHit.answer, /没有找到/)
  assert.equal(captured.length, 1, '不应产生第二次模型调用')
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
fs.rmSync(temp, { recursive: true, force: true })
process.stdout.write(failed.length === 0 ? '\n检索与问答通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1
