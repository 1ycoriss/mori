/**
 * 飞书消息归一化。纯函数，不碰网络和磁盘，方便直接测。
 *
 * 一个必须记住的坑：文本消息里的 @ 不是真名字，而是 `@_user_1` 这样的占位符，
 * 真名在 message.mentions 里。把占位符当正文存下来就是脏数据。
 */

const MENTION = /@_user_\d+/g

/**
 * @param {any} raw 事件或补拉接口返回的单条消息
 */
export function normalizeMessage(raw) {
  const message = raw.message ?? raw
  const body = typeof message.body === 'object' && message.body !== null
    ? message.body
    : { content: message.content }
  return {
    messageId: message.message_id,
    chatId: message.chat_id,
    msgType: message.msg_type ?? message.message_type,
    content: body?.content ?? message.content ?? '{}',
    createTimeMs: Number(message.create_time ?? Date.now()),
    senderType: raw.sender?.sender_type,
    mentions: (message.mentions ?? raw.mentions ?? []).map((item) => ({
      key: item.key,
      name: item.name,
      openId: item.id?.open_id ?? item.id,
    })),
  }
}

/**
 * 把占位符还原成真名；机器人被 @ 到自己的那部分直接去掉，
 * 因为「对机器人说的」不是内容本身。
 * @param {string} text
 * @param {{ key: string, name?: string, openId?: string }[]} mentions
 * @param {string} [selfOpenId]
 */
export function resolveMentions(text, mentions = [], selfOpenId) {
  let result = String(text ?? '')
  for (const mention of mentions) {
    if (!mention.key) continue
    const isSelf = Boolean(selfOpenId) && mention.openId === selfOpenId
    result = result.split(mention.key).join(isSelf ? '' : `@${mention.name ?? ''}`)
  }
  // 去掉占位符后可能剩下没被 mentions 覆盖的孤立标记
  result = result.replace(MENTION, '')
  return result.replace(/[ \t\u3000]{2,}/g, ' ').trim()
}

/**
 * @param {string} msgType
 * @param {string} content
 * @param {{ key: string, name?: string, openId?: string }[]} mentions
 * @param {string} [selfOpenId]
 */
export function parseContent(msgType, content, mentions = [], selfOpenId) {
  let parsed = {}
  try {
    parsed = JSON.parse(content || '{}')
  } catch {
    return { kind: 'other', text: '' }
  }

  if (msgType === 'text') {
    return { kind: 'text', text: resolveMentions(parsed.text ?? '', mentions, selfOpenId) }
  }
  if (msgType === 'image') {
    // 正文留空：图片由附件引用表达，再写一句「（图片）」就是重复内容
    return { kind: 'image', text: '', imageKey: parsed.image_key }
  }
  if (msgType === 'post') {
    const blocks = parsed.content ?? parsed.zh_cn?.content ?? []
    const text = (Array.isArray(blocks) ? blocks : [])
      .flatMap((line) => (Array.isArray(line) ? line : []))
      .map((node) => node?.text ?? '')
      .filter(Boolean)
      .join('\n')
    return { kind: 'post', text: resolveMentions(text, mentions, selfOpenId) }
  }
  if (msgType === 'file') {
    return { kind: 'file', text: `（文件：${parsed.file_name ?? '未命名'}）` }
  }
  return { kind: 'other', text: '' }
}
