import fs from 'node:fs'
import path from 'node:path'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { capture } from './capture.mjs'
import { commitPaths } from './git.mjs'
import { judge } from './mail-filter.mjs'
import { record as recordLedger } from './ledger.mjs'
import { loadSecrets } from './secrets.mjs'
import { MAIL_DIR, STATE, toRepoPath } from './paths.mjs'

/**
 * 邮件接入（QQ 邮箱 IMAP/SMTP）。
 *
 * 三条和收件箱一致的纪律：
 * 1. **去重靠 Message-ID**，不是 UID——换文件夹、重装客户端都会变 UID；
 * 2. 游标只在真正入库之后才前移，中途失败下次会重来；
 * 3. 抓取失败绝不写游标，宁可重复检查，也不能漏一封。
 */

const QQ_IMAP = { host: 'imap.qq.com', port: 993, secure: true }
const QQ_SMTP = { host: 'smtp.qq.com', port: 465, secure: true }

const STATE_FILE = path.join(STATE, 'mail.json')

/** 第一次接入时往回看的封数，避免把整个邮箱拉下来 */
const FIRST_RUN_BACKLOG = 10

export function mailConfig() {
  const { mail } = loadSecrets()
  if (!mail?.user || !mail?.authCode) {
    throw new Error('缺少 mail.user / mail.authCode（QQ 邮箱地址 + 授权码）')
  }
  return {
    user: mail.user,
    authCode: mail.authCode,
    imap: mail.imap ?? QQ_IMAP,
    smtp: mail.smtp ?? QQ_SMTP,
  }
}

function readState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    return { lastUid: Number(parsed.lastUid) || 0, updatedAt: parsed.updatedAt ?? null }
  } catch {
    return { lastUid: 0, updatedAt: null }
  }
}

function writeState(state) {
  fs.mkdirSync(STATE, { recursive: true })
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8')
}

const SKIP_LOG = path.join(STATE, 'mail-skipped.jsonl')

/** 被过滤掉的邮件留一条元数据，便于日后复盘「是不是错杀了」。 */
function appendSkipLog(message, verdict) {
  fs.mkdirSync(STATE, { recursive: true })
  fs.appendFileSync(SKIP_LOG, `${JSON.stringify({
    at: new Date().toISOString(),
    uid: message.uid,
    messageId: message.messageId,
    from: message.from,
    subject: message.subject,
    category: verdict.category,
    reason: verdict.reason,
    by: verdict.by,
  })}\n`, 'utf8')
}

async function withClient(task) {
  const config = mailConfig()
  const client = new ImapFlow({
    host: config.imap.host,
    port: config.imap.port,
    secure: config.imap.secure,
    auth: { user: config.user, pass: config.authCode },
    logger: false,
  })
  await client.connect()
  try {
    return await task(client, config)
  } finally {
    await client.logout().catch(() => {})
  }
}

