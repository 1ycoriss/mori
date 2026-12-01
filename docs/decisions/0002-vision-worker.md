# 0002 看图这一步直接调 API，而不是走 headless agent

日期：2026-12-01

## 背景

M1 的第一刀：让图片有字，这样「上次那个酸奶多少钱」能被回答。

## 查证

- `@deepseek-ai/dsh-headless` 的 `cordis.patch.yml` 里显式 `disabled` 了
  `credentials`、`authorization`、`deepseek-account`，并注明
  “One-shot jobs use launch-time credentials instead of the interactive store”。
  也就是说 headless 跑一轮要额外处理凭据注入。
- headless runner 组装用户消息时只放文本块
  （`createUserMessage({ content: [{ type: 'text', text: task }] })`），
  **没有附件通道**。图片只能靠工具去读，而 headless bundle 不保证带图像工具。

## 决定

看图（image → 文字）走**直连 API**：`deepseek-v4-flash` 是多模态的，
一次请求拿到结构化结果，无工具循环、无会话开销、成本可控。

`dsh --profile headless` 留给**需要工具和多步推理**的任务（M1 检索答题、M2 起草回复）。

## 代价

- 不经过 DSH 的凭据管理，key 放在本项目自己的 `.local/secrets.json` 的
  `deepseek.apiKey`（可用环境变量 `DEEPSEEK_API_KEY` 覆盖）。换 provider 只改 `src/lib/llm.mjs` 一处。

> 曾经为了省事直接读 DSH 的 `~/.dsh/.credentials.yaml`，后来改掉了：
> 那意味着**卸载 DSH 会让助手直接失去大脑**。助手不该依赖另一个应用的安装。
- 不享受 DSH 的重试、限流、用量统计。

## 附带发现

`deepseek-v4-flash` 会先生成 `reasoning_content`，**那部分也计入 `max_tokens`**。
预算给小了，HTTP 依然 200，但 `content` 是空字符串——静默产出空结果。
所以：
- 默认预算 6000；
- `chat()` 在拿到空 content 时**主动抛错**，绝不把空描述写进资料库。

## 后续：两档，不是两套（同日实测）

同一张 1080×2348 商品截图：

| 配置 | prompt | completion | 识别质量 |
|---|---|---|---|
| 原图 + 开思考 | 1057 | 194（reasoning 181） | 完整商品名 |
| 原图 + 关思考 | 1031 | **9** | 完整商品名 |
| 1024 + 开思考 | 370 | 148（reasoning 138） | 完整商品名 |
| 1024 + 关思考 | 344 | **9** | 完整商品名 |
| 720 + 关思考 | 219 | 3 | 只剩 “Chobani”（丢字） |

三个结论：

1. **关思考是最大杠杆**，completion 降 95%，且不改识别结果。
2. **1024 是甜点**，再往下是拿准确性换钱。
3. **参数名必须对**：`thinking: { type: 'disabled' }` 有效；
   `reasoning_effort: 'minimal'` 反而更贵（301）；`enable_thinking: false` 被静默忽略。
   写错不报错，只白花钱。

所以：

- **fast**（入库默认）：1024 + 关思考，约 350 tokens，实测 2 秒，只要摘要和粗字段；
- **precise**（追问时）：原图 + 开思考，约 1250 tokens，抽精确数字并标「（不确定）」。

理由不只是省钱：fast 消灭了「推理吃光预算返回空串」这类故障，延迟也从数秒降到 2 秒内。
但按 `rules/extraction.md`，**精确数字仍应走 precise**——关思考对密集表格的准确率没有验证过，
而 35/45 天那种错正是出在这种地方。
