import fs from 'node:fs'
import path from 'node:path'
import { VAULT, toRepoPath } from './paths.mjs'

/**
 * 资料库检索。
 *
 * 设计前提和账本一致：**索引是可丢弃的派生物**。
 * 每次提问都从 vault 现扫一遍，不落任何索引文件，也就不会出现索引和原文不一致。
 * 个人规模（几百到几千篇）扫一遍是毫秒级的事，先不引入向量库。
 */

const CJK = /[\u4e00-\u9fff]/

/** 中文按二元组切，英文按词切。够用，且不依赖分词词表。 */
export function tokenize(text) {
  const normalized = String(text ?? '').toLowerCase()
  const tokens = []

  for (const word of normalized.match(/[a-z0-9]+/g) ?? []) {
    if (word.length >= 2) tokens.push(word)
  }
  for (const run of normalized.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      tokens.push(run)
      continue
    }
    for (let index = 0; index < run.length - 1; index += 1) tokens.push(run.slice(index, index + 2))
  }
  return tokens
}

function unquote(value) {
  const trimmed = value.trim()
  if (trimmed.startsWith('"')) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return trimmed.replace(/^"|"$/g, '')
    }
  }
  return trimmed
}

/** 极简 frontmatter 解析：只认本项目自己写出来的形状。 */
export function parseNote(raw) {
  const matched = String(raw).replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  const head = matched ? matched[1] : ''
  const body = matched ? matched[2] : String(raw)

  const fields = {}
  let current = null
  for (const line of head.split('\n')) {
    const listItem = line.match(/^\s+-\s+(.*)$/)
    if (listItem && current) {
      fields[current] = [].concat(fields[current] ?? [], unquote(listItem[1]))
      continue
    }
    const pair = line.match(/^([\w-]+):\s*(.*)$/)
    if (!pair) continue
    current = pair[1]
    const value = pair[2].trim()
    if (value === '') {
      fields[current] = []
    } else if (value.startsWith('[')) {
      fields[current] = value.slice(1, -1).split(',').map((item) => unquote(item)).filter(Boolean)
    } else {
      fields[current] = unquote(value)
    }
  }
  return { fields, body: body.trim() }
}

/** 读单篇笔记。用于「重读精确档」后刷新命中结果。 */
export function loadDocument(repoRelPath) {
  const absolute = path.join(VAULT, repoRelPath)
  if (!fs.existsSync(absolute)) return undefined
  const { fields, body } = parseNote(fs.readFileSync(absolute, 'utf8'))
  return {
    path: repoRelPath,
    title: fields.title ?? '',
    description: fields.description ?? '',
    kind: fields.kind ?? '',
    receivedAt: fields.received_at ?? '',
    tags: [].concat(fields.tags ?? []),
    attachments: [].concat(fields.attachments ?? []),
    body,
  }
}

/** 扫 vault 里所有笔记。 */
export function loadDocuments() {
  const docs = []
  if (!fs.existsSync(VAULT)) return docs

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      const { fields, body } = parseNote(fs.readFileSync(full, 'utf8'))
      docs.push({
        path: toRepoPath(full),
        title: fields.title ?? '',
        description: fields.description ?? '',
        kind: fields.kind ?? '',
        receivedAt: fields.received_at ?? '',
        tags: [].concat(fields.tags ?? []),
        attachments: [].concat(fields.attachments ?? []),
        body,
      })
    }
  }
  walk(VAULT)
  return docs
}

/**
 * 词频 × IDF，标题/描述/标签加权。
 * @param {string} query
 * @param {ReturnType<typeof loadDocuments>} docs
 */
export function searchIn(query, docs, { limit = 5 } = {}) {
  const terms = [...new Set(tokenize(query))]
  if (terms.length === 0 || docs.length === 0) return []

  const countsPerDoc = docs.map((doc) => {
    const counts = new Map()
    const add = (text, weight) => {
      for (const token of tokenize(text)) counts.set(token, (counts.get(token) ?? 0) + weight)
    }
    add(doc.title, 3)
    add(doc.description, 3)
    add(doc.tags.join(' '), 3)
    add(doc.body, 1)
    return counts
  })

  const documentFrequency = new Map()
  for (const counts of countsPerDoc) {
    for (const token of counts.keys()) documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1)
  }

  const total = docs.length
  return docs
    .map((doc, index) => {
      let score = 0
      for (const term of terms) {
        const frequency = countsPerDoc[index].get(term) ?? 0
        if (frequency === 0) continue
        const idf = Math.log(1 + total / (documentFrequency.get(term) ?? 1))
        score += (1 + Math.log(frequency)) * idf
      }
      return { doc, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

/** 挑出与问题重合度最高的那一行，作为「原文出处」。 */
export function bestLine(doc, query, { maxChars = 160 } = {}) {
  const terms = new Set(tokenize(query))
  const lines = doc.body.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  let best = { line: '', hits: -1 }

  for (const line of lines) {
    let hits = 0
    for (const token of tokenize(line)) if (terms.has(token)) hits += 1
    if (hits > best.hits) best = { line, hits }
  }

  if (best.hits <= 0) {
    best = { line: doc.description || lines[0] || '', hits: 0 }
  }
  const chars = Array.from(best.line)
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : best.line
}

/**
 * 组合：检索并把结果整理成「可引用的上下文」。
 * @param {string} query
 */
export function retrieve(query, { limit = 5 } = {}) {
  const docs = loadDocuments()
  return searchIn(query, docs, { limit }).map((hit) => ({
    path: hit.doc.path,
    title: hit.doc.title,
    kind: hit.doc.kind,
    receivedAt: hit.doc.receivedAt,
    description: hit.doc.description,
    tags: hit.doc.tags,
    score: Number(hit.score.toFixed(3)),
    // excerpt 用来在回执里指出「出处那一句」；content 给模型读全文
    excerpt: bestLine(hit.doc, query),
    content: hit.doc.body.slice(0, 900),
  }))
}
