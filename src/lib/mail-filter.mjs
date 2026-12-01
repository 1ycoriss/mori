import { chat } from './llm.mjs'

/**
 * 邮件重要性判断，两层：
 *
 * 1. **粗筛**：纯规则，能一眼判定是群发营销的直接丢掉。可解释、零成本、绝不调用模型。
 * 2. **细判**：剩下的交给模型，判断「这封邮件是否需要我采取行动」。
 *
 * 原则：**宁可多收，不可错杀**。粗筛只认营销的强信号（List-Unsubscribe、批量优先级、
 * 明确的广告字样），不因为发件人是 noreply 就丢——账单和收据也常是 noreply。
 */

/** 标题里的营销强信号 */
const AD_SUBJECT = /广告|促销|特卖|大促|秒杀|优惠券?|折扣|立减|满减|抽奖|限时|领取|福利|上新|预售/

/** 发件人不像是「人」，但也不能单独作为丢弃依据（账单/收据也长这样） */
export const ROBOT_SENDER = /^(noreply|no-reply|do-not-reply|notification|notifications|messages-noreply|notifications-noreply|marketing|news|mailer|bounce|auto)@/i

/**
 * 粗筛：只凭规则判定，不调模型。
 * @param {{ subject?: string, from?: string, bulk?: boolean, precedence?: string }} message
 * @returns {{ drop: boolean, reason?: string }}
 */
export function coarseFilter(message) {
  const subject = message.subject ?? ''
  const from = message.from ?? ''

  if (message.bulk) return { drop: true, reason: '有退订头（群发邮件）' }
  if (String(message.precedence ?? '').toLowerCase() === 'bulk') return { drop: true, reason: 'Precedence: bulk' }
  if (AD_SUBJECT.test(subject)) return { drop: true, reason: `标题含营销词：${subject.slice(0, 20)}` }
  if (/^【?(AD|广告)】?/i.test(subject.trim())) return { drop: true, reason: '标题以广告开头' }

  return { drop: false }
}

const CLASSIFY_PROMPT = `判断这封邮件对收件人是否「重要」。

判据是「值不值得留在他的个人资料库里」，不是「是否必须立刻处理」。

重要：
- 一个具体的人专门写给他的信——问候、贺卡、聊天、求助、感谢都算。
  即使不需要回复，它也是人际往来的一部分，日后可能要「关联历史往来」。
- 面试、offer、录用、笔试、宣讲会
- 需要提交材料、缴费、签约、赴约、有截止日期
- 跟钱有关的：账单、发票、扣费、退款、订单异常、订阅到期续费
- 账户安全提醒（异常登录、密码变更）
- 学校、政府、公司的正式通知

不重要：
- 营销推广、新品发布、活动促销、会员积分变动
- 社交平台通知（谁看了你的主页、你有新邀请、职业档案建议）
- 订阅摘要、内容推荐、群发的节日问候
- 验证码、登录校验、自动回执（几十秒就失效）
- 纯机器生成的业务提醒（游戏道具过期、会员等级变动）

注意两条容易判错的：
1. 发件人是「雨涵」「张三」这种具体人名，且内容不是模板群发 → 重要，
   哪怕只是说句生日快乐。
2. 发件人是 noreply 也不代表不重要——账单、收据、安全提醒常是自动发送的。

只输出一个 JSON，不要解释，不要代码块：
{"important":true或false,"category":"往来/面试/账单/通知/营销/系统/其他","reason":"不超过20字"}

发件人：{{from}}
主题：{{subject}}
正文前 500 字：
{{body}}`

/**
 * 细判：交给模型。
 * 调用失败时**默认保留**——宁可多收一封，也不因为网络抖动丢掉重要邮件。
 * @param {{ subject?: string, from?: string, text?: string }} message
 * @param {{ chatFn?: typeof chat }} [options]
 */
export async function classifyImportance(message, { chatFn = chat } = {}) {
  const prompt = CLASSIFY_PROMPT
    .replace('{{from}}', message.from ?? '')
    .replace('{{subject}}', message.subject ?? '')
    .replace('{{body}}', String(message.text ?? '').slice(0, 500))

  try {
    const raw = await chatFn([{ role: 'user', content: prompt }], { thinking: false })
    const cleaned = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start < 0 || end <= start) throw new Error(`不是 JSON：${cleaned.slice(0, 120)}`)
    const parsed = JSON.parse(cleaned.slice(start, end + 1))
    return {
      important: Boolean(parsed.important),
      category: String(parsed.category ?? '其他'),
      reason: String(parsed.reason ?? '').slice(0, 40),
      failed: false,
    }
  } catch (error) {
    return { important: true, category: '未知', reason: `判断失败，默认保留：${error.message}`.slice(0, 60), failed: true }
  }
}

/**
 * 组合判断。粗筛命中的不调模型。
 * @param {{ subject?: string, from?: string, text?: string, bulk?: boolean, precedence?: string }} message
 */
export async function judge(message, options = {}) {
  const coarse = coarseFilter(message)
  if (coarse.drop) return { important: false, category: '营销', reason: coarse.reason, by: 'rule' }
  const verdict = await classifyImportance(message, options)
  return { ...verdict, by: 'model' }
}
