import fs from 'node:fs'
import path from 'node:path'
import { INBOX, VAULT, toRepoPath } from './paths.mjs'
import { timeParts } from './time.mjs'
import { commitPaths } from './git.mjs'
import { describeImageBuffer, describeImageFile, modelName } from './llm.mjs'
import { prepareForModel } from './image.mjs'

/**
 * 给图片笔记补一段机器描述，让它从「一张叫图片的文件」变成可检索的资料。
 *
 * 两级，不是两套：
 * - fast（入库默认）：压到 1024 + 关思考，约 350 tokens，只要「这是什么」和粗字段。
 * - precise（追问时）：原图 + 开思考，约 1250 tokens，抽精确数字并标不确定。
 *
 * 三条原则：
 * 1. 只追加，不覆盖用户写的内容；
 * 2. 幂等：同一档写过就不重写；
 * 3. 标来源：写清哪个模型、哪一档、什么时候生成的。
 */

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/
const SECTION = /\n*## 机器描述[\s\S]*$/

const PROMPTS = {
  fast: `请阅读这张图片，只输出一个 JSON 对象，不要解释，不要 markdown 代码块。

结构：
{"summary":"一句话说明这张图是什么","fields":[{"k":"字段名","v":"值"}],"tags":["标签"]}

要求：
- summary 不超过 40 字，讲清「这是什么」。
- fields 给 3 到 6 个最关键的可见信息即可，不求穷尽。
- 看不清的就不写，不要猜。
- tags 给 2 到 5 个，用于日后检索。`,

  precise: `请逐字阅读这张图片，只输出一个 JSON 对象，不要解释，不要 markdown 代码块。

结构：
{"summary":"一句话说明这张图是什么","fields":[{"k":"字段名","v":"值"}],"tags":["标签"]}

要求：
- summary 不超过 40 字。
- fields 尽可能完整地抽出图中所有可见字段：品名、价格、规格、数量、日期、编号、地点、金额、联系方式、条款等。
- 只看图中真实存在的内容，绝对不要推测、补全或换算。
- 看不清或不确定的字（模糊、遮挡、字号过小），写出辨认结果并紧跟「（不确定）」，不要给一个看起来确定的答案。
- tags 给 2 到 5 个。`,
}

/** 默认的看图实现。测试时可以注入替身，不必真的调模型。 */
export async function defaultDescribe({ absolutePath, precise }) {
  if (precise) {
    return describeImageFile(absolutePath, PROMPTS.precise, { thinking: true })
  }
  const prepared = await prepareForModel(absolutePath)
  return describeImageBuffer(prepared.buffer, prepared.mime, PROMPTS.fast, { thinking: false })
}

function parseModelJson(text) {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error(`模型没有返回 JSON：${text.slice(0, 200)}`)
  const parsed = JSON.parse(cleaned.slice(start, end + 1))
  if (typeof parsed.summary !== 'string' || parsed.summary.trim() === '') {
    throw new Error('模型返回的 JSON 缺少 summary')
  }
  return {
    summary: parsed.summary.trim(),
    fields: Array.isArray(parsed.fields)
      ? parsed.fields.filter((item) => item && item.k && item.v).map((item) => ({ k: String(item.k), v: String(item.v) }))
      : [],
    tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).slice(0, 5) : [],
  }
}

function frontmatterValue(head, name) {
  return head.match(new RegExp(`^${name}:\\s*(.*)$`, 'm'))?.[1]?.replace(/^"|"$/g, '')
}

/**
 * @param {string} repoRelPath 相对仓库根的笔记路径
 * @param {{ precise?: boolean, force?: boolean, describe?: typeof defaultDescribe }} [options]
 */
export async function enrichNote(repoRelPath, { precise = false, force = false, describe = defaultDescribe } = {}) {
  const absolute = path.join(VAULT, repoRelPath)
  const raw = fs.readFileSync(absolute, 'utf8').replace(/^\uFEFF/, '')
  const matched = raw.match(FRONTMATTER)
  if (!matched) throw new Error(`没有 frontmatter：${repoRelPath}`)

  const [, head, body] = matched
  if (frontmatterValue(head, 'kind') !== 'image') return { status: 'not-image', repoRelPath }

  const already = precise ? /^enriched_precise_at:/m.test(head) : /^enriched_at:/m.test(head)
  if (already && !force) return { status: 'skipped', repoRelPath, mode: precise ? 'precise' : 'fast' }

  const repoAttachment = head.match(/^ {2}- "(.+\.(?:png|jpg|jpeg|webp|gif))"$/m)?.[1]
  if (!repoAttachment) return { status: 'no-attachment', repoRelPath }

  const imagePath = path.join(VAULT, repoAttachment)
  if (!fs.existsSync(imagePath)) return { status: 'missing-file', repoRelPath }

  const result = parseModelJson(await describe({ absolutePath: imagePath, precise }))
  const mode = precise ? 'precise' : 'fast'
  const stamp = timeParts().iso

  // 重建 frontmatter：去掉本模块管理的字段，再接上新的
  const keep = head
    .split('\n')
    .filter((line) => !/^(description|tags|enriched_at|enriched_by|enriched_mode|enriched_precise_at):/.test(line))

  const previousStamp = frontmatterValue(head, 'enriched_at')
  const added = [
    `description: ${JSON.stringify(result.summary)}`,
    `tags: [${result.tags.map((tag) => JSON.stringify(tag)).join(', ')}]`,
    `enriched_at: ${JSON.stringify(previousStamp ?? stamp)}`,
    `enriched_by: ${JSON.stringify(modelName)}`,
    `enriched_mode: ${JSON.stringify(mode)}`,
    ...(precise ? [`enriched_precise_at: ${JSON.stringify(stamp)}`] : []),
  ]

  const newHead = [...keep, ...added].join('\n')

  const section = [
    '## 机器描述',
    '',
    `> ${result.summary}`,
    '',
    ...(result.fields.length > 0
      ? ['| 项 | 值 |', '|---|---|', ...result.fields.map((item) => `| ${item.k} | ${item.v} |`), '']
      : []),
    `> 由 ${modelName} 以 ${mode === 'precise' ? '精确档（开思考）' : '快速档（关思考）'} 于 ${stamp} 生成，仅供检索；以原图为准。`,
  ].join('\n')

  const cleanedBody = body.replace(SECTION, '').trimEnd()
  fs.writeFileSync(absolute, `---\n${newHead}\n---\n\n${cleanedBody}\n\n${section}\n`, 'utf8')

  const commit = commitPaths([repoRelPath], `enrich(${mode}): ${result.summary.slice(0, 40)}`)
  return { status: 'enriched', repoRelPath, mode, ...result, commit }
}

/**
 * 找出还没描述过的图片，用于批量回填。
 * @param {{ precise?: boolean }} [options]
 */
export function findPendingImages({ precise = false } = {}) {
  const pending = []
  if (!fs.existsSync(INBOX)) return pending
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith('.md')) continue
      const head = fs.readFileSync(full, 'utf8').slice(0, 2048).replace(/^\uFEFF/, '')
      if (!/^kind: "image"$/m.test(head)) continue
      if (precise ? /^enriched_precise_at:/m.test(head) : /^enriched_at:/m.test(head)) continue
      pending.push(toRepoPath(full))
    }
  }
  walk(INBOX)
  return pending
}
