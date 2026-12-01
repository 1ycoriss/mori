import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import nodemailer from 'nodemailer'
import { VAULT } from './paths.mjs'
import { timeParts } from './time.mjs'
import { commitPaths } from './git.mjs'
import { mailConfig } from './mail.mjs'
import { getDraft, saveDraft } from './draft.mjs'

/**
 * 投递。整个系统里唯一会「对外产生后果」的地方，所以每一步都先落盘再动作。
 *
 * 两阶段：
 *   confirmed → sending（先写盘）→ 投递 → sent
 *
 * 为什么先写 sending：如果投递途中进程死掉，重启后那封草稿停在 sending，
 * 它**不会被自动重试**——因为我们无法知道邮件到底发出去没有。
 * 宁可让一个人来判断，也不要重复发一封邮件给 HR。
 */

/** 草稿里残留的待确认占位符。带着它发出去，就是把内部批注发给了对方。 */
const PLACEHOLDER = /【待确认[^】]*】/

export class SendBlocked extends Error {}

function createTransport(config) {
  return nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.user, pass: config.authCode },
  })
}

/**
 * 只验证 SMTP 能不能连上、凭据对不对，不投递任何东西。
 * @param {any} [config]
 */
export async function verifySmtp(config) {
  const settings = config ?? mailConfig()
  const transport = createTransport(settings)
  await transport.verify()
  return { user: settings.user, host: settings.smtp.host, port: settings.smtp.port }
}

/**
 * 发送前检查。任何一条不满足都不发。
 * @param {any} draft
 */
export function preflight(draft) {
  if (!draft) throw new SendBlocked('找不到这个草稿')
  if (draft.status === 'sent') throw new SendBlocked(`草稿 ${draft.id} 已经发送过了`)
  if (draft.status === 'sending') {
    throw new SendBlocked(
      `草稿 ${draft.id} 停在「发送中」——上次投递可能没走完。\n`
      + '我不能确定那封邮件到底发出去没有，所以不会自动重试。请先去邮箱确认，再决定是否重发。',
    )
  }
  if (draft.status !== 'confirmed') throw new SendBlocked(`草稿 ${draft.id} 还没确认，先回「确认 ${draft.id}」`)
  if (!draft.to) throw new SendBlocked(`草稿 ${draft.id} 没有收件人地址`)
  if (!draft.body || draft.body.trim() === '') throw new SendBlocked(`草稿 ${draft.id} 是空的`)

  const leftover = draft.body.match(PLACEHOLDER)
  if (leftover) {
    throw new SendBlocked(
      `正文里还有占位符：${leftover[0]}\n`
      + '这是写给你自己看的批注，发出去等于把它也发给对方。\n'
      + `先回「改 ${draft.id}: 完整正文」把它改掉再发。`,
    )
  }
  return true
}

/** 发出去的东西也要留档，否则「往来」只有一半。 */
function archiveSent(draft, messageId) {
  const slots = timeParts()
  const dir = path.join(VAULT, 'mail', slots.date)
  fs.mkdirSync(dir, { recursive: true })
  const slug = String(draft.subject).replace(/[\\/:*?"<>|]/g, '').slice(0, 40) || 'sent'
  const file = path.join(dir, `${slots.hms}-已发送-${slug}.md`)

  const content = [
    '---',
    `id: "${crypto.randomUUID()}"`,
    'source: "mail-out"',
    `external_id: ${JSON.stringify(messageId ?? '')}`,
    `received_at: ${JSON.stringify(slots.iso)}`,
    'kind: "mail-out"',
    `title: ${JSON.stringify(draft.subject)}`,
    `to: ${JSON.stringify(draft.to)}`,
    `subject: ${JSON.stringify(draft.subject)}`,
    `draft_id: ${JSON.stringify(draft.id)}`,
    `in_reply_to: ${JSON.stringify(draft.inReplyTo ?? '')}`,
    'attachments: []',
    '---',
    '',
    draft.body,
  ].join('\n')

  fs.writeFileSync(file, content, 'utf8')
  const repoPath = path.relative(VAULT, file).split(path.sep).join('/')
  commitPaths([repoPath], `mail: 发出「${draft.subject.slice(0, 30)}」`)
  return repoPath
}

/**
 * 真正发送一封已确认的草稿。
 * @param {string} id
 * @param {{ transport?: { sendMail: (options: any) => Promise<any> }, config?: any }} [options]
 */
export async function sendDraft(id, { transport, config } = {}) {
  const draft = getDraft(id)
  preflight(draft)

  const settings = config ?? mailConfig()
  const sender = transport ?? createTransport(settings)

  // 先写 sending，再动作
  draft.status = 'sending'
  draft.sendingAt = new Date().toISOString()
  saveDraft(draft)

  try {
    const info = await sender.sendMail({
      from: settings.user,
      to: draft.to,
      subject: draft.subject,
      text: draft.body,
      inReplyTo: draft.inReplyTo || undefined,
      references: draft.references || undefined,
    })

    const final = getDraft(id)
    final.status = 'sent'
    final.sentAt = new Date().toISOString()
    final.smtpMessageId = info?.messageId ?? ''
    saveDraft(final)

    const archivePath = archiveSent(final, info?.messageId)
    return { status: 'sent', id, to: final.to, subject: final.subject, archivePath }
  } catch (error) {
    const failed = getDraft(id)
    failed.status = 'send-failed'
    failed.error = String(error?.message ?? error).slice(0, 300)
    failed.failedAt = new Date().toISOString()
    saveDraft(failed)
    throw error
  }
}
