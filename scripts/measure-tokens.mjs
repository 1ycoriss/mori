#!/usr/bin/env node
/**
 * 量一张图在不同参数下花多少 token。
 * 用法：node scripts/measure-tokens.mjs <图片路径> [更多路径...]
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadSecrets } from '../src/lib/secrets.mjs'

const { deepseek } = loadSecrets()
const key = deepseek?.apiKey
if (!key) throw new Error('缺少 deepseek.apiKey（.local/secrets.json）')

const PROMPT = '这张图最显眼的商品是什么？只答商品名。'

async function measure(file, extra) {
  const base64 = fs.readFileSync(file).toString('base64')
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek-v4-flash',
      max_tokens: 4000,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: PROMPT },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64}` } },
        ],
      }],
      ...extra,
    }),
  })
  const payload = await response.json()
  const usage = payload.usage ?? {}
  return {
    prompt: usage.prompt_tokens,
    completion: usage.completion_tokens,
    reasoning: usage.completion_tokens_details?.reasoning_tokens ?? 0,
    text: (payload.choices?.[0]?.message?.content ?? '').slice(0, 30),
  }
}

for (const file of process.argv.slice(2)) {
  const size = fs.statSync(file).size
  const off = await measure(file, { thinking: { type: 'disabled' } })
  const on = await measure(file, {})
  console.log(
    `${path.basename(file).padEnd(22)} ${String(size).padStart(7)}B  `
    + `关思考 p=${off.prompt} c=${off.completion}  |  `
    + `开思考 p=${on.prompt} c=${on.completion} r=${on.reasoning}  |  ${off.text}`,
  )
}
