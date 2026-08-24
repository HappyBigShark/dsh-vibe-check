/**
 * dsh-vibe-check
 *
 * A session "vibe detector" for DeepSeek Harness.
 *
 * Before each agent step it samples the emotional weather of the open
 * conversation — a lightweight sentiment read of the latest user message,
 * session activity (tool calls, file edits, tool errors), and elapsed time —
 * then injects a compact "weather report" into the model context so the
 * agent can adapt its tone. Optionally appends every reading to a JSONL
 * "vibe log" so users can chart their mood across sessions.
 *
 * The plugin is a standard DSH/cordis plugin exporting
 * `{ name, inject, Config, apply }`. It never throws into the agent loop:
 * every failure path degrades to "no injection".
 */

import z from "@deepseek-ai/schemastery";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

/** Cordis plugin name used by loader diagnostics and source attribution. */
export const name = "vibe-check";

/** The agent registry service this plugin needs at apply time. */
export const inject = ["agents"];

/** Schemastery validation for {@link Config}. */
export const Config = z.object({
  /** Render mood icons / weather emoji in the injected report. */
  emoji: z.boolean().default(true),
  /** Report language: "auto" follows the latest user message, otherwise fixed. */
  language: z.string().default("auto"),
  /**
   * Minimum milliseconds between two injections. 0 (or omission of a
   * positive value) injects on every fresh user turn. Defaults to 2 minutes.
   */
  minIntervalMs: z.number().default(120000),
  /**
   * Optional JSONL log path for every reading. Omit or leave "" to disable.
   * Relative paths resolve against the profile directory.
   */
  logPath: z.string().default(""),
  /** Include session activity stats (tool calls, edits, errors) in the report. */
  showActivity: z.boolean().default(true),
  /** Include the mood-adaptive coaching line for the model. */
  showGuidance: z.boolean().default(true),
  /** Tool names counted as "file edits" in activity stats. */
  editTools: z.array(z.string()).default(["write", "edit"])
});

// ---------------------------------------------------------------------------
// Sentiment lexicon (lightweight heuristics, no external services)
// ---------------------------------------------------------------------------

const POSITIVE_EMOJI = new Set([
  "😀", "😄", "😁", "😆", "😊", "😃", "😉", "😍", "🥰", "😎", "🤗",
  "👍", "👏", "🙌", "🎉", "🎊", "💪", "❤️", "💖", "✨", "🔥", "🚀",
  "🌟", "😂", "🤣", "🥳", "😄", "✅", "👌", "💯"
]);

const NEGATIVE_EMOJI = new Set([
  "😢", "😭", "😡", "🤬", "😤", "😞", "😔", "😠", "💢", "👎", "🤦",
  "😩", "😫", "😖", "😣", "🙄", "😒", "🥺", "😿", "💔", "😨", "😰", "❌"
]);

const CONFUSED_EMOJI = new Set(["🤔", "😕", "😐", "🫤", "😬", "🤨", "❓"]);

const POSITIVE_WORDS_EN = [
  "thank", "thanks", "great", "awesome", "perfect", "nice", "cool", "amazing",
  "love", "good job", "well done", "works", "solved", "fixed", "excellent",
  "brilliant", "happy", "glad", "wonderful", "yay", "appreciate", "fantastic",
  "superb", "impressive", "beautiful", "perfectly", "success", "great job",
  "no problem"
];

const NEGATIVE_WORDS_EN = [
  "bad", "wrong", "error", "fail", "failed", "failure", "broken", "bug",
  "issue", "problem", "hate", "terrible", "awful", "stupid", "annoying",
  "frustrating", "frustrated", "useless", "not working", "doesn't work",
  "does not work", "crash", "stuck", "angry", "disappointed", "horrible",
  "disaster", "worse", "worst", "unacceptable", "what the hell"
];

const POSITIVE_WORDS_ZH = [
  "谢谢", "感谢", "太好了", "太棒了", "完美", "厉害", "牛", "赞", "棒",
  "不错", "可以", "喜欢", "满意", "搞定", "解决了", "成功了", "靠谱",
  "辛苦", "优秀", "漂亮", "高效", "好用", "顺利", "给力", "神了", "绝了",
  "爱了", "开心", "期待", "顶", "支持", "没问题", "很好", "真棒", "漂亮"
];

