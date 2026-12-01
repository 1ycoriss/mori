import fs from 'node:fs'
import path from 'node:path'
import { STATE, VAULT } from './paths.mjs'
import { chat } from './llm.mjs'
import { parseNote, retrieve } from './index.mjs'

/**
 * 回复草稿。
 *
 * 铁律：**发出去的必须是人确认过的最终版**。
 * 所以这里只负责「起草 / 修改 / 标为已确认」，真正投递是另一件事（send.mjs），
 * 而且只有 status === 'confirmed' 的草稿才有资格进入投递。
 */

const DIR = path.join(STATE, 'drafts')

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true })
}

function draftFile(id) {
  return path.join(DIR, `${id}.json`)
}

function readAll() {
  ensureDir()
  return fs.readdirSync(DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'))
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
}

export function listDrafts() {
  return readAll()
}

export function getDraft(id) {
  const file = draftFile(id)
  if (!fs.existsSync(file)) return undefined
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function saveDraft(draft) {
  ensureDir()
  fs.writeFileSync(draftFile(draft.id), JSON.stringify(draft, null, 2), 'utf8')
  return draft
}

function nextId() {
  const existing = readAll()
  const max = existing.reduce((acc, item) => {
    const number = Number(String(item.id).replace(/^d/, ''))
    return Number.isFinite(number) ? Math.max(acc, number) : acc
  }, 0)
  return `d${max + 1}`
}

/** 从 `"张三" <a@b.com>` 里取出地址 */
export function extractAddress(from) {
  const matched = String(from ?? '').match(/<([^>]+)>/)
  if (matched) return matched[1].trim()
  const bare = String(from ?? '').trim()
  return /^[^\s@]+@[^\s@]+$/.test(bare) ? bare : ''
}

const INSTRUCTIONS = `你在替用户起草一封回信。

最重要的一条：**这是一封要发给对方的邮件，读者是收件人，不是用户自己。**
不要在正文里写"请确认你是否参加"这种对自己说的话。

规则：
1. 用用户本人的口吻，简洁直接，不要模板腔。
2. 只输出邮件正文，不要写主题、不要写署名。
3. 无法确定的具体信息（时间、地点、金额、材料），用【待确认：具体是什么】占位。
   占位符是给用户动手改的，不能让它把句子变成对收件人的提问。
4. 如果核心决策未知（去不去、接受还是拒绝），**按最可能的那一版直接写**，
   并在开头用一行【待确认：…】标出唯一需要用户改的地方。不要写成一封含糊其辞的信。
5. 中文，300 字以内。`

/**
 * 根据一封邮件起草回复。
 * @param {string} mailPath 邮件笔记的相对路径
 * @param {{ chatFn?: typeof chat, retrieveFn?: typeof retrieve }} [options]
 */
export async function createDraft(mailPath, { chatFn = chat, retrieveFn = retrieve } = {}) {
  const absolute = path.join(VAULT, mailPath)
  if (!fs.existsSync(absolute)) throw new Error(`找不到邮件：${mailPath}`)
  const { fields, body } = parseNote(fs.readFileSync(absolute, 'utf8'))

  const subject = fields.subject ?? fields.title ?? ''
  const from = fields.from ?? ''

  // 关联资料库：同一发件人、同一主题的历史往来
  const query = `${subject} ${String(body).slice(0, 160)}`
  const related = retrieveFn(query, { limit: 4 })
    .filter((hit) => hit.path !== mailPath)
    .map((hit) => `- ${hit.path}\n  ${hit.excerpt}`)
    .join('\n')

  const prompt = [
    INSTRUCTIONS,
    '',
    '邮件原文：',
    `发件人：${from}`,
    `主题：${subject}`,
    `正文：\n${String(body).slice(0, 1500)}`,
    '',
    related ? `用户资料库里可能相关的资料：\n${related}` : '',
    '',
    '请输出正文。',
  ].filter(Boolean).join('\n')

  const replyBody = await chatFn([{ role: 'user', content: prompt }], { thinking: false })

  return saveDraft({
    id: nextId(),
    createdAt: new Date().toISOString(),
    status: 'draft',
    mailPath,
    mailMessageId: fields.external_id ?? '',
    inReplyTo: fields.in_reply_to ?? '',
    references: fields.references ?? '',
    to: extractAddress(from),
    from: from,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    body: replyBody.trim(),
    originalBody: replyBody.trim(),
    edits: [],
  })
}

/**
 * 修改草稿正文。整段替换——你要的是「最后一版」。
 * @param {string} id
 * @param {string} text
 */
export function editDraft(id, text) {
  const draft = getDraft(id)
  if (!draft) throw new Error(`没有这个草稿：${id}`)
  if (draft.status === 'sent') throw new Error(`草稿 ${id} 已经发送，不能再改`)
  draft.edits.push({ at: new Date().toISOString(), from: draft.body.slice(0, 120) })
  draft.body = String(text).trim()
  draft.status = 'draft'
  return saveDraft(draft)
}

/**
 * 标记为已确认。只有确认过的草稿才允许投递。
 * @param {string} id
 */
export function confirmDraft(id) {
  const draft = getDraft(id)
  if (!draft) throw new Error(`没有这个草稿：${id}`)
  if (!draft.to) throw new Error(`草稿 ${id} 没有收件人地址`)
  if (draft.body.trim() === '') throw new Error(`草稿 ${id} 是空的`)
  draft.status = 'confirmed'
  draft.confirmedAt = new Date().toISOString()
  return saveDraft(draft)
}

/** 把草稿排成手机上读得顺的文本。 */
export function formatDraft(draft) {
  return [
    `📝 草稿 ${draft.id}`,
    `收件人：${draft.from}`,
    `主题：${draft.subject}`,
    '',
    draft.body,
    '',
    `—— 回复「确认 ${draft.id}」发送；「改 ${draft.id}: 新正文」整段替换`,
  ].join('\n')
}
