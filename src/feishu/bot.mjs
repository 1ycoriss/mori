#!/usr/bin/env node
/**
 * 飞书长连接入口。
 *
 * 三条硬约束决定了这里的写法：
 * 1. 长连接要求 3 秒内 ack，否则平台会重推 → 所以处理器只入队、不干活。
 * 2. 重推、重连、手动重放都可能重复投递 → 靠 (channel, message_id) 账本去重。
 * 3. 离线期间的事件不会补发 → 启动时按 chat 补拉一次。
 */
import fs from 'node:fs'
import path from 'node:path'
import * as Lark from '@larksuiteoapi/node-sdk'
import { capture, formatReceipt } from '../lib/capture.mjs'
import { loadSecrets } from '../lib/secrets.mjs'
import { CURSOR, LOGS, STATE } from '../lib/paths.mjs'
import { timeParts } from '../lib/time.mjs'
import { normalizeMessage, parseContent } from './normalize.mjs'
import { enrichNote } from '../lib/enrich.mjs'
import { ask, formatAnswer } from '../lib/ask.mjs'
import { checkMail, mailConfig, recentMail } from '../lib/mail.mjs'
import { createDraft, editDraft, confirmDraft, getDraft, listDrafts, formatDraft } from '../lib/draft.mjs'
import { sendDraft } from '../lib/send.mjs'
import { lookup, record } from '../lib/ledger.mjs'

const CHANNEL = 'feishu'

/**
 * 补拉至少回溯这么久。取 24 小时的理由：足够覆盖一次关机过夜，
 * 代价只是启动时多扫几条消息（重复的会被账本跳过）。
 */
const LOOKBACK_MS = 24 * 3600 * 1000

/**
 * 只有「刚发生」的消息才回执。补拉回来的旧消息照样入库，但不打扰——
 * 否则开机一次会把一整天的历史都回执一遍。
 */
const REPLY_WINDOW_MS = 30 * 60 * 1000

function log(level, ...parts) {
  const line = `[${timeParts().iso}] ${level} ${parts.map((p) => (p instanceof Error ? p.message : String(p))).join(' ')}`
  fs.mkdirSync(LOGS, { recursive: true })
  fs.appendFileSync(path.join(LOGS, 'bot.log'), `${line}\n`, 'utf8')
  process.stdout.write(`${line}\n`)
}

// ---------------------------------------------------------------- 串行队列

const queue = []
let draining = false

function enqueue(job) {
  queue.push(job)
  if (!draining) void drain()
}

async function drain() {
  draining = true
  while (queue.length > 0) {
    const job = queue.shift()
    try {
      await job()
    } catch (error) {
      log('ERROR', error)
    }
  }
  draining = false
}

// ---------------------------------------------------------------- 图片补描述

const enrichQueue = []
let enriching = false

function scheduleEnrich(job) {
  enrichQueue.push(job)
  if (!enriching) void runEnrichQueue()
}

/**
 * 独立的串行队列：一次只跑一个视觉调用，失败不影响消息入库。
 */
async function runEnrichQueue() {
  enriching = true
  while (enrichQueue.length > 0) {
    const job = enrichQueue.shift()
    try {
      const result = await enrichNote(job.relPath)
      log('ENRICH', result.status, job.relPath, result.summary ?? '')
      if (result.status === 'enriched' && job.announce) {
        const fields = (result.fields ?? [])
          .slice(0, 4)
          .map((item) => `${item.k}：${item.v}`)
          .join('\n')
        const text = [`🔍 看图结果`, result.summary, fields].filter(Boolean).join('\n')
        await job.client.im.message.reply({
          path: { message_id: job.messageId },
          data: { msg_type: 'text', content: JSON.stringify({ text }) },
        })
      }
    } catch (error) {
      log('WARN', '图片描述失败', job.relPath, error)
    }
  }
  enriching = false
}

// ---------------------------------------------------------------- 补拉游标

/** @type {Record<string, { lastSeenMs: number }>} */
let chats = {}

function loadChats() {
  fs.mkdirSync(STATE, { recursive: true })
  try {
    chats = JSON.parse(fs.readFileSync(CURSOR, 'utf8'))
  } catch {
    chats = {}
  }
}