const NEGATIVE_WORDS_ZH = [
  "错误", "失败", "坏了", "不行", "垃圾", "讨厌", "烦", "糟糕",
  "无语", "崩溃", "卡住", "没用", "什么鬼", "离谱", "烂", "报错",
  "出错", "气死", "服了", "坑", "坑爹", "智障", "白痴", "废物",
  "失望", "恶心", "受不了", "救命", "搞不定", "一团糟", "有问题",
  "出问题", "很差", "太差", "差劲", "毛病", "搞砸", "翻车", "摆烂"
];

// ---------------------------------------------------------------------------
// Mood model
// ---------------------------------------------------------------------------

const MOODS = {
  happy:      { zh: "开心",     en: "happy" },
  good:       { zh: "不错",     en: "good" },
  neutral:    { zh: "平稳",     en: "neutral" },
  down:       { zh: "低落",     en: "down" },
  frustrated: { zh: "受挫",     en: "frustrated" },
  confused:   { zh: "困惑",     en: "confused" }
};

/** Weather metaphors for the report. */
const WEATHER = {
  happy:      { zh: "☀️ 晴",        en: "☀️ sunny" },
  good:       { zh: "🌤️ 多云转晴",  en: "🌤️ clearing up" },
  neutral:    { zh: "⛅ 多云",       en: "⛅ cloudy" },
  down:       { zh: "🌧️ 小雨",      en: "🌧️ drizzly" },
  frustrated: { zh: "⛈️ 雷阵雨",    en: "⛈️ thunderstorm" },
  confused:   { zh: "🌫️ 有雾",      en: "🌫️ foggy" }
};

/** Mood-adaptive coaching lines for the model. */
const GUIDANCE = {
  happy: {
    zh: "用户心情很好——保持当前节奏与热情，但不要跑题。",
    en: "The user is in a good mood — keep the current pace and warmth, but stay on task."
  },
  good: {
    zh: "用户状态不错——继续推进，可以主动给出下一步建议。",
    en: "The user is doing well — keep momentum and feel free to suggest next steps."
  },
  neutral: {
    zh: "用户情绪平稳——回答清晰简洁，主动询问是否需要进一步帮助。",
    en: "The user's mood is neutral — answer clearly and concisely, and offer further help proactively."
  },
  down: {
    zh: "用户似乎有点低落——回复要简短直接，先给结论或修复方案，再解释细节。",
    en: "The user seems a bit down — keep replies short and direct, lead with the conclusion or fix, then explain."
  },
  frustrated: {
    zh: "用户明显受挫——立即承认问题，用最短路径给出修复或替代方案；任何大改动前先确认。",
    en: "The user is visibly frustrated — acknowledge the issue immediately, offer the shortest fix or workaround, and confirm before large changes."
  },
  confused: {
    zh: "用户可能感到困惑——分步解释，避免歧义；必要时先问一个澄清问题。",
    en: "The user may be confused — explain step by step, avoid ambiguity, and ask one clarifying question if needed."
  }
};

const ERROR_GUIDANCE = {
  zh: "会话中出现了工具报错——继续前先简短承认并说明原因。",
  en: "A tool error occurred earlier — briefly acknowledge it before continuing."
};

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/** Detect the dominant language of a message: "zh", "en" or "other". */
function detectLanguage(text) {
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const latin = (text.match(/[a-zA-Z]+/g) ?? []).length;
  if (cjk >= 2 && cjk >= latin) return "zh";
  if (latin > 0) return "en";
  return "other";
}

/** True when the text contains a CJK character. */
function hasCjk(text) {
  return /[\u4e00-\u9fff\u3400-\u4dbf]/.test(text);
}

