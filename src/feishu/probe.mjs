#!/usr/bin/env node
/**
 * 诊断：列出机器人可见的会话，并拉取最近消息。
 * 用来区分「平台没推事件」和「消息根本不存在」。
 */
import * as Lark from '@larksuiteoapi/node-sdk'
import { loadSecrets } from '../lib/secrets.mjs'

const { feishu } = loadSecrets()
const client = new Lark.Client({ appId: feishu.appId, appSecret: feishu.appSecret })

const only = process.argv[2]
let items
if (only) {
  // 单聊不会出现在 chat.list 里，只能按 id 直接查
  items = [{ chat_id: only, name: '(指定会话)' }]
} else {
  const chats = await client.im.chat.list({ params: { page_size: 50 } })
  items = chats.data?.items ?? []
}
console.log(`检查 ${items.length} 个会话`)

for (const chat of items) {
  console.log(`\n=== ${chat.name ?? '(unnamed)'}  chat_id=${chat.chat_id}  type=${chat.chat_mode ?? '?'}`)
  try {
    const response = await client.im.message.list({
      params: {
        container_id_type: 'chat',
        container_id: chat.chat_id,
        start_time: String(Math.floor((Date.now() - 7 * 24 * 3600 * 1000) / 1000)),
        end_time: String(Math.floor(Date.now() / 1000)),
        sort_type: 'ByCreateTimeAsc',
        page_size: 20,
      },
    })
    const messages = response.data?.items ?? []
    console.log(`  最近 7 天消息 ${messages.length} 条`)
    for (const message of messages) {
      const at = new Date(Number(message.create_time)).toISOString()
      console.log(`  - ${at} [${message.msg_type}] ${message.message_id} :: ${(message.body?.content ?? '').slice(0, 120)}`)
    }
  } catch (error) {
    console.log('  拉取失败：', JSON.stringify(error?.response?.data ?? String(error)))
  }
}