function saveChats() {
  fs.mkdirSync(STATE, { recursive: true })
  fs.writeFileSync(CURSOR, JSON.stringify(chats, null, 2), 'utf8')
}

function bumpChat(chatId, createTimeMs) {
  const current = chats[chatId]?.lastSeenMs ?? 0
  if (createTimeMs > current) {
    chats[chatId] = { lastSeenMs: createTimeMs }
    saveChats()
  }
}

// ---------------------------------------------------------------- 消息处理

/** 机器人自己的 open_id，启动时拉一次；用来剔除「@机器人」这层称呼。 */
let selfOpenId

async function replyText(client, messageId, text) {
  try {
    await client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: 'text', content: JSON.stringify({ text }) },
    })
  } catch (error) {
    log('WARN', '回执发送失败', messageId, error)
  }
}

const HELP_TEXT = [
  '可以直接用：',
  '',
  '发文字 / 图片 → 收进资料库',
  '?你的问题    → 检索资料库并带出处回答',
  '/mail        → 检查邮箱（会过滤掉广告和不需要行动的邮件）',
  '/draft m1    → 按第 1 封邮件起草回复',
  '改 d1: 新正文 → 整段替换草稿内容',
  '确认 d1      → 确认并真的发送（正文里还有【待确认】会被拦下）',
  '/drafts      → 列出草稿',
  '/help        → 这张说明',
].join('\n')

const MAIL_REFS = path.join(STATE, 'mail-refs.json')

function readRefs() {
  try {
    return JSON.parse(fs.readFileSync(MAIL_REFS, 'utf8'))
  } catch {
    return {}
  }
}

function writeRefs(map) {
  fs.mkdirSync(STATE, { recursive: true })
  fs.writeFileSync(MAIL_REFS, JSON.stringify(map, null, 2), 'utf8')
}

/** 同一条消息只处理一次。重推、重连、手动重放都不该触发第二次动作。 */
function claim(message, kind, title) {
  if (lookup(CHANNEL, message.messageId)) return false
  record({
    channel: CHANNEL,
    externalId: message.messageId,
    kind,
    relPath: null,
    commit: null,
    at: new Date().toISOString(),
    title: String(title ?? '').slice(0, 60),
  })
  return true
}

/** 命令入口。命令也走账本，避免重推时重复执行。 */
async function handleCommand(message, text, client) {
  bumpChat(message.chatId, message.createTimeMs)

  const parts = text.trim().split(/\s+/)
  const name = parts[0].toLowerCase()
  const arg = parts[1]
  if (!claim(message, 'command', name)) return

  if (name === '/help') {
    await replyText(client, message.messageId, HELP_TEXT)
    return
  }

  if (name === '/drafts') {
    const all = listDrafts()
    await replyText(
      client,
      message.messageId,
      all.length === 0 ? '没有草稿。' : all.map((d) => `${d.id}  [${d.status}]  ${d.subject}`).join('\n'),
    )
    return
  }

  if (name === '/mail') {
    await replyText(client, message.messageId, '正在检查邮箱…')
    let fresh = 0
    try {
      const results = await checkMail({ limit: 10 })
      fresh = results.filter((item) => item.status === 'created').length
    } catch (error) {
      await replyText(client, message.messageId, `邮箱检查失败：${error.message}`)
      return
    }

    // 后台会静默同步，所以这里展示的是「最近的邮件」，不只是本次新增
    const recent = recentMail(6)
    if (recent.length === 0) {
      await replyText(client, message.messageId, '还没有邮件入库。')
      return
    }
    const refs = {}
    const lines = recent.map((item, index) => {
      const ref = `m${index + 1}`
      refs[ref] = item.path
      const date = String(item.receivedAt).slice(0, 10)
      return `${ref}  ${date}  ${item.subject}\n     ← ${item.from}`
    })
    writeRefs(refs)
    const head = fresh > 0 ? `本次新增 ${fresh} 封。最近 ${recent.length} 封：` : `最近 ${recent.length} 封：`
    await replyText(client, message.messageId, `${head}\n\n${lines.join('\n')}\n\n要回哪封，发 /draft m1`)
    return
  }

  if (name === '/draft') {
    const mailPath = readRefs()[arg]
    if (!mailPath) {
      await replyText(client, message.messageId, '先发 /mail 看看有哪些邮件，再用 /draft m1')
      return
    }
    await replyText(client, message.messageId, `按 ${arg} 起草中，稍等…`)
    try {
      const draft = await createDraft(mailPath)
      await replyText(client, message.messageId, formatDraft(draft))
    } catch (error) {
      await replyText(client, message.messageId, `起草失败：${error.message}`)
    }
    return
  }

  await replyText(client, message.messageId, `没有这个命令：${name}\n\n${HELP_TEXT}`)
}