/** Extract plain text from a message's content blocks (or a raw string). */
function messageText(message) {
  if (message == null) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

/** Score one user message: returns { score, confused, excited, language, text }. */
function scoreMessage(text) {
  const lower = text.toLowerCase();
  const language = detectLanguage(text);
  const hasConfusedEmoji = [...CONFUSED_EMOJI].some((e) => text.includes(e));
  const confused = hasConfusedEmoji || (lower.match(/\?/g) ?? []).length >= 2;
  const excited = (lower.match(/!/g) ?? []).length >= 2;

  let score = 0;
  for (const emoji of POSITIVE_EMOJI) if (text.includes(emoji)) score += 1;
  for (const emoji of NEGATIVE_EMOJI) if (text.includes(emoji)) score -= 1;

  if (language === "zh") {
    for (const word of POSITIVE_WORDS_ZH) if (text.includes(word)) score += 1;
    for (const word of NEGATIVE_WORDS_ZH) if (text.includes(word)) score -= 1;
  } else {
    for (const word of POSITIVE_WORDS_EN) if (lower.includes(word)) score += 1;
    for (const word of NEGATIVE_WORDS_EN) if (lower.includes(word)) score -= 1;
  }

  return { score: Math.max(-9, Math.min(9, score)), confused, excited, language, text };
}

/** Map a score (+flags) to a mood key. */
function moodFor(reading) {
  if (reading.score <= -2) return "frustrated";
  if (reading.score <= -1) return "down";
  if (reading.confused && reading.score <= 0) return "confused";
  if (reading.score >= 2) return "happy";
  if (reading.score >= 1) return "good";
  return "neutral";
}

// ---------------------------------------------------------------------------
// Session activity
// ---------------------------------------------------------------------------

/** Fold durable session events into compact activity stats. */
function foldActivity(events, editTools) {
  let toolCalls = 0;
  let fileEdits = 0;
  let errors = 0;
  let firstTime = undefined;

  for (const event of events) {
    if (firstTime === undefined && typeof event.time === "number") firstTime = event.time;
    switch (event.type) {
      case "tool/call": {
        toolCalls += 1;
        const toolName = event.data && typeof event.data.name === "string" ? event.data.name : "";
        if (editTools.has(toolName)) fileEdits += 1;
        break;
      }
      case "tool/result": {
        if (event.data && event.data.error) errors += 1;
        break;
      }
      default:
        break;
    }
  }

  return { toolCalls, fileEdits, errors, firstTime };
}

/** True for plugin-sourced messages (including our own previous readings). */
function isPluginSourced(message) {
  const source = message && message.source;
  return Boolean(source && source.kind === "plugin");
}

/**
 * Collect human (non-plugin) user messages: durable `user/message` events
 * plus the proposed messages entering the current step. The durable event
 * for the first step's prompt is appended only after `step/start`, so the
 * proposed batch is what makes step 1 readable.
 */
function collectHumanMessages(events, proposed, now) {
  const messages = [];
  for (const event of events) {
    if (event.type !== "user/message") continue;
    if (isPluginSourced(event.data)) continue;
    messages.push({ time: event.time, text: messageText(event.data) });
  }
  for (const message of proposed) {
    if (!message || message.role !== "user") continue;
    if (isPluginSourced(message)) continue;
    messages.push({ time: now, text: messageText(message) });
  }
  return messages;
}

/** Find the latest durable injection from this plugin, if any. */
function latestInjectionTime(events) {
  for (const event of [...events].reverse()) {
    if (event.type !== "user/message") continue;
    const source = event.data && event.data.source;
    if (source && source.kind === "plugin" && source.plugin === name) return event.time;
  }
  return undefined;
}

/**
 * Decide whether a fresh vibe reading is due and return the latest human
 * message to sample: a real (non-plugin) user message arrived after the
 * latest reading, and the configured cooldown has elapsed. This yields at
 * most one reading per user message, never one per tool-continuation step.
 * Returns `undefined` when no reading is due.
 */
function readingDue(events, proposed, now, minIntervalMs) {
  const messages = collectHumanMessages(events, proposed, now);
  if (messages.length === 0) return undefined;
  const latest = messages[messages.length - 1];
  const lastInjection = latestInjectionTime(events);
  if (lastInjection !== undefined && latest.time <= lastInjection) return undefined;
  if (minIntervalMs > 0 && lastInjection !== undefined && now - lastInjection < minIntervalMs) return undefined;
  return latest;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function formatDuration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds % 60}s`);
  return parts.join(" ");
}

/** Render the full model-facing report for one reading. */
function renderReport(reading, config, lang) {
  const mood = MOODS[reading.mood];
  const weather = WEATHER[reading.mood];
  const lines = [];

  const weatherText = config.emoji ? weather[lang] : weather[lang].replace(/^\S+\s/, "");
  const moodText = `${config.emoji ? `${MOOD_ICONS[reading.mood]} ` : ""}${mood[lang]}`;
  const scoreText = `score ${reading.score > 0 ? "+" : ""}${reading.score}`;

  let header = `[vibe-check] session weather: ${weatherText} · turn ${reading.turn} · elapsed ${formatDuration(reading.elapsedMs)}`;
  if (lang === "zh") header = `[vibe-check] 会话天气: ${weatherText} · 第 ${reading.turn} 轮 · 进行 ${formatDuration(reading.elapsedMs)}`;
  lines.push(header);

  const parts = [`mood ${moodText} (${scoreText})`, `language ${reading.language}`];
  if (config.showActivity) {
    parts.push(`${reading.toolCalls} tool calls`, `${reading.fileEdits} file edits`, `${reading.errors} errors`);
  }
  lines.push(`[vibe-check] ${parts.join(" · ")}`);

  if (config.showGuidance) {
    lines.push(`[vibe-check] ${GUIDANCE[reading.mood][lang]}`);
    if (reading.errors > 0) lines.push(`[vibe-check] ${ERROR_GUIDANCE[lang]}`);
  }

  return lines.join("\n");
}

const MOOD_ICONS = {
  happy: "😄",
  good: "🙂",
  neutral: "😐",
  down: "😕",
  frustrated: "😤",
  confused: "🤔"
};

// ---------------------------------------------------------------------------
// Message construction
// ---------------------------------------------------------------------------

/** Recursively deep-freeze a plain value (guards cycles). */
function deepFreeze(value) {
  const seen = new WeakSet();
  const pending = [value];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    Object.freeze(node);
    for (const key of Object.keys(node)) pending.push(node[key]);
  }
  return value;
}

/** Build an immutable plugin-sourced user message carrying `text`. */
function pluginMessage(text) {
  return deepFreeze({
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text }],
    source: {
      kind: "plugin",
      plugin: name,
      form: "snapshot",
      sections: [{ name, text }]
    }
  });
}

// ---------------------------------------------------------------------------
// Vibe log (optional JSONL)
// ---------------------------------------------------------------------------

/** Append one reading to the JSONL log; failures are swallowed. */
function appendLog(logPath, reading) {
  try {
    appendFileSync(logPath, JSON.stringify({
      time: new Date().toISOString(),
      turn: reading.turn,
      mood: reading.mood,
      score: reading.score,
      language: reading.language,
      toolCalls: reading.toolCalls,
      fileEdits: reading.fileEdits,
      errors: reading.errors,
      elapsedMs: reading.elapsedMs
    }) + "\n", "utf8");
  } catch {
    // Logging must never break the agent loop.
  }
}

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

/**
 * Register a prepended `agent/pre-step` listener for the lifetime of `ctx`.
 * @param ctx - plugin context; the listener is disposed with it.
 * @param config - validated plugin configuration.
 */
export function apply(ctx, config) {
  // Normalize defaults defensively; the loader validates too, but direct
  // apply() callers (tests, embeddings) should get the same behavior.
  config = Config(config);
  const minIntervalMs = config.minIntervalMs > 0 ? config.minIntervalMs : 0;
  const editTools = new Set(config.editTools);
  // The loader context's baseUrl is a `file://` URL; convert before resolve().
  const base = ctx.baseUrl
    ? (String(ctx.baseUrl).startsWith("file:") ? fileURLToPath(ctx.baseUrl) : ctx.baseUrl)
    : process.cwd();
  const logPath = config.logPath ? resolve(base, config.logPath) : null;

  ctx.on("agent/pre-step", async ({ agent, turn, signal }, next) => {
    // The upstream decision first: if the step is rejected, nothing to do.
    const decision = await next();
    if (decision.kind === "reject" || signal.aborted) return decision;

    try {
      const events = agent.session.events;
      const now = Date.now();

      // One reading per fresh human message, throttled by the cooldown.
      const latest = readingDue(events, decision.messages ?? [], now, minIntervalMs);
      if (!latest) return decision;

      const activity = foldActivity(events, editTools);
      const latestText = latest.text;
      const scored = scoreMessage(latestText);
      const lang = config.language === "auto"
        ? (scored.language === "zh" || scored.language === "en" ? scored.language : hasCjk(latestText) ? "zh" : "en")
        : (config.language === "zh" ? "zh" : "en");

      const reading = {
        turn,
        mood: moodFor(scored),
        score: scored.score,
        language: scored.language,
        confused: scored.confused,
        toolCalls: activity.toolCalls,
        fileEdits: activity.fileEdits,
        errors: activity.errors,
        elapsedMs: activity.firstTime === undefined ? 0 : now - activity.firstTime
      };

      if (logPath) appendLog(logPath, reading);
      const text = renderReport(reading, config, lang);

      return {
        kind: "enter",
        messages: [...decision.messages, pluginMessage(text)]
      };
    } catch {
      // A vibe-reading failure must never break the agent loop.
      return decision;
    }
  }, { prepend: true });
}
