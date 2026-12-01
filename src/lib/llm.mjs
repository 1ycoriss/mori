import fs from 'node:fs'
import path from 'node:path'
import { loadSecrets } from './secrets.mjs'

/**
 * 极小的模型客户端。只做一件事：发消息、拿文本回来。
 *
 * 两个必须记住的坑：
 * 1. deepseek-v4-flash 会先生成 reasoning_content，那部分**也算进 max_tokens**。
 *    预算给小了，content 会是空字符串，而 HTTP 依然返回 200——静默产出空结果。
 * 2. 关思考的参数是 `thinking: { type: 'disabled' }`。
 *    `reasoning_effort: 'minimal'` 反而更贵，`enable_thinking: false` 会被静默忽略；
 *    参数名写错不会报错，只会白花钱。
 */

const ENDPOINT = process.env.PA_LLM_ENDPOINT ?? 'https://api.deepseek.com/chat/completions'
const MODEL = process.env.PA_MODEL ?? 'deepseek-v4-flash'

/** 关思考时 completion 只要个位数，但开思考的精确档仍可能想到上千，给足余量 */
const MAX_TOKENS = Number(process.env.PA_MAX_TOKENS ?? 6000)

/**
 * 只认本项目自己的密钥文件。
 *
 * 早先是从 `~/.dsh/.credentials.yaml` 读的——图省事复用 DSH 已有的 key，
 * 但那意味着**卸载 DSH 会让助手直接失去大脑**。助手不该依赖另一个应用的安装。
 */
function apiKey() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY
  const { deepseek } = loadSecrets()
  if (!deepseek?.apiKey) throw new Error('缺少 deepseek.apiKey（.local/secrets.json）')
  return deepseek.apiKey
}

const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/**
 * @param {any[]} messages
 * @param {{ maxTokens?: number, thinking?: boolean }} [options]
 * @returns {Promise<string>}
 */
export async function chat(messages, { maxTokens = MAX_TOKENS, thinking = true } = {}) {
  const body = { model: MODEL, messages, max_tokens: maxTokens }
  if (!thinking) body.thinking = { type: 'disabled' }

  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(`模型调用失败 ${response.status}：${JSON.stringify(payload).slice(0, 300)}`)
  }
  const content = payload.choices?.[0]?.message?.content
  if (typeof content !== 'string' || content.trim() === '') {
    // 宁可报错，也不要往资料库里写一条空描述
    throw new Error(
      `模型返回空内容（reasoning_tokens=${payload.usage?.completion_tokens_details?.reasoning_tokens ?? '?'}，`
      + `max_tokens=${maxTokens}，thinking=${thinking}）。通常是预算被推理吃光了。`,
    )
  }
  return content.trim()
}

function imageMessage(buffer, mime, prompt) {
  return [{
    role: 'user',
    content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: `data:${mime};base64,${buffer.toString('base64')}` } },
    ],
  }]
}

/**
 * 看图。默认关思考——「这是什么」不需要推理，省掉 95% 的 completion。
 * @param {string} filePath
 * @param {string} prompt
 */
export async function describeImageFile(filePath, prompt, { thinking = false } = {}) {
  const mime = MIME[path.extname(filePath).toLowerCase()] ?? 'image/jpeg'
  return chat(imageMessage(fs.readFileSync(filePath), mime, prompt), { thinking })
}

/**
 * 看已经压过的图。
 * @param {Buffer} buffer
 * @param {string} mime
 * @param {string} prompt
 */
export async function describeImageBuffer(buffer, mime, prompt, { thinking = false } = {}) {
  return chat(imageMessage(buffer, mime, prompt), { thinking })
}

export const modelName = MODEL