/**
 * 「改 d1: …」「确认 d1」。
 * 这两条不是命令语法（不想让你记斜杠），所以单独认。
 * @returns {Promise<boolean>} 是否是草稿操作
 */
async function handleDraftAction(message, text, client) {
  const edit = text.match(/^\s*(?:改|修改)\s*(d\d+)\s*[:：]\s*([\s\S]+)$/)
  const confirm = text.match(/^\s*确认\s*(d\d+)\s*$/)
  if (!edit && !confirm) return false

  bumpChat(message.chatId, message.createTimeMs)
  const id = (edit ?? confirm)[1]
  if (!claim(message, 'draft-action', id)) return true

  try {
    if (edit) {
      const draft = editDraft(id, edit[2])
      await replyText(client, message.messageId, `已更新 ${draft.id}，现在是这一版：\n\n${formatDraft(draft)}`)
      return true
    }
    const draft = confirmDraft(id)
    await replyText(client, message.messageId, `${draft.id} 已确认，正在发送…`)
    try {
      const sent = await sendDraft(draft.id)
      await replyText(
        client,
        message.messageId,
        `✅ 已发送\n收件人：${sent.to}\n主题：${sent.subject}\n归档：${sent.archivePath}`,
      )
    } catch (error) {
      await replyText(client, message.messageId, `⚠️ 没有发出：${error.message}`)
    }
  } catch (error) {
    await replyText(client, message.messageId, `操作失败：${error.message}`)
  }
  return true
}

/**
 * 提问：检索资料库 → 带出处回答。
 * 用账本去重，重推不会重复回答。
 */
async function handleQuestion(message, question, client) {
  bumpChat(message.chatId, message.createTimeMs)

  const trimmed = question.trim()
  if (trimmed === '') {
    await replyText(client, message.messageId, '问号后面写点内容，例如：?上次那个酸奶多少钱')
    return
  }
  if (lookup(CHANNEL, message.messageId)) return

  record({
    channel: CHANNEL,
    externalId: message.messageId,
    kind: 'ask',
    relPath: null,
    commit: null,
    at: new Date().toISOString(),
    title: trimmed.slice(0, 40),
  })

  try {
    const result = await ask(trimmed)
    log('ASK', message.messageId, trimmed, `依据 ${result.hits.length} 条`)
    await replyText(client, message.messageId, formatAnswer(result))
  } catch (error) {
    log('WARN', '提问失败', message.messageId, error)
    await replyText(client, message.messageId, `出错了：${error.message}`)
  }
}

/**
 * @param {ReturnType<typeof normalizeMessage>} message
 * @param {Lark.Client} client
 */
