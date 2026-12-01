#!/usr/bin/env node
/**
 * 飞书消息归一化回归。
 * 守住一条：@ 占位符永远不能原样进入资料库。
 */
import assert from 'node:assert/strict'
import { normalizeMessage, parseContent, resolveMentions } from '../feishu/normalize.mjs'

const BOT = 'ou_bot'
const results = []

function check(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

// 与真实收到的那条事件同形
const event = {
  message: {
    message_id: 'om_test',
    chat_id: 'oc_test',
    msg_type: 'text',
    content: '{"text":"@_user_1 hello"}',
    mentions: [{ key: '@_user_1', id: { open_id: BOT }, name: '个人助手' }],
  },
  sender: { sender_type: 'user' },
}

const message = normalizeMessage(event)

check('归一化保留幂等键与会话', () => {
  assert.equal(message.messageId, 'om_test')
  assert.equal(message.chatId, 'oc_test')
  assert.equal(message.mentions.length, 1)
})

check('@机器人 被剔除，正文只剩 hello', () => {
  const parsed = parseContent(message.msgType, message.content, message.mentions, BOT)
  assert.equal(parsed.kind, 'text')
  assert.equal(parsed.text, 'hello')
})

check('@别人 还原成真名', () => {
  const text = resolveMentions(
    '@_user_1 你看 @_user_2',
    [
      { key: '@_user_1', name: '个人助手', openId: BOT },
      { key: '@_user_2', name: '张三', openId: 'ou_other' },
    ],
    BOT,
  )
  assert.equal(text, '你看 @张三')
})

check('没有 mentions 时不残留占位符', () => {
  assert.equal(resolveMentions('@_user_9 hi', [], BOT), 'hi')
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
process.stdout.write(failed.length === 0 ? '\n飞书归一化通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1
