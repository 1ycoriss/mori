#!/usr/bin/env node
/**
 * 用已登录的 GitHub 凭据创建一个私有仓库。
 * 凭据通过环境变量 GH_TOKEN 传入，绝不打印、绝不落盘。
 */
const token = process.env.GH_TOKEN
if (!token) throw new Error('缺少 GH_TOKEN')

const name = process.argv[2] ?? 'mori'
const description = process.argv[3] ?? ''

const response = await fetch('https://api.github.com/user/repos', {
  method: 'POST',
  headers: {
    Authorization: `token ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/vnd.github+json',
    'User-Agent': 'mori-setup',
  },
  body: JSON.stringify({
    name,
    description,
    private: true,
    has_issues: true,
    has_wiki: false,
    has_projects: false,
    auto_init: false,
  }),
})

const payload = await response.json().catch(() => ({}))
if (response.status === 201) {
  console.log(`已创建私有仓库：${payload.full_name}`)
  console.log(`clone 地址：${payload.clone_url}`)
} else {
  console.log(`创建失败 HTTP ${response.status}：${payload.message ?? ''}`)
  if (Array.isArray(payload.errors)) {
    for (const error of payload.errors) console.log(`  - ${error.message ?? JSON.stringify(error)}`)
  }
  process.exitCode = 1
}
