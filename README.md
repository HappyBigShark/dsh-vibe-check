# dsh-vibe-check

[中文说明](README.zh.md)

A **session vibe detector** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). Before each agent step it samples the *emotional weather* of the conversation — a lightweight sentiment read of your latest message, session activity (tool calls, file edits, tool errors), and elapsed time — then injects a compact **weather report** into the model context so the agent can adapt its tone. Optionally it appends every reading to a JSONL **vibe log** so you can chart your mood across sessions.

> Vibe check! ☀️⛈️ The agent literally reads the room before answering.

## What the model sees

An injected report looks like this (language follows your message — `auto` mode):

```
[vibe-check] 会话天气: ⛈️ 雷阵雨 · 第 5 轮 · 进行 12 分钟
[vibe-check] mood 受挫 (score -3) · language zh · 4 tool calls · 1 file edits · 2 errors
[vibe-check] 用户明显受挫——立即承认问题，用最短路径给出修复或替代方案；任何大改动前先确认。
[vibe-check] 会话中出现了工具报错——继续前先简短承认并说明原因。
```

The mood model is pure heuristics (emoji + keyword lexicons for Chinese and English + punctuation signals) — no external APIs, no data leaves your machine.

| Mood | Weather | Coaching the model receives |
|---|---|---|
| 😄 happy | ☀️ sunny | keep pace and warmth, stay on task |
| 🙂 good | 🌤️ clearing up | keep momentum, suggest next steps |
| 😐 neutral | ⛅ cloudy | answer clearly, offer help |
| 😕 down | 🌧️ drizzly | short replies, lead with the fix |
| 😤 frustrated | ⛈️ thunderstorm | acknowledge, shortest fix, confirm before large changes |
| 🤔 confused | 🌫️ foggy | step-by-step, ask one clarifying question |

## Install

Add the plugin to a DSH profile (e.g. `web` or `headless`):

```sh
dsh plugin --profile web add dsh-vibe-check
```

> `dsh plugin` forwards to pnpm in the profile directory. If you don't have
> pnpm, `npm i -g pnpm` first.

Then add the entry to the profile's `cordis.patch.yml` (patch inserts use
the `insert:` list form — a bare `id` entry would target an *existing*
entry instead):

```yaml
- insert:
    - id: vibe-check
      name: dsh-vibe-check
      config:
        emoji: true          # weather emoji in the report
        language: auto       # auto | zh | en
        minIntervalMs: 120000  # 0 = every fresh user turn
        showActivity: true   # tool calls / file edits / errors
        showGuidance: true   # mood-adaptive coaching line
        logPath: ""          # e.g. "vibe.jsonl" (relative to the profile dir) to log readings
        editTools: [write, edit]  # tools counted as file edits
```

Restart the profile (`dsh web` / `dsh --profile headless "..."`) and the report
starts appearing in the model's context.

### Local development / testing without publishing

```sh
dsh plugin --profile web add /absolute/path/to/dsh-vibe-check
```

or symlink it into the profile's `node_modules` and use
`name: ./node_modules/dsh-vibe-check` in the `insert` entry.

## Vibe log

Set `logPath` to a JSONL file (relative paths resolve against the profile
directory). Every reading appends one line:

```json
{"time":"2026-08-14T03:21:00.000Z","turn":5,"mood":"frustrated","score":-3,"language":"zh","toolCalls":4,"fileEdits":1,"errors":2,"elapsedMs":720000}
```

Chart it, grep it, or feed it to your own analytics.

## How it works

- Hooks `agent/pre-step` (prepended, like `@deepseek-ai/dsh-time-context`).
- Injects only on turns driven by fresh user input, throttled by `minIntervalMs`.
- Reads the durable session log (`agent.session.events`) — survives resume.
- Reads are attributed with `source: { kind: "plugin", plugin: "vibe-check" }`,
  exactly like first-party context plugins.
- **Never throws into the agent loop**: every failure path degrades to "no injection".

## Development

```sh
npm install
node test/smoke.mjs   # drives the pre-step listener with a mock ctx — no LLM needed
```

## License

MIT
