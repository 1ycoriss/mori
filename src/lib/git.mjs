import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { LOCAL, ROOT, VAULT } from './paths.mjs'

/**
 * 调用 git。
 *
 * 注意：这里不用默认的管道 stdio。在受限沙箱里，子进程管道会以 EPERM 失败，
 * 所以把 stdout / stderr 各自重定向到一个临时文件再读回来——两种环境下行为一致。
 * @param {string[]} args
 * @param {string} repoRoot
 */
function runGit(args, repoRoot) {
  const scratch = path.join(LOCAL, 'tmp')
  fs.mkdirSync(scratch, { recursive: true })
  const dir = fs.mkdtempSync(path.join(scratch, 'run-'))
  const outPath = path.join(dir, 'out')
  const errPath = path.join(dir, 'err')
  const outFd = fs.openSync(outPath, 'w')
  const errFd = fs.openSync(errPath, 'w')
  let result
  try {
    result = spawnSync('git', ['-C', repoRoot, ...args], { stdio: ['ignore', outFd, errFd] })
  } finally {
    fs.closeSync(outFd)
    fs.closeSync(errFd)
  }
  const stdout = fs.readFileSync(outPath, 'utf8')
  const stderr = fs.readFileSync(errPath, 'utf8')
  fs.rmSync(dir, { recursive: true, force: true })
  if (result.error) throw result.error
  return { status: result.status, stdout, stderr }
}

/**
 * 确保目标仓库存在且提交身份可用。
 *
 * 默认是**资料库**那个仓库：代码和数据分属两个仓库，日常写入发生在数据仓库里。
 * @param {string} [repoRoot]
 */
export function ensureRepo(repoRoot = VAULT) {
  fs.mkdirSync(repoRoot, { recursive: true })
  if (!fs.existsSync(path.join(repoRoot, '.git'))) {
    runGit(['init', '-q'], repoRoot)
    runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], repoRoot)
  }
  if (!runGit(['config', 'user.name'], repoRoot).stdout.trim()) {
    runGit(['config', 'user.name', 'assistant'], repoRoot)
  }
  if (!runGit(['config', 'user.email'], repoRoot).stdout.trim()) {
    runGit(['config', 'user.email', 'assistant@local'], repoRoot)
  }
}

/**
 * 提交指定路径。
 * @param {string[]} repoPaths 相对于 repoRoot 的路径
 * @param {string} message
 * @param {{ repoRoot?: string }} [options]
 * @returns {string|null} 短 hash；没有改动时返回 null
 */
export function commitPaths(repoPaths, message, { repoRoot = VAULT } = {}) {
  const unique = [...new Set(repoPaths.filter(Boolean))]
  if (unique.length === 0) return null
  runGit(['add', '--', ...unique], repoRoot)
  if (!runGit(['diff', '--cached', '--name-only'], repoRoot).stdout.trim()) return null
  const committed = runGit(['commit', '-m', message], repoRoot)
  if (committed.status !== 0) {
    throw new Error(`git commit 失败：${(committed.stderr || committed.stdout).trim()}`)
  }
  return runGit(['rev-parse', '--short', 'HEAD'], repoRoot).stdout.trim()
}

/** 只读：最近一次提交。 */
export function headCommit(repoRoot = VAULT) {
  return runGit(['rev-parse', '--short', 'HEAD'], repoRoot).stdout.trim() || null
}

export { ROOT }
