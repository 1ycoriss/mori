#!/usr/bin/env node
/**
 * 邮件粗筛规则。只测确定性那一层，不调模型。
 *
 * 这里守的是「宁可多收，不可错杀」：
 * 规则只认营销的强信号，不因为发件人是 noreply 就丢弃。
 */
import assert from 'node:assert/strict'
import { coarseFilter, ROBOT_SENDER } from '../lib/mail-filter.mjs'

const results = []
function check(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
  } catch (error) {
    results.push({ name, ok: false, error: error.message })
  }
}

check('带退订头的群发邮件直接丢', () => {
  assert.equal(coarseFilter({ subject: '本周精选', bulk: true }).drop, true)
})

check('Precedence: bulk 直接丢', () => {
  assert.equal(coarseFilter({ subject: '新闻摘要', precedence: 'bulk' }).drop, true)
})

check('标题含广告字样直接丢', () => {
  assert.equal(coarseFilter({ subject: '<广告> 立即预购 iPhone X' }).drop, true)
  assert.equal(coarseFilter({ subject: '限时特卖，全场五折' }).drop, true)
})

check('面试通知绝不能被规则丢掉', () => {
  assert.equal(coarseFilter({ subject: '泉峰集团面试通知-来自于泉峰科技' }).drop, false)
})

check('账单和收据不能因为发件人是 noreply 被丢掉', () => {
  const result = coarseFilter({ subject: 'Apple 提供的收据', from: 'no_reply@email.apple.com' })
  assert.equal(result.drop, false, '规则层只看强信号，不看发件人')
})

check('真人邮件不丢', () => {
  assert.equal(coarseFilter({ subject: '雨涵 寄来的贺卡《Happy birthday to you》', from: '"雨涵" <1283070951@qq.com>' }).drop, false)
})

check('机器人发件人识别可用，但只是提示不是判据', () => {
  assert.ok(ROBOT_SENDER.test('noreply@example.com'))
  assert.ok(ROBOT_SENDER.test('messages-noreply@linkedin.com'))
  assert.equal(ROBOT_SENDER.test('chervon-hr@cn.chervongroup.com'), false)
})

const failed = results.filter((item) => !item.ok)
for (const item of results) {
  process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok ? '' : `  →  ${item.error}`}\n`)
}
process.stdout.write(failed.length === 0 ? '\n邮件粗筛通过\n' : `\n${failed.length} 项失败\n`)
process.exitCode = failed.length === 0 ? 0 : 1
