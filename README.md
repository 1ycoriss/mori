# mori

一个会长大的个人助手：手机随手丢东西进去，它负责收好、能搜到、并替你把回信拟到可以直接发。

不是聊天机器人，也不是笔记软件。它的三个特征决定了它长这样：

1. **手机是最重要的入口**，不是桌面窗口。所有执行都在常开主机上，不依赖任何前台界面。
2. **资料库就是普通文件**，Markdown 加目录，可以 `grep`、可以 `git log`、可以随时丢弃重建索引。
3. **会对外发东西的操作必须经过人**。发邮件是这个系统里唯一不可撤销的动作。

## 代码与数据是分开的

这个仓库只有代码。你的资料库放在另一个目录、另一个 Git 仓库里。

```
mori/          ← 本仓库，可以公开
mori-vault/    ← 你的数据，私有，永不进这里
```

程序通过 `PA_VAULT` 环境变量或 `.local/config.json` 找到数据目录。仓库里不会出现你的任何真实内容，克隆者拿到的是一个空壳。

## 快速开始

需要 Node.js 24+、Git。

```bash
npm install
```

### 1. 配数据目录

```bash
# 方式一：环境变量
export PA_VAULT=/path/to/your/vault

# 方式二：.local/config.json（相对路径按仓库根解析）
{ "vault": "../mori-vault" }
```

目录不存在会自动创建。建议它自己是一个独立的 Git 仓库。

### 2. 配密钥

`.local/secrets.json`（已在 `.gitignore` 里）：

```json
{
  "feishu":   { "appId": "cli_xxx", "appSecret": "xxx" },
  "mail":     { "user": "you@qq.com", "authCode": "16位授权码" },
  "deepseek": { "apiKey": "sk-xxx" }
}
```

三组都是可选的，缺哪组就少一项能力：

| 缺什么 | 少什么 |
|---|---|
| `feishu` | 手机端入口（文字/图片/提问/命令） |
| `mail` | 邮件收进来、发出去 |
| `deepseek` | 图片自动描述、检索问答、回复起草 |

只配 `deepseek` 也能用，只是只能从命令行用。

### 3. 起服务

```bash
npm run bot                    # 常驻，飞书长连接
node src/cli.mjs --help        # 命令行能力
```

开机自启（Windows）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

## 手机上怎么用

```
发文字 / 图片    → 收进资料库，图片自动生成描述
?你的问题        → 检索资料库，回答带出处
/mail            → 看最近邮件（后台静默同步）
/draft m1        → 按第 1 封邮件起草回复
改 d1: 新正文    → 整段替换
确认 d1          → 确认并发送
```

`?` 是提问、`/` 是命令、其余都是入库。**不猜意图**——猜错一次比多打一个符号贵得多。

## 三条设计纪律

**去重靠外部 id，不靠序号。**
消息用 message id，邮件用 Message-ID，不用 UID 或自增 id——那些会随客户端、文件夹、重装而变。

**账本是缓存，文件才是事实。**
幂等索引可以从 vault 的 frontmatter 重建。账本被误删、被编辑器写上 BOM、出现半行，都不会导致重复入库。

**不确定性写在明处。**
从图片里抽出的字段标注生成者与时间；看不清的值标「（不确定）」；草稿里无法确定的写成 `【待确认：…】`，而**带占位符的草稿不允许发送**——那是写给你自己看的批注。

## 目录

```
src/lib/        核心：入库、检索、图片描述、邮件、草稿、投递
src/feishu/     飞书长连接入口
src/test/       9 套测试，全部离线可跑（模型用替身）
docs/           设计文档与决策记录
rules/          人可读、可改的规则，用来纠正和积累
scripts/        运维脚本
```

## 文档

- [M0 收件箱管道](docs/M0.md)
- [M1 检索问答](docs/M1.md)
- [M2 邮件](docs/M2.md)
- [决策记录](docs/decisions/)

## 测试

```bash
for t in m0 ledger feishu enrich ask mail mail-filter draft send; do node src/test/$t.mjs; done
```

不联网、不调模型，靠注入替身。投递那套专门验「不会重复发」。

## License

MIT
