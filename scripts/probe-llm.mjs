#!/usr/bin/env node
/**
 * 探针：确认 DeepSeek 端点、模型名、以及是否接受图片输入。
 * 密钥从项目自己的 .local/secrets.json 读，不打印。
 */
import fs from 'node:fs'
import { loadSecrets } from '../src/lib/secrets.mjs'

const { deepseek } = loadSecrets()
const apiKey = deepseek?.apiKey
if (!apiKey) throw new Error('没找到 deepseek.apiKey')

const ENDPOINT = 'https://api.deepseek.com/chat/completions'
const MODEL = process.env.PA_MODEL ?? 'deepseek-v4-flash'

async function call(messages, maxTokens = 64) {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages, max_tokens: maxTokens }),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(`${response.status} ${JSON.stringify(payload).slice(0, 400)}`)
  }
  return payload
}

console.log('--- 文字 ---')
try {
  const text = await call([{ role: 'user', content: '只回答两个字：在线' }], 16)
  console.log('OK:', JSON.stringify(text.choices?.[0]?.message?.content), '| model =', text.model)
} catch (error) {
  console.log('FAIL:', error.message)
}

console.log('--- 图片 ---')
const imagePath = process.argv[2]
if (!imagePath) {
  console.log('跳过：没有给图片路径')
} else {
  const base64 = fs.readFileSync(imagePath).toString('base64')
  try {
    const vision = await call([
      {
        role: 'user',
        content: [
          { type: 'text', text: '这张图里最显眼的商品是什么？只答商品名。' },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64}` } },
        ],
      },
    ], 64)
    console.log('OK:', JSON.stringify(vision.choices?.[0]?.message?.content))
  } catch (error) {
    console.log('FAIL:', error.message)
  }
}
