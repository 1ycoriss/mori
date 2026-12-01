import crypto from 'node:crypto'
import { lookup, record } from './ledger.mjs'
import { saveAttachment, writeNote } from './vault.mjs'
import { commitPaths, ensureRepo } from './git.mjs'

/**
 * @typedef {object} CaptureInput
 * @property {string} channel        来源通道，如 feishu / cli
 * @property {string} externalId     幂等键：飞书用 message_id
 * @property {string} [kind]         text | image | file | other
 * @property {string} [text]         正文
 * @property {string} [title]        标题（缺省取正文首行）
 * @property {Date}   [receivedAt]   收到时间（缺省取当前时间）
 * @property {{ buffer: Buffer, filename?: string }[]} [files] 附件
 */

/**
 * 收一条东西进 vault。同一个 (channel, externalId) 只会产生一条记录。
 * @param {CaptureInput} input
 */
export async function capture(input) {
  const { channel, externalId, kind = 'text', text = '', files = [] } = input
  if (!channel) throw new Error('capture 需要 channel')
  if (!externalId) throw new Error('capture 需要 externalId（幂等键）')

  const prior = lookup(channel, externalId)
  if (prior) return { status: 'duplicate', ...prior }

  // 空消息（例如只 @ 了机器人一句）不该在资料库里留下一个空文件。
  // 仍然记账，否则每次补拉都会重新处理同一件事。
  if (text.trim() === '' && files.length === 0) {
    const skipped = {
      channel,
      externalId,
      skipped: true,
      reason: 'empty',
      relPath: null,
      commit: null,
      at: new Date().toISOString(),
      title: '',
      sha256: null,
      attachments: 0,
    }
    record(skipped)
    return { status: 'empty', ...skipped }
  }

  ensureRepo()

  const saved = files.map((file) => saveAttachment(file.buffer, file.filename))
  const note = writeNote({ ...input, kind, text, attachments: saved })
  const digest = crypto.createHash('sha256').update(text).digest('hex').slice(0, 12)

  // 批量导入场景（如邮件）由调用方统一提交，避免一封一个 commit
  const commit = input.commit === false
    ? null
    : commitPaths(
      [note.repoPath, ...saved.map((item) => item.repoPath)],
      `capture(${channel}): ${note.title.slice(0, 60)}`,
    )

  const entry = {
    channel,
    externalId,
    relPath: note.repoPath,
    commit,
    at: new Date().toISOString(),
    title: note.title,
    sha256: digest,
    attachments: saved.length,
  }
  record(entry)
  return { status: 'created', ...entry }
}

/**
 * 把结果格式化成手机上读得懂的短回执。
 * @param {Awaited<ReturnType<typeof capture>>} result
 */
export function formatReceipt(result) {
  if (result.status === 'empty') {
    return '⚠️ 这条没有可存的内容（只有 @，没有正文），已跳过。\n发点文字或图片就行。'
  }
  if (result.status === 'duplicate') {
    return [
      '↩️ 已处理过（同一条消息，未重复入库）',
      `文件：${result.relPath}`,
      result.commit ? `提交：${result.commit}` : '',
    ].filter(Boolean).join('\n')
  }
  return [
    '✅ 已入库',
    `文件：${result.relPath}`,
    result.commit ? `提交：${result.commit}` : '提交：（无改动）',
    `标题：${result.title}`,
  ].join('\n')
}
