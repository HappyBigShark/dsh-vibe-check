/**
 * dsh-vibe-check — session vibe detector for DeepSeek Harness.
 *
 * A DSH/cordis plugin that samples the emotional weather of a conversation
 * (sentiment, activity, errors) before each agent step and injects a compact
 * "weather report" into the model context so the agent can adapt its tone.
 */

import type { Context } from "@deepseek-ai/cordis";
import type { Schema } from "@deepseek-ai/schemastery";

export interface Config {
  /** Render mood icons / weather emoji in the injected report. Default: true. */
  emoji?: boolean;
  /** Report language: "auto" follows the latest user message, otherwise "zh" or "en". Default: "auto". */
  language?: "auto" | "zh" | "en";
  /** Minimum milliseconds between two injections; 0 injects every fresh user turn. Default: 120000. */
  minIntervalMs?: number;
  /** Optional JSONL log path for every reading; relative paths resolve against the profile directory. Default: "" (disabled). */
  logPath?: string;
  /** Include session activity stats in the report. Default: true. */
  showActivity?: boolean;
  /** Include the mood-adaptive coaching line for the model. Default: true. */
  showGuidance?: boolean;
  /** Tool names counted as "file edits" in activity stats. Default: ["write", "edit"]. */
  editTools?: string[];
}

export type Mood = "happy" | "good" | "neutral" | "down" | "frustrated" | "confused";

/** Cordis plugin name used by loader diagnostics and source attribution. */
export declare const name: "vibe-check";

/** Required services. */
export declare const inject: ["agents"];

/** Schemastery validation for {@link Config}. */
export declare const Config: Schema<Config>;

/**
 * Register the pre-step vibe listener for the lifetime of `ctx`.
 * The listener is disposed with the context.
 */
export declare function apply(ctx: Context, config: Config): void;
