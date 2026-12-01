import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { ATTACHMENTS, INBOX, VAULT, toRepoPath } from './paths.mjs'
import { timeParts } from './time.mjs'

const PUNCTUATION = /[\\/:*?"<>|#%&{}$!'@+`=~;,[\]()（）【】「」『』《》，。、；：！？…—–·]/g

/**
 * 生成可读、可排序、且 Windows 合法的文件名片段。
 * @param {string} text
 * @param {string} fallback
 */
export function slugify(text, fallback = 'note') {
  const chars = Array.from(
    String(text ?? '')
      .replace(/\s+/g, '-')
      .replace(PUNCTUATION, '')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, ''),
  )
  const slug = chars.slice(0, 24).join('').replace(/-$/g, '')
  return slug || fallback
}

/** @param {string} text */
export function firstLine(text, limit = 40) {
  const line = String(text ?? '')
    .split('\n')
    .map((item) => item.trim())
    .find((item) => item !== '')
  if (!line) return ''
  const chars = Array.from(line)
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : line
}

function yamlScalar(value) {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(String(value))
}

function atomicWrite(file, content) {
  const temp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(temp, content, 'utf8')
  fs.renameSync(temp, file)
}

/**
 * 保存附件，按内容哈希命名（相同图片只存一份）。
 * @param {Buffer} buffer
 * @param {string} [filename]
 */
export function saveAttachment(buffer, filename = '') {
  const { date } = timeParts()
  const dir = path.join(ATTACHMENTS, date)
  fs.mkdirSync(dir, { recursive: true })
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex')
  const ext = (path.extname(filename) || '.bin').toLowerCase()
  const file = path.join(dir, `${sha256.slice(0, 12)}${ext}`)
  if (!fs.existsSync(file)) fs.writeFileSync(file, buffer)
  return { absolute: file, repoPath: toRepoPath(file), name: filename || path.basename(file), sha256 }
}

/**
 * 写一条收件箱笔记。
 * @param {{ channel: string, externalId: string, kind: string, title?: string, text?: string, receivedAt?: Date, attachments?: { absolute: string, name: string }[] }} input
 */
export function writeNote(input) {
  const { channel, externalId, kind, text = '', receivedAt = new Date() } = input
  const slots = timeParts(receivedAt)
  const title = (input.title ?? '').trim() || firstLine(text) || '未命名'
  // 邮件进 vault/mail，其余进 vault/inbox；检索层扫整个 vault，所以放哪都不影响可搜性
  const baseDir = input.subdir ? path.join(VAULT, input.subdir) : INBOX
  const dir = path.join(baseDir, slots.date)
  fs.mkdirSync(dir, { recursive: true })

  let file = path.join(dir, `${slots.hms}-${slugify(title)}.md`)
  let bump = 1
  while (fs.existsSync(file)) file = path.join(dir, `${slots.hms}-${slugify(title)}-${++bump}.md`)

  const attachments = input.attachments ?? []
  const links = attachments.map((item) => {
    const rel = path.relative(dir, item.absolute).split(path.sep).join('/')
    // 图片的 alt 写「图片」就好，飞书的 image_key 不是给人读的
    const alt = kind === 'image' ? '图片' : item.name
    return `![${alt}](${rel})`
  })

  const frontmatter = [
    '---',
    `id: ${yamlScalar(crypto.randomUUID())}`,
    `source: ${yamlScalar(channel)}`,
    `external_id: ${yamlScalar(externalId)}`,
    `received_at: ${yamlScalar(slots.iso)}`,
    `kind: ${yamlScalar(kind)}`,
    `title: ${yamlScalar(title)}`,
    // 来源特有的字段，比如邮件的 from / subject / thread_id
    ...Object.entries(input.extra ?? {}).flatMap(([key, value]) => (Array.isArray(value)
      ? [`${key}:`, ...value.map((item) => `  - ${yamlScalar(item)}`)]
      : [`${key}: ${yamlScalar(value)}`])),
    ...(attachments.length === 0
      ? ['attachments: []']
      : ['attachments:', ...attachments.map((item) => `  - ${yamlScalar(toRepoPath(item.absolute))}`)]),
    '---',
  ].join('\n')

  const body = [text.trim(), ...links].filter((part) => part !== '').join('\n\n')
  atomicWrite(file, `${frontmatter}\n\n${body}\n`)

  return {
    absolute: file,
    repoPath: toRepoPath(file),
    title,
    attachments,
  }
}