function htmlToText(html) {
  return String(html ?? '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 连通性自检，不写任何状态。 */
export async function checkConnection() {
  return withClient(async (client, config) => {
    const lock = await client.getMailboxLock('INBOX')
    try {
      return {
        user: config.user,
        exists: client.mailbox.exists,
        uidNext: client.mailbox.uidNext,
      }
    } finally {
      lock.release()
    }
  })
}

/**
 * 拉取游标之后的新邮件。
 * @param {{ limit?: number, mailbox?: string }} [options]
 */
export async function fetchNew({ limit = 20, mailbox = 'INBOX' } = {}) {
  const state = readState()
  return withClient(async (client) => {
    const lock = await client.getMailboxLock(mailbox)
    try {
      const uidNext = Number(client.mailbox.uidNext ?? 1)
      const start = state.lastUid > 0
        ? state.lastUid + 1
        : Math.max(1, uidNext - FIRST_RUN_BACKLOG)
      if (start >= uidNext) return { messages: [], maxUid: state.lastUid, state }

      const messages = []
      for await (const item of client.fetch(`${start}:*`, { uid: true, envelope: true, source: true }, { uid: true })) {
        const parsed = await simpleParser(item.source)
        const headers = parsed.headers
        messages.push({
          uid: item.uid,
          messageId: parsed.messageId ?? `uid-${item.uid}`,
          from: parsed.from?.text ?? '',
          to: parsed.to?.text ?? '',
          subject: parsed.subject ?? '',
          date: parsed.date ?? new Date(),
          text: (parsed.text ?? '').trim() || htmlToText(parsed.html),
          inReplyTo: parsed.inReplyTo ?? '',
          references: Array.isArray(parsed.references) ? parsed.references.join(' ') : (parsed.references ?? ''),
          // 群发邮件的强信号，粗筛直接用它
          bulk: Boolean(headers.get('list-unsubscribe') ?? headers.get('list-id')),
          precedence: String(headers.get('precedence') ?? ''),
        })
        if (messages.length >= limit) break
      }
      const maxUid = messages.length > 0 ? messages[messages.length - 1].uid : state.lastUid
      return { messages, maxUid, state }
    } finally {
      lock.release()
    }
  })
}

/**
 * 最近入库的邮件，按收信时间倒序。
 * 用于「让我看看有什么」——后台静默同步过之后，用户手动查时不该只会说「没有新邮件」。
 * @param {number} [limit]
 */
export function recentMail(limit = 5) {
  const dir = MAIL_DIR
  if (!fs.existsSync(dir)) return []
  const files = []
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.md')) files.push(full)
    }
  }
  walk(dir)

  return files
    .map((file) => {
      const head = fs.readFileSync(file, 'utf8').slice(0, 2048)
      const field = (name) => head.match(new RegExp(`^${name}: "(.*)"$`, 'm'))?.[1] ?? ''
      return {
        path: toRepoPath(file),
        subject: field('subject') || field('title'),
        from: field('from'),
        receivedAt: field('received_at'),
      }
    })
    .sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)))
    .slice(0, limit)
}

/**
 * 检查邮箱并把新邮件写进 vault。重复调用不会重复入库。
 * @param {{ limit?: number }} [options]
 */
/**
 * 把游标直接推到最新，跳过历史积压。
 * 用于「只跟进新邮件」：不想把整个邮箱一次性拖进 vault 时。
 */
export async function resetCursor() {
  return withClient(async (client) => {
    const lock = await client.getMailboxLock('INBOX')
    try {
      const uidNext = Number(client.mailbox.uidNext ?? 1)
      writeState({ lastUid: uidNext - 1, updatedAt: new Date().toISOString() })
      return { lastUid: uidNext - 1, exists: client.mailbox.exists }
    } finally {
      lock.release()
    }
  })
}

export async function checkMail({ limit = 20, fetchFn = fetchNew, judgeFn = judge } = {}) {
  const { messages, maxUid, state } = await fetchFn({ limit })

  const results = []
  const written = []
  for (const message of messages) {
    // 「只收集重要信息」：先规则粗筛，再让模型判断是否需要本人行动
    const verdict = await judgeFn(message)
    if (!verdict.important) {
      recordLedger({
        channel: 'mail',
        externalId: message.messageId,
        skipped: true,
        reason: verdict.reason,
        relPath: null,
        commit: null,
        at: new Date().toISOString(),
        title: message.subject ?? '',
      })
      appendSkipLog(message, verdict)
      results.push({ status: 'skipped', path: null, subject: message.subject, from: message.from, reason: verdict.reason })
      continue
    }
    message.importance = verdict

    const result = await capture({
      channel: 'mail',
      externalId: message.messageId,
      kind: 'mail',
      text: message.text,
      title: message.subject || '(无主题)',
      receivedAt: message.date instanceof Date ? message.date : new Date(message.date),
      subdir: 'mail',
      // 一封一个 commit 会把历史刷成噪音，改为整批提交一次
      commit: false,
      extra: {
        from: message.from,
        to: message.to,
        subject: message.subject || '(无主题)',
        uid: String(message.uid),
        in_reply_to: message.inReplyTo ?? '',
        references: message.references ?? '',
        category: message.importance?.category ?? '',
        category_reason: message.importance?.reason ?? '',
      },
    })
    if (result.status === 'created' && result.relPath) written.push(result.relPath)
    results.push({
      status: result.status,
      path: result.relPath ?? null,
      subject: message.subject,
      from: message.from,
    })
  }

  if (written.length > 0) {
    commitPaths(written, `mail: 收取 ${written.length} 封`)
  }

  // 游标只在整批处理完之后前移
  if (maxUid > state.lastUid) writeState({ lastUid: maxUid, updatedAt: new Date().toISOString() })

  return results
}
