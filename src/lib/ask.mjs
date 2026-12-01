import { bestLine, loadDocument, retrieve } from './index.mjs'
import { chat } from './llm.mjs'
import { enrichNote } from './enrich.mjs'

/**
 * 带出处的问答。
 *
 * 两条硬要求：
 * 1. 只依据检索到的资料回答，资料不足就直说；
 * 2. 每个结论都能回到原文路径——不能让人把模型的复述当一手证据。
 *
 * 第三条是后补的：问到精确数字时，先对原图跑一次精确档再回答。
 * 入库用的是便宜的快速档，追问时才值得花那一千多 token。
 */

const INSTRUCTIONS = `你在回答用户关于他自己个人资料库的问题。

规则：
1. 只依据下面「资料」里的内容回答，不要用常识补充，不要推测。
2. 每个结论后面用方括号标出处，格式：[路径]。
3. 涉及数字、日期、金额时，直接引用原文里的写法，不要换算或改写。
4. 资料里没有的，明确说「资料里没有」；不要把相近的内容说成就是答案。
5. 回答适合在手机上看：先给结论，再给一两句依据，总共不超过 200 字。`

/** 问句里出现这些词，就意味着答案必须精确，值得回原图重读。 */
const PRECISE_CUES = /多少|价格|金额|费用|几号|哪天|日期|期限|截止|保质期|电话|编号|账号|号码|尺寸|重量|容量|规格|几杯|几天|几点|有效期/

export function needsPrecise(question) {
  return PRECISE_CUES.test(String(question ?? ''))
}

/**
 * 对图片命中做精确档重读，并把结果换进命中列表。
 * @returns {Promise<string[]>} 真正重读过的路径
 */
async function refreshPrecise(hits, question, enrichFn) {
  const refined = []
  for (const hit of hits) {
    if (hit.kind !== 'image') continue
    let result
    try {
      result = await enrichFn(hit.path, { precise: true })
    } catch {
      continue // 重读失败就用现有描述回答，不能让整次提问挂掉
    }
    if (result?.status !== 'enriched') continue

    const doc = loadDocument(hit.path)
    if (!doc) continue
    hit.content = doc.body.slice(0, 900)
    hit.excerpt = bestLine(doc, question)
    hit.precise = true
    refined.push(hit.path)
  }
  return refined
}

/**
 * @param {string} question
 * @param {{
 *   limit?: number,
 *   thinking?: boolean,
 *   precise?: 'auto' | 'off' | 'always',
 *   chatFn?: typeof chat,
 *   retrieveFn?: typeof retrieve,
 *   enrichFn?: typeof enrichNote,
 * }} [options]
 */
export async function ask(question, {
  limit = 5,
  thinking = true,
  precise = 'auto',
  chatFn = chat,
  retrieveFn = retrieve,
  enrichFn = enrichNote,
} = {}) {
  const hits = retrieveFn(question, { limit })
  if (hits.length === 0) {
    return { answer: '资料库里没有找到相关内容。', hits: [], refined: [] }
  }

  const shouldRefine = precise === 'always' || (precise === 'auto' && needsPrecise(question))
  const refined = shouldRefine ? await refreshPrecise(hits, question, enrichFn) : []

  const context = hits
    .map((hit) => [
      `### ${hit.path}`,
      `时间：${hit.receivedAt}`,
      hit.title ? `标题：${hit.title}` : '',
      hit.description ? `描述：${hit.description}` : '',
      hit.tags?.length ? `标签：${hit.tags.join('、')}` : '',
      `命中片段：${hit.excerpt}`,
      `原文内容：\n${hit.content}`,
    ].filter(Boolean).join('\n'))
    .join('\n\n')

  const prompt = `${INSTRUCTIONS}\n\n资料：\n${context}\n\n问题：${question}`
  const answer = await chatFn([{ role: 'user', content: prompt }], { thinking })
  return { answer, hits, refined }
}

/** 把结果排成飞书里读得顺的纯文本。 */
export function formatAnswer({ answer, hits, refined = [] }) {
  if (hits.length === 0) return answer
  const sources = hits
    .slice(0, 3)
    .map((hit, index) => `${index + 1}. ${hit.path}\n   ${hit.excerpt}`)
    .join('\n')
  const note = refined.length > 0 ? `\n（其中 ${refined.length} 份资料已回原图重读精确档）` : ''
  return `${answer}\n\n———\n出处\n${sources}${note}`
}
