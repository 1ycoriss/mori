# 0001 运行时：常驻 Node 服务 + 按需调用 headless agent

日期：2026-12-01

## 背景

需求硬约束：任务不能依赖桌面端某个始终开着的对话窗口。
同时要能复用 agent 的文件/工具能力，而不是从头写一个只会拼 prompt 的脚本。

## 查到的事实

当前安装为 Desktop 版 `@deepseek-ai/dsh` 0.2.2-rc.5，PATH 上没有 `dsh` 命令，
但安装目录里有 `@deepseek-ai/dsh-headless`，其包描述为：

> The dsh one-shot bundle: a direct core Agent/Session runner over dsh-base
> with no Host, HTTP, or browser layer

用法（源码 `src/index.ts` 中的错误提示即官方示例）：

```
dsh --profile headless "<task>"
dsh --profile headless --json --session-id <id> "<task>"
```

结果文本打到 stdout，`--json` 为 NDJSON 事件流，另有 `--permission-mode`、
`--approval-policy`、`--add-dir`。

## 决定

1. **常驻进程用普通 Node 服务写**，不用 Electron、不依赖 DSH GUI 存活。
2. **需要模型判断时，按任务调用一次 `dsh --profile headless`**，进程级隔离，
   跑完即退。任务失败重试不会污染长驻状态。
3. M0 阶段**不调用模型**，先把管道验证干净。

## 代价

- headless bundle 不带 desktop 的全套 skills（无 preset roster）。
  到 M3 需要生成表单（office）时，要么改走 desktop profile，要么让 headless 调脚本。
- 需要单独建一个 `headless` profile 并给它模型凭据；凭据与 desktop 分开管理。
