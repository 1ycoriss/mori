#!/usr/bin/env node
/**
 * 查出 GitHub 账号对应的 noreply 提交邮箱。
 *
 * 用 GitHub 官方的 `<id>+<login>@users.noreply.github.com` 形式，
 * 这样提交能正确归属到账号，又不会把你的真实邮箱写进每一条 commit。
 *
 * stdout 只输出邮箱本身，方便被 shell 捕获。
 */
const login = process.argv[2] ?? '1ycoriss'

const response = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, {
  headers: { 'User-Agent': 'mori-setup', Accept: 'application/vnd.github+json' },
})
if (!response.ok) {
  console.error(`查询 ${login} 失败：HTTP ${response.status}`)
  process.exit(1)
}
const user = await response.json()
console.error(`login=${user.login} id=${user.id}`)
process.stdout.write(`${user.id}+${user.login}@users.noreply.github.com\n`)
