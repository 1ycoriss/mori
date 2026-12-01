#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { capture, formatReceipt } from './lib/capture.mjs'
import { enrichNote, findPendingImages } from './lib/enrich.mjs'
import { ask, formatAnswer } from './lib/ask.mjs'
import { checkConnection, checkMail, recentMail, resetCursor } from './lib/mail.mjs'
import { createDraft, editDraft, confirmDraft, getDraft, listDrafts, formatDraft } from './lib/draft.mjs'
import { sendDraft, verifySmtp } from './lib/send.mjs'

const USAGE = `用法:
  node src/cli.mjs capture --text "记住：周五前交体检报告"
  node src/cli.mjs capture --file 截图.png --text "报名页面"
  node src/cli.mjs ask "上次那个酸奶多少钱"          检索并带出处回答
  node src/cli.mjs mail                            检查邮箱并入库
  node src/cli.mjs mail --check                    只验证邮箱连通性
  node src/cli.mjs draft new <邮件路径>            按那封邮件起草回复
  node src/cli.mjs draft list|show|edit|confirm    管理草稿
  node src/cli.mjs enrich <笔记路径> [--precise]    给单张图补描述
  node src/cli.mjs enrich --pending [--precise]     批量回填

选项:
  --text      正文
  --file      附件路径，可重复
  --title     标题（缺省取正文首行）
  --ext-id    幂等键；缺省自动生成，因此重复执行会视为新内容
  --channel   来源，缺省 cli
  --precise   精确档：原图 + 开思考，抽精确字段（慢、贵、准）
  --force     已有描述也重写
  --json      输出 JSON
`

function parse(argv) {
  const [command, ...rest] = argv
  const flags = {}
  const args = []
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]
    if (!token.startsWith('--')) {
      args.push(token)
      continue
    }
    const name = token.slice(2)
    const next = rest[index + 1]
    if (next === undefined || next.startsWith('--')) {
      flags[name] = true
    } else {
      if (name === 'file' || name === 'ext-id') {
        flags[name] = [].concat(flags[name] ?? [], next)
      } else {
        flags[name] = next
      }
      index += 1
    }
  }
  return { command, flags, args }
}

async function runEnrich(flags, args) {
  const precise = Boolean(flags.precise)
  const force = Boolean(flags.force)

  if (flags.pending) {
    const pending = findPendingImages({ precise })
    process.stdout.write(`待补描述：${pending.length} 张\n`)
    for (const relPath of pending) {
      const result = await enrichNote(relPath, { precise, force })
      process.stdout.write(`  ${String(result.status).padEnd(10)} ${relPath}  ${result.summary ?? ''}\n`)
    }
    return
  }

  const target = args[0]
  if (!target) throw new Error('enrich 需要笔记路径，或使用 --pending')
  const result = await enrichNote(target, { precise, force })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }
  process.stdout.write(`${result.status}  ${target}${result.summary ? `\n${result.summary}` : ''}\n`)
}

async function runCapture(flags) {
  const filePaths = [].concat(flags.file ?? [])
  const files = filePaths.map((item) => ({
    buffer: fs.readFileSync(path.resolve(item)),
    filename: path.basename(item),
  }))

  const externalId = flags['ext-id']
    ? String([].concat(flags['ext-id'])[0])
    : `cli-${randomUUID()}`

  const result = await capture({
    channel: String(flags.channel ?? 'cli'),
    externalId,
    kind: files.length > 0 ? 'file' : 'text',
    text: typeof flags.text === 'string' ? flags.text : '',
    title: typeof flags.title === 'string' ? flags.title : undefined,
    files,
  })

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } else {
    process.stdout.write(`${formatReceipt(result)}\n`)
  }
}

async function main() {
  const { command, flags, args } = parse(process.argv.slice(2))

  if (command === undefined || command === '--help' || flags.help) {
    process.stdout.write(USAGE)
    return
  }
  if (command === 'capture') {
    await runCapture(flags)
    return
  }
  if (command === 'enrich') {
    await runEnrich(flags, args)
    return
  }
  if (command === 'mail') {
    if (flags.reset) {
      const info = await resetCursor()
      process.stdout.write(`游标已推到最新：lastUid=${info.lastUid}，INBOX 共 ${info.exists} 封（历史不再回灌）\n`)
      return
    }
    if (flags.check) {
      const info = await checkConnection()
      process.stdout.write(`IMAP 连接正常：${info.user}\nINBOX 共 ${info.exists} 封，下一个 UID ${info.uidNext}\n`)
      try {
        const smtp = await verifySmtp()
        process.stdout.write(`SMTP 连接正常：${smtp.user} @ ${smtp.host}:${smtp.port}\n`)
      } catch (error) {
        process.stdout.write(`SMTP 验证失败：${error.message}\n`)
        process.exitCode = 1
      }
      return
    }
    const results = await checkMail({ limit: Number(flags.limit ?? 20) })
    for (const item of results) {
      process.stdout.write(`${String(item.status).padEnd(10)} ${item.subject}  ← ${item.from}\n`)
    }
    if (results.length === 0) process.stdout.write('没有新邮件。\n')

    const recent = recentMail(5)
    if (recent.length > 0) {
      process.stdout.write('\n最近入库的邮件：\n')
      for (const item of recent) {
        process.stdout.write(`  ${String(item.receivedAt).slice(0, 10)}  ${item.subject}  ← ${item.from}\n`)
      }
    }
    return
  }
  if (command === 'draft') {
    const [action, target] = args
    if (action === 'new') {
      if (!target) throw new Error('draft new 需要邮件笔记路径')
      const draft = await createDraft(target)
      process.stdout.write(`${formatDraft(draft)}\n`)
      return
    }
    if (action === 'list') {
      const all = listDrafts()
      process.stdout.write(all.length === 0 ? '没有草稿。\n' : `${all.map((d) => `${d.id}  [${d.status}]  ${d.subject}`).join('\n')}\n`)
      return
    }
    if (action === 'show') {
      const draft = getDraft(target)
      if (!draft) throw new Error(`没有这个草稿：${target}`)
      process.stdout.write(`${formatDraft(draft)}\n`)
      return
    }
    if (action === 'edit') {
      const text = String(flags.text ?? '')
      if (!text) throw new Error('draft edit 需要 --text')
      const draft = editDraft(target, text)
      process.stdout.write(`已更新 ${draft.id}\n${formatDraft(draft)}\n`)
      return
    }
    if (action === 'confirm') {
      const draft = confirmDraft(target)
      if (flags.dry) {
        process.stdout.write(`${draft.id} 已确认（--dry，未投递）\n${formatDraft(draft)}\n`)
        return
      }
      const sent = await sendDraft(draft.id)
      process.stdout.write(`已发送 → ${sent.to}\n主题：${sent.subject}\n归档：${sent.archivePath}\n`)
      return
    }
    throw new Error('draft 子命令：new / list / show / edit / confirm')
  }
  if (command === 'ask') {
    const question = args.join(' ').trim()
    if (!question) throw new Error('ask 需要一个问句')
    const result = await ask(question)
    process.stdout.write(flags.json ? `${JSON.stringify(result, null, 2)}\n` : `${formatAnswer(result)}\n`)
    return
  }

  process.stderr.write(`未知命令：${command}\n\n${USAGE}`)
  process.exitCode = 2
}

main().catch((error) => {
  process.stderr.write(`失败：${error.message}\n`)
  process.exitCode = 1
})
