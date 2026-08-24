/**
 * Smoke test for dsh-vibe-check.
 *
 * Drives the plugin's `agent/pre-step` listener with a mock ctx and
 * fabricated durable session events — no LLM involved.
 *
 * Run: node test/smoke.mjs
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, Config } from "../index.js";

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  ✔ ${label}`);
}

// --- config validation -----------------------------------------------------
console.log("config defaults:");
const defaults = Config({});
assert.equal(defaults.emoji, true);
assert.equal(defaults.language, "auto");
assert.equal(defaults.minIntervalMs, 120000);
assert.equal(defaults.showActivity, true);
assert.equal(defaults.showGuidance, true);
assert.deepEqual(defaults.editTools, ["write", "edit"]);
ok("defaults fill via schemastery");

// --- harness -----------------------------------------------------------------
function userMessage(text, source = { kind: "user" }) {
  return { id: `m-${Math.random().toString(36).slice(2)}`, role: "user", content: [{ type: "text", text }], source };
}

function makeEvents(turn, userText, { errors = 0, toolCalls = 0, edits = 0, time = Date.now() - 600000 } = {}) {
  const events = [{ type: "turn/start", time, data: { turn } }];
  let t = time + 100;
  for (let i = 0; i < toolCalls; i++) {
    events.push({
      type: "tool/call",
      time: t,
      data: { turn, step: 1, callId: `c${i}`, name: i < edits ? "write" : "pwsh", arguments: "{}" }
    });
    t += 50;
  }
  for (let i = 0; i < errors; i++) {
    events.push({
      type: "tool/result",
      time: t,
      data: { turn, step: 1, callId: `c${i}`, message: { role: "tool", content: [] }, error: { name: "Error", code: "E" } }
    });
    t += 50;
  }
  events.push({ type: "user/message", time: t, data: userMessage(userText) });
  return events;
}

function setup(events, config) {
  let handler;
  const ctx = {
    baseUrl: process.cwd(),
    on(_, fn) { handler = fn; }
  };
  apply(ctx, config);
  const agent = {
    session: { events }
  };
  return {
    handler,
    run: async (signal = { aborted: false }, proposed = []) => {
      const next = async () => ({ kind: "enter", messages: proposed });
      return handler({ agent, turn: 1, step: 1, signal }, next);
    }
  };
}

function injectedText(result) {
  const msg = result.messages.at(-1);
  return msg.content[0].text;
}

// --- frustrated Chinese user ------------------------------------------------
console.log("frustrated Chinese user:");
{
  const { run } = setup(makeEvents(1, "这个插件又报错了，气死我了，服了！！", { errors: 1, toolCalls: 4, edits: 1 }), { minIntervalMs: 0, logPath: "" });
  const result = await run();
  assert.equal(result.kind, "enter");
  const text = injectedText(result);
  assert.ok(text.includes("会话天气"), "zh weather line");
  assert.ok(text.includes("雷阵雨"), "thunderstorm for frustrated");
  assert.ok(text.includes("受挫"), "frustrated mood");
  assert.ok(text.includes("1 errors"), "error count");
  assert.ok(text.includes("立即承认问题"), "guidance");
  ok("frustrated zh report rendered");
}

// --- happy English user -------------------------------------------------------
console.log("happy English user:");
{
  const { run } = setup(makeEvents(1, "Wow this works perfectly, thank you so much! 🎉🚀"), { minIntervalMs: 0, logPath: "", language: "en" });
  const result = await run();
  const text = injectedText(result);
  assert.ok(text.includes("session weather"), "en line");
  assert.ok(text.includes("sunny"), "sunny weather");
  assert.ok(text.includes("good mood"), "guidance");
  ok("happy en report rendered");
}

// --- confused user ------------------------------------------------------------
console.log("confused user:");
{
  const { run } = setup(makeEvents(1, "?? 为什么这里会这样？？"), { minIntervalMs: 0, logPath: "" });
  const result = await run();
  const text = injectedText(result);
  assert.ok(text.includes("困惑"), "confused mood");
  ok("confused detection via repeated '?'");
}

// --- interval throttle ---------------------------------------------------------
console.log("minIntervalMs throttle:");
{
  const base = Date.now();
  const events = makeEvents(1, "谢谢！", { toolCalls: 2, time: base - 60000 });
  const { run, handler } = setup(events, { minIntervalMs: 60000, logPath: "" });
  const first = await run();
  assert.equal(first.messages.length, 1);
  // The agent loop records the injected batch back into the durable log:
  events.push({ type: "user/message", time: base - 50000, data: userMessage(first.messages[0].content[0].text, first.messages[0].source) });
  // A second fresh turn within the interval must NOT inject.
  events.push({ type: "turn/start", time: base - 40000, data: { turn: 2 } });
  events.push({ type: "user/message", time: base - 39000, data: userMessage("太好了") });
  const agent = { session: { events } };
  const next = async () => ({ kind: "enter", messages: [] });
  const second = await handler({ agent, turn: 2, step: 1, signal: { aborted: false } }, next);
  assert.equal(second.messages.length, 0, "no injection within interval");
  ok("throttled by minIntervalMs");
}

// --- log file -------------------------------------------------------------------
console.log("vibe log file:");
{
  const dir = mkdtempSync(join(tmpdir(), "vibe-"));
  const logPath = join(dir, "vibe.jsonl");
  const { run } = setup(makeEvents(1, "不错，继续！"), { minIntervalMs: 0, logPath });
  await run();
  assert.ok(existsSync(logPath), "log file written");
  const line = JSON.parse(readFileSync(logPath, "utf8").trim().split("\n")[0]);
  assert.equal(line.mood, "good");
  assert.equal(typeof line.time, "string");
  rmSync(dir, { recursive: true, force: true });
  ok("jsonl log written");
}

// --- tool-result-only step is skipped ---------------------------------------------
console.log("tool-continuation step skipped:");
{
  const { run } = setup(makeEvents(1, "谢谢！", { toolCalls: 1 }).filter((e) => e.type !== "user/message"), { minIntervalMs: 0, logPath: "" });
  const result = await run();
  assert.equal(result.messages.length, 0);
  ok("no injection without fresh user input");
}

// --- own injection is not re-read as user input ------------------------------------
console.log("own injection not re-read:");
{
  const base = Date.now();
  const events = makeEvents(1, "太好了！", { time: base - 60000 });
  const { run, handler } = setup(events, { minIntervalMs: 0, logPath: "" });
  const first = await run();
  assert.equal(first.messages.length, 1);
  // Agent loop records the injected batch back into the log (plugin source):
  events.push({ type: "user/message", time: base - 50000, data: userMessage(first.messages[0].content[0].text, first.messages[0].source) });
  // A tool-continuation step fires; the plugin must NOT re-read its own report
  // as the latest user input (no fresh human message since the injection).
  const agent = { session: { events } };
  const next = async () => ({ kind: "enter", messages: [] });
  const second = await handler({ agent, turn: 1, step: 2, signal: { aborted: false } }, next);
  assert.equal(second.messages.length, 0, "no re-injection after own reading");
  ok("plugin injection ignored as user input");
}

// --- step-1 injection via the proposed batch ---------------------------------------
console.log("step-1 proposed-message injection:");
{
  // No durable user/message yet (it is appended only after step/start in the
  // real loop); the entering prompt travels in decision.messages instead.
  const events = [{ type: "turn/start", time: Date.now() - 60000, data: { turn: 1 } }];
  const { run } = setup(events, { minIntervalMs: 0, logPath: "" });
  const result = await run({ aborted: false }, [userMessage("太棒了，搞定！")]);
  assert.equal(result.messages.length, 2, "proposed + injected");
  const text = injectedText(result);
  assert.ok(text.includes("开心"), "positive mood from proposed message");
  ok("injected from proposed batch on step 1");
}

console.log(`\nall ${passed} checks passed ✔`);