async function handleMessage(message, client) {
  if (!message.messageId) return
  if (message.senderType === 'app') return // 不回自己的消息，避免循环
  if (message.msgType === 'system') return // 「谁加入了群」之类的系统消息，不是内容

  const parsed = parseContent(message.msgType, message.content, message.mentions, selfOpenId)

  // 命令：/help、/mail
  if (/^\s*\//.test(parsed.text)) {
    await handleCommand(message, parsed.text.trim(), client)
    return
  }

  // 「改 d1: …」「确认 d1」——草稿操作
  if (await handleDraftAction(message, parsed.text, client)) return

  // 以 ? / ？ 开头的是提问，不进收件箱
  if (/^\s*[?？]/.test(parsed.text)) {
    await handleQuestion(message, parsed.text.replace(/^\s*[?？]\s*/, ''), client)
    return
  }

  const files = []

  if (parsed.imageKey) {
    try {
      const resource = await client.im.messageResource.get({
        params: { type: 'image' },
        path: { message_id: message.messageId, file_key: parsed.imageKey },
      })
      const chunks = []
      for await (const chunk of resource.getReadableStream()) chunks.push(chunk)
      // 扩展名按响应头判断：飞书给的是 image/jpeg 也可能是 png，写死会骗人
      const contentType = String(resource.headers?.['content-type'] ?? resource.headers?.['Content-Type'] ?? '')
      const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' }[contentType] ?? ''
      files.push({ buffer: Buffer.concat(chunks), filename: `${parsed.imageKey}${ext}` })
    } catch (error) {
      log('WARN', '图片下载失败', message.messageId, error)
    }
  }

  const result = await capture({
    channel: CHANNEL,
    externalId: message.messageId,
    kind: parsed.kind,
    text: parsed.text,
    title: parsed.kind === 'image' ? '（图片）' : undefined,
    receivedAt: new Date(message.createTimeMs),
    files,
  })

  bumpChat(message.chatId, message.createTimeMs)
  log(result.status === 'created' ? 'OK' : 'SKIP', message.messageId, result.relPath)

  const recent = Date.now() - message.createTimeMs <= REPLY_WINDOW_MS

  // 图片补描述：放在独立队列里跑，不阻塞后面消息的入库
  if (parsed.kind === 'image' && result.status === 'created' && result.relPath) {
    scheduleEnrich({ relPath: result.relPath, messageId: message.messageId, client, announce: recent })
  }

  if (result.status === 'duplicate') return // 重复投递不再打扰用户
  if (!recent) return // 补拉的旧消息只入库

  try {
    await client.im.message.reply({
      path: { message_id: message.messageId },
      data: { msg_type: 'text', content: JSON.stringify({ text: formatReceipt(result) }) },
    })
  } catch (error) {
    log('WARN', '回执发送失败', message.messageId, error)
  }
}

// ---------------------------------------------------------------- 启动补拉

/**
 * 飞书的补拉接口偶尔返回 500（实测同一会话上一分钟成功、下一分钟失败）。
 * 一次抖动就放弃整个会话的补拉，代价太大。
 */
async function withRetry(task, { attempts = 3, delayMs = 1500 } = {}) {
  let lastError
  for (let index = 0; index < attempts; index += 1) {
    try {
      return await task()
    } catch (error) {
      lastError = error
      if (index < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs * (index + 1)))
    }
  }
  throw lastError
}

async function catchUp(client) {
  const chatIds = Object.keys(chats)
  if (chatIds.length === 0) return
  const now = Date.now()
  for (const chatId of chatIds) {
    // 游标是「最后处理过的时间」，不能直接当补拉起点：
    // 断线期间可能先丢了一条、后收到一条，游标就被推到了丢失的那条之后。
    // 所以以固定回溯窗口为下限，重叠部分交给幂等账本消化。
    const cursor = chats[chatId].lastSeenMs || now
    const since = Math.min(cursor, now - LOOKBACK_MS)
    try {
      const response = await withRetry(() => client.im.message.list({
        params: {
          container_id_type: 'chat',
          container_id: chatId,
          start_time: String(Math.floor(since / 1000)),
          end_time: String(Math.floor(Date.now() / 1000)),
          sort_type: 'ByCreateTimeAsc',
          page_size: 50,
        },
      }))
      const items = response.data?.items ?? []
      if (items.length > 0) log('CATCHUP', chatId, `${items.length} 条待检查`)
      for (const item of items) {
        enqueue(() => handleMessage(normalizeMessage(item), client))
      }
    } catch (error) {
      log('WARN', '补拉失败（可能缺少 im:message:readonly 权限）', chatId, error)
    }
  }
}

// ---------------------------------------------------------------- 主流程

