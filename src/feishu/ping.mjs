#!/usr/bin/env node
/**
 * 发一条自检消息到机器人可见的第一个会话，用来单独验证「发送」方向。
 * 事件收不到时，这条能把「权限/发布」和「事件订阅」两个问题分开。
 */
import * as Lark from '@larksuiteoapi/node-sdk'
import { loadSecrets } from '../lib/secrets.mjs'

const { feishu } = loadSecrets()
const client = new Lark.Client({ appId: feishu.appId, appSecret: feishu.appSecret })

const chats = await client.im.chat.list({ params: { page_size: 20 } })
const chat = (chats.data?.items ?? [])[0]
if (!chat) throw new Error('机器人不在任何会话里，先把它拉进一个群或发起单聊')

const response = await client.im.message.create({
  params: { receive_id_type: 'chat_id' },
  data: {
    receive_id: chat.chat_id,
    msg_type: 'text',
    content: JSON.stringify({ text: '助手自检：发送通道正常，可以忽略这条。' }),
  },
})

console.log('已发送到', chat.name ?? chat.chat_id, '→ message_id =', response?.data?.message_id)
