# dsh-vibe-check · 会话氛围检测器

[English](README.md)

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）打造的**会话氛围检测插件**。每次模型思考之前，它会采样当前对话的"情绪天气"——对你最新消息的轻量情绪分析（表情、关键词、标点，支持中英文）、会话活动（工具调用、文件改动、报错数）和已进行时长——然后把一份紧凑的**天气报告**注入模型上下文，让 AI 自动调整回复语气。还可以把每次读数追加到 JSONL **"心情日志"**，画出你和 AI 相处的情绪曲线。

> Vibe check！☀️⛈️ AI 在开口之前，真的会先"看脸色"。

## 模型会看到什么

注入的报告长这样（`auto` 模式下语言跟随你的消息）：

```
[vibe-check] 会话天气: ⛈️ 雷阵雨 · 第 5 轮 · 进行 12 分钟
[vibe-check] mood 受挫 (score -3) · language zh · 4 tool calls · 1 file edits · 2 errors
[vibe-check] 用户明显受挫——立即承认问题，用最短路径给出修复或替代方案；任何大改动前先确认。
[vibe-check] 会话中出现了工具报错——继续前先简短承认并说明原因。
```

情绪模型是纯启发式（中英文表情/关键词词表 + 标点信号），**不调用任何外部 API，数据不出本机**。

| 情绪 | 天气 | 给模型的提示 |
|---|---|---|
| 😄 开心 | ☀️ 晴 | 保持节奏与热情，别跑题 |
| 🙂 不错 | 🌤️ 多云转晴 | 继续推进，主动给下一步建议 |
| 😐 平稳 | ⛅ 多云 | 清晰简洁，主动询问 |
| 😕 低落 | 🌧️ 小雨 | 简短直接，先给结论 |
| 😤 受挫 | ⛈️ 雷阵雨 | 立即承认，最短修复路径，大改动前先确认 |
| 🤔 困惑 | 🌫️ 有雾 | 分步解释，先问一个澄清问题 |

## 安装

把插件装进某个 DSH profile（比如 `web` 或 `headless`）：

```sh
dsh plugin --profile web add dsh-vibe-check
```

> `dsh plugin` 会在 profile 目录里调用 pnpm 安装。没有 pnpm 的话先 `npm i -g pnpm`。

然后在 profile 的 `cordis.patch.yml` 里加条目（**注意：新增条目要用 `insert:` 列表形式**，不带 `id` 的写法是覆盖已有条目）：

```yaml
- insert:
    - id: vibe-check
      name: dsh-vibe-check
      config:
        emoji: true            # 报告里的天气 emoji
        language: auto         # auto | zh | en
        minIntervalMs: 120000  # 两次注入的最小间隔；0 = 每个用户消息都注入
        showActivity: true     # 工具调用 / 文件修改 / 报错数
        showGuidance: true     # 情绪自适应提示语
        logPath: ""            # 例如 "vibe.jsonl"（相对 profile 目录）记录每次读数
        editTools: [write, edit]  # 计入"文件修改"的工具名
```

重启 profile（`dsh web` / `dsh --profile headless "..."`），报告就会出现在模型上下文里。

### 本地开发 / 不发布直接试

```sh
dsh plugin --profile web add /绝对路径/dsh-vibe-check
```

或者把插件目录链接进 profile 的 `node_modules`，在 `insert` 条目里用
`name: ./node_modules/dsh-vibe-check`。

## 心情日志

设置 `logPath` 指向一个 JSONL 文件（相对路径以 profile 目录为基准）。每次读数追加一行：

```json
{"time":"2026-08-24T03:21:00.000Z","turn":5,"mood":"frustrated","score":-3,"language":"zh","toolCalls":4,"fileEdits":1,"errors":2,"elapsedMs":720000}
```

画成图表、grep、或者喂给你的数据分析流程都行。

## 工作原理

- 挂载 `agent/pre-step`（`prepend`，与官方 `@deepseek-ai/dsh-time-context` 同款钩子）。
- 只在有新的真人输入时注入（step 1 读 proposed 消息批次，后续 step 读持久化会话日志），由 `minIntervalMs` 限流，**每个用户消息最多注入一次**。
- 读取持久化会话日志（`agent.session.events`），支持会话恢复。
- 注入消息带 `source: { kind: "plugin", plugin: "vibe-check" }` 归属，与第一方上下文插件一致。
- **永远不会向 agent 循环抛错**：所有失败路径都退化为"不注入"。

## 开发

```sh
npm install
npm test   # 用 mock ctx 驱动 pre-step 监听器，不需要 LLM
```

## License

MIT
