import fs from 'node:fs'
import { SECRETS } from './paths.mjs'

let cached

/**
 * 读取本地密钥。文件在 .local/ 下，已被 .gitignore 排除。
 * @returns {{ feishu?: { appId: string, appSecret: string } }}
 */
export function loadSecrets() {
  if (cached) return cached
  if (!fs.existsSync(SECRETS)) {
    throw new Error(`缺少密钥文件：${SECRETS}（见 README 的「密钥」一节）`)
  }
  cached = JSON.parse(fs.readFileSync(SECRETS, 'utf8'))
  return cached
}
