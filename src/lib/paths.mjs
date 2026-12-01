import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/**
 * 代码仓库根目录。
 * 测试时用 PA_ROOT 指向临时目录，避免把验收数据写进真实资料库。
 */
export const ROOT = process.env.PA_ROOT
  ? path.resolve(process.env.PA_ROOT)
  : path.resolve(HERE, '..', '..')

/**
 * 资料库根目录 —— **和代码仓库是两回事**。
 *
 * 代码要开源，数据不能。所以数据目录必须可配置：
 *   1. 环境变量 PA_VAULT
 *   2. .local/config.json 的 vault 字段
 *   3. 都没有才退回 ./vault（开发时的默认位置）
 *
 * 它自己是一个独立的 Git 仓库，代码仓库把它整个忽略。
 */
function resolveVault() {
  if (process.env.PA_VAULT) return path.resolve(process.env.PA_VAULT)
  try {
    const config = JSON.parse(fs.readFileSync(path.join(ROOT, '.local', 'config.json'), 'utf8'))
    if (typeof config.vault === 'string' && config.vault.trim() !== '') {
      return path.resolve(ROOT, config.vault)
    }
  } catch {
    // 没有配置就用默认位置
  }
  return path.join(ROOT, 'vault')
}

export const VAULT = resolveVault()
export const INBOX = path.join(VAULT, 'inbox')
export const ATTACHMENTS = path.join(VAULT, 'attachments')
export const MAIL_DIR = path.join(VAULT, 'mail')

/** 不进 Git 的运行期目录（留在代码仓库里，本机私用） */
export const LOCAL = path.join(ROOT, '.local')
export const STATE = path.join(LOCAL, 'state')
export const LOGS = path.join(LOCAL, 'logs')
export const SECRETS = path.join(LOCAL, 'secrets.json')
export const LEDGER = path.join(STATE, 'ledger.jsonl')
export const CURSOR = path.join(STATE, 'cursor.json')

/**
 * 把绝对路径变成**资料库内的相对路径**。
 * 笔记 frontmatter、账本、commit 都用这个形式——它和资料库搬到哪里无关。
 */
export function toVaultPath(absolute) {
  return path.relative(VAULT, absolute).split(path.sep).join('/')
}

/** 旧名字，语义同上；保留是为了少改调用点。 */
export const toRepoPath = toVaultPath