async function selfCheck(client) {
  const response = await client.request({ method: 'GET', url: '/open-apis/bot/v3/info' })
  const bot = response?.bot ?? response?.data?.bot
  log('CHECK', '机器人信息：', JSON.stringify(bot ?? response).slice(0, 300))

  // 权限探针：读会话列表需要 im:chat:readonly。
  // 报 99991672 / 99991663 一类的错误，说明权限没生效（多半是版本没发布）。
  try {
    const chats = await client.im.chat.list({ params: { page_size: 20 } })
    const items = chats.data?.items ?? []
    log('CHECK', `权限探针：可读会话 ${items.length} 个`, JSON.stringify(items.map((c) => c.name ?? c.chat_id)))
  } catch (error) {
    log('CHECK', '权限探针失败：', error?.response?.data ? JSON.stringify(error.response.data) : String(error))
  }
}

/**
 * 静默同步：定时把新邮件收进 vault，但**不推送任何消息**。
 *
 * 理由：手机邮件 App 本来就会推送到通知栏，助手再推一遍是纯打扰。
 * 助手该保证的是「你问的时候，资料库里已经是最新的」。
 * 设 PA_MAIL_SYNC_MINUTES=0 可关闭。
 */
function startMailSync() {
  const minutes = Number(process.env.PA_MAIL_SYNC_MINUTES ?? 20)
  if (!(minutes > 0)) {
    log('SYNC', '邮件静默同步已关闭')
    return
  }
  try {
    mailConfig()
  } catch {
    log('SYNC', '未配置邮箱，跳过静默同步')
    return
  }

  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const results = await checkMail({ limit: 20 })
      const created = results.filter((item) => item.status === 'created').length
      const filtered = results.filter((item) => item.status === 'skipped').length
      if (results.length > 0) log('SYNC', `新增 ${created} 封，过滤 ${filtered} 封`)
    } catch (error) {
      log('WARN', '静默同步失败', error)
    } finally {
      running = false
    }
  }

  setTimeout(() => { void tick() }, 60_000)
  setInterval(() => { void tick() }, minutes * 60_000)
  log('SYNC', `邮件静默同步开启，每 ${minutes} 分钟一次；只入库，不推送`)
}

async function main() {
  const { feishu } = loadSecrets()
  if (!feishu?.appId || !feishu?.appSecret) throw new Error('密钥文件缺少 feishu.appId / appSecret')

  const client = new Lark.Client({ appId: feishu.appId, appSecret: feishu.appSecret })
  const wantsCheck = process.argv.includes('--check')

  if (wantsCheck) {
    await selfCheck(client)
    return
  }

  loadChats()

  // 先拿到自己的 open_id，才能在正文里把「@机器人」这层称呼剔掉
  try {
    const info = await client.request({ method: 'GET', url: '/open-apis/bot/v3/info' })
    selfOpenId = info?.bot?.open_id ?? info?.data?.bot?.open_id
    log('BOOT', '机器人 open_id：', selfOpenId ?? '(未知)')
  } catch (error) {
    log('WARN', '获取机器人身份失败，@ 占位符可能残留', error)
  }

  const dispatcher = new Lark.EventDispatcher({}).register({
    'im.message.receive_v1': async (data) => {
      enqueue(() => handleMessage(normalizeMessage(data), client))
      // 立即返回：ack 必须在 3 秒内
    },
  })

  // PA_LOG_LEVEL=debug 时 SDK 会打印收到的每一个事件帧（含 trace_id），
  // 用来区分「平台没推」和「推了但没派发」。
  const wsClient = new Lark.WSClient({
    appId: feishu.appId,
    appSecret: feishu.appSecret,
    loggerLevel: process.env.PA_LOG_LEVEL === 'debug' ? Lark.LoggerLevel.debug : Lark.LoggerLevel.info,
  })

  wsClient.start({ eventDispatcher: dispatcher })
  log('BOOT', `长连接启动，appId=${feishu.appId}`)

  await catchUp(client)
  log('READY', '等待消息')
  startMailSync()

  const shutdown = () => {
    log('EXIT', '收到退出信号')
    try {
      wsClient.close({ force: true })
    } catch {
      // 忽略关闭异常
    }
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((error) => {
  log('FATAL', error)
  process.exitCode = 1
})
