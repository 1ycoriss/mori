# 个人助手

手机上发一条东西，后台在**没有窗口**的情况下收下、落盘、提交、回执。

当前进度：**M0 收件箱管道 + M1 检索问答**。邮件是 M2 之后的事。

| 能力 | 入口 |
|---|---|
| 入库（文字/图片/截图） | 手机直接发 |
| 图片自动描述 | 入库后自动，约 2 秒 |
| 带出处提问 | 手机发 `?你的问题` |
| 检查邮箱 | 手机发 `/mail` |
| 全部命令 | 手机发 `/help` |

## 为什么先做管道

四个需求里只有一个会决定架构：任务不能依赖桌面端开着的对话窗口。
管道对了，后面的功能都只是往管道里加一个「处理器」；管道错了，前面全部要重写。

## 目录

```
docs/      设计与决策记录（M0 契约、架构决策）
rules/     规则：人可读、可修改；后续注入 agent、并有回归用例守着
vault/     个人数据库本体（Markdown，进 Git，可 diff 可回溯）
  inbox/       收件箱：原样收下，不判断
  attachments/ 图片、附件
src/       实现
.local/    不进 Git：密钥、账本、日志
```

## 快速开始

```powershell
npm install
node src/cli.mjs capture --text "记住：周五前交体检报告"
```

回执会给出文件路径和 commit，`git log` 可查。

## 运行手机端

```powershell
npm run bot          # 常驻，飞书长连接
node src/feishu/bot.mjs --check   # 只验证凭据与机器人能力
```

手机给机器人发文字或图片即可。同一封消息重复投递不会重复入库。

## 开机自启（无窗口）

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
powershell -ExecutionPolicy Bypass -File scripts\uninstall-autostart.ps1   # 取消
```

注册的是当前用户的「登录时」任务，经 `wscript` 拉起，不弹控制台窗口，崩溃后每分钟重试。

## 密钥

`.local/secrets.json`（已被 `.gitignore` 排除），格式：

```json
{
  "feishu": { "appId": "cli_xxx", "appSecret": "xxx" },
  "mail": { "user": "you@qq.com", "authCode": "16位授权码" },
  "deepseek": { "apiKey": "sk-xxx" }
}
```

三组凭据都是**项目自己的**，不读任何其他应用的配置文件——
助手不依赖 DSH 是否安装、是否运行。

## 约定

- `vault/` 里只有真实资料，没有索引产物；索引可以随时重建。
- 每次写入都要有 commit，回执里带 commit hash，方便回溯「助手到底改了什么」。
- 规则写在 `rules/`，改规则也要进 Git，并补一条回归用例。
