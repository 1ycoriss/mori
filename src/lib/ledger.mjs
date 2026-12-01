import fs from 'node:fs'
import path from 'node:path'
import { INBOX, LEDGER, STATE, toRepoPath } from './paths.mjs'

/**
 * 幂等账本：外部消息 → 已处理记录。
 *
 * 设计前提：**vault 才是事实源，账本只是缓存**。
 * 每次加载都会先扫一遍 vault 的 frontmatter，再叠加账本；
 * 这样账本被误删、被编辑器写上 BOM、出现半行，都不会导致重复入库。
 *
 * @typedef {{ channel: string, externalId: string, relPath: string, commit: string|null, at: string, title: string, sha256?: string, attachments?: number }} LedgerEntry
 */

/** @type {Map<string, LedgerEntry>|null} */
let index = null
/** @type {number} */
let corruptedLines = 0

function cacheKey(channel, externalId) {
  return `${channel}\u0000${externalId}`
}

const FRONTMATTER_FIELD = (name) => new RegExp(`^${name}: "(.*)"$`, 'm')

/** 从 vault 现场的 frontmatter 反推幂等索引。 */
function indexFromVault(map) {
  if (!fs.existsSync(INBOX)) return
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      // frontmatter 在文件头部，不必读整个文件
      const head = fs.readFileSync(full, 'utf8').slice(0, 1024).replace(/^\uFEFF/, '')
      const externalId = head.match(FRONTMATTER_FIELD('external_id'))?.[1]
      const channel = head.match(FRONTMATTER_FIELD('source'))?.[1]
      if (!externalId || !channel) continue
      const key = cacheKey(channel, externalId)
      const known = map.get(key)
      // 文件才是事实：relPath 与标题以现场为准，commit 等运行期信息沿用账本
      map.set(key, {
        channel,
        externalId,
        relPath: toRepoPath(full),
        commit: known?.commit ?? null,
        at: known?.at ?? '',
        title: head.match(FRONTMATTER_FIELD('title'))?.[1] ?? known?.title ?? '',
      })
    }
  }
  walk(INBOX)
}

function ensureLoaded() {
  if (index) return index
  index = new Map()
  fs.mkdirSync(STATE, { recursive: true })

  // 顺序很重要：先读账本，再让 vault 覆盖地理位置（文件才是事实）
  if (fs.existsSync(LEDGER)) {
    // 编辑器（包括 PowerShell 的 Set-Content）可能给文件加 BOM，
    // 不去掉会让第一行 JSON.parse 失败、静默丢掉一条记录。
    const raw = fs.readFileSync(LEDGER, 'utf8').replace(/^\uFEFF/, '')
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line)
        index.set(cacheKey(entry.channel, entry.externalId), entry)
      } catch {
        corruptedLines += 1
      }
    }
  }

  indexFromVault(index)
  return index
}

/**
 * @param {string} channel
 * @param {string} externalId
 * @returns {LedgerEntry|undefined}
 */
export function lookup(channel, externalId) {
  return ensureLoaded().get(cacheKey(channel, externalId))
}

/**
 * @param {LedgerEntry} entry
 * @returns {LedgerEntry}
 */
export function record(entry) {
  const map = ensureLoaded()
  map.set(cacheKey(entry.channel, entry.externalId), entry)
  fs.appendFileSync(LEDGER, `${JSON.stringify(entry)}\n`, 'utf8')
  return entry
}

/** 账本里解析失败的残缺行数，便于启动自检时报警。 */
export function ledgerHealth() {
  ensureLoaded()
  return { entries: index.size, corruptedLines }
}
