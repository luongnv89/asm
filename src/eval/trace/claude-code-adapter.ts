/**
 * Claude Code transcript reader (#953): `~/.claude/projects/<dir>/<session>.jsonl`.
 *
 * Only `user` and `assistant` lines are read; every other line type
 * (`attachment`, `api-request-blob`, snapshots, titles, …) is skipped, so
 * a tool call copied into a request log is never counted twice. Subagent
 * lines (`isSidechain`) are part of the run and count.
 *
 * - Tool calls: `tool_use` blocks in assistant messages. `Read` keeps its
 *   `file_path`; any tool's string `command` is kept in memory only, to
 *   match `expected_loads.avoid`.
 * - Tool errors: `tool_result` blocks with `is_error: true`, joined to their
 *   call by `tool_use_id`.
 * - Skill loads: a `Skill` tool call (`input.skill`), and the
 *   "Base directory for this skill:" line Claude Code adds to a meta user
 *   message when a skill loads, which names the skill's folder. A marker
 *   with no `Skill` call before it is a skill the user started with a slash
 *   command, named after its folder. A `Skill` call whose result is an
 *   error (unknown skill, permission denied) is not a load: it stays a
 *   tool call with an error.
 * - Turns and tokens: one streamed response is written as several lines
 *   that repeat the same `message.id` and `usage`, so both are counted once
 *   per message id.
 * - Duration: first to last `timestamp` on those lines.
 */

import { basename } from "path";
import {
  TraceError,
  type TraceEvents,
  type TraceRecord,
  type TraceSkillLoad,
  type TraceTokens,
  type TraceToolCall,
  type TranscriptAdapter,
} from "./types";

const SKILL_BASE_DIR = /^Base directory for this skill: (.+)$/m;

const USAGE_FIELDS: [keyof TraceTokens, string][] = [
  ["input", "input_tokens"],
  ["output", "output_tokens"],
  ["cacheCreation", "cache_creation_input_tokens"],
  ["cacheRead", "cache_read_input_tokens"],
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function malformed(line: number, what: string): TraceError {
  return new TraceError(
    `malformed Claude Code transcript: line ${line}: ${what}`,
  );
}

function isMessageLine(value: Record<string, unknown>): boolean {
  return value.type === "user" || value.type === "assistant";
}

function shortName(name: string): string {
  const i = name.lastIndexOf(":");
  return i === -1 ? name : name.slice(i + 1);
}

function readUsage(line: number, usage: unknown): TraceTokens {
  const tokens: TraceTokens = {
    input: 0,
    output: 0,
    cacheCreation: 0,
    cacheRead: 0,
  };
  if (usage === undefined) return tokens;
  if (!isObject(usage)) throw malformed(line, "usage is not an object");
  for (const [key, field] of USAGE_FIELDS) {
    const n = usage[field];
    if (n === undefined || n === null) continue;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
      throw malformed(line, `usage.${field} is not a token count`);
    }
    tokens[key] = n;
  }
  return tokens;
}

/** The text of a user message, for the skill-folder marker only. */
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (b) => isObject(b) && b.type === "text" && typeof b.text === "string",
    )
    .map((b) => (b as { text: string }).text)
    .join("\n");
}

export const claudeCodeAdapter: TranscriptAdapter = {
  id: "claude-code",

  detect(records: readonly TraceRecord[]): boolean {
    return records.some(
      ({ value }) =>
        isMessageLine(value) &&
        typeof value.sessionId === "string" &&
        isObject(value.message),
    );
  },

  parse(records: readonly TraceRecord[]): TraceEvents {
    const toolCalls: TraceToolCall[] = [];
    const callsById = new Map<string, TraceToolCall>();
    const skillLoads: TraceSkillLoad[] = [];
    const awaitingDir: TraceSkillLoad[] = [];
    const loadsById = new Map<string, TraceSkillLoad>();
    const usageById = new Map<string, TraceTokens>();
    let startedMs: number | null = null;
    let endedMs: number | null = null;

    for (const { line, value } of records) {
      if (!isMessageLine(value)) continue;
      const message = value.message;
      if (!isObject(message)) throw malformed(line, "message is not an object");

      if (value.timestamp !== undefined) {
        const ms =
          typeof value.timestamp === "string"
            ? Date.parse(value.timestamp)
            : NaN;
        if (Number.isNaN(ms)) throw malformed(line, "timestamp is not a date");
        if (startedMs === null || ms < startedMs) startedMs = ms;
        if (endedMs === null || ms > endedMs) endedMs = ms;
      }

      const content = message.content;
      if (typeof content !== "string" && !Array.isArray(content)) {
        throw malformed(
          line,
          "message content is neither text nor a list of blocks",
        );
      }
      const blocks: unknown[] = Array.isArray(content) ? content : [];
      for (const block of blocks) {
        if (!isObject(block))
          throw malformed(line, "a content block is not an object");
      }

      if (value.type === "assistant") {
        const key =
          typeof message.id === "string" ? message.id : `line:${line}`;
        // Streamed lines repeat the response's usage: the last one stands.
        usageById.set(key, readUsage(line, message.usage));
        for (const block of blocks as Record<string, unknown>[]) {
          if (block.type !== "tool_use") continue;
          if (typeof block.name !== "string") {
            throw malformed(line, "a tool_use block has no tool name");
          }
          const input = block.input ?? {};
          if (!isObject(input))
            throw malformed(line, "a tool_use input is not an object");
          const call: TraceToolCall = { name: block.name, isError: false };
          if (block.name === "Read" && typeof input.file_path === "string") {
            call.filePath = input.file_path;
          }
          if (typeof input.command === "string") call.command = input.command;
          if (block.name === "Skill" && typeof input.skill === "string") {
            const load: TraceSkillLoad = { name: input.skill, dir: null };
            skillLoads.push(load);
            awaitingDir.push(load);
            if (typeof block.id === "string") loadsById.set(block.id, load);
          }
          if (typeof block.id === "string") callsById.set(block.id, call);
          toolCalls.push(call);
        }
        continue;
      }

      for (const block of blocks as Record<string, unknown>[]) {
        if (block.type !== "tool_result") continue;
        if (
          block.is_error !== undefined &&
          typeof block.is_error !== "boolean"
        ) {
          throw malformed(line, "a tool_result is_error is not true or false");
        }
        if (block.is_error === true && typeof block.tool_use_id === "string") {
          const call = callsById.get(block.tool_use_id);
          if (call) call.isError = true;
          // A Skill call that failed loaded nothing.
          const load = loadsById.get(block.tool_use_id);
          if (load) {
            loadsById.delete(block.tool_use_id);
            skillLoads.splice(skillLoads.indexOf(load), 1);
            const i = awaitingDir.indexOf(load);
            if (i !== -1) awaitingDir.splice(i, 1);
          }
        }
      }

      if (value.isMeta === true) {
        const marker = SKILL_BASE_DIR.exec(messageText(content));
        if (marker) {
          const dir = marker[1]!.trim();
          const folder = basename(dir.split("\\").join("/"));
          const i = awaitingDir.findIndex((l) => shortName(l.name) === folder);
          if (i !== -1) {
            awaitingDir.splice(i, 1)[0]!.dir = dir;
          } else {
            skillLoads.push({ name: folder, dir });
          }
        }
      }
    }

    const tokens: TraceTokens = {
      input: 0,
      output: 0,
      cacheCreation: 0,
      cacheRead: 0,
    };
    for (const usage of usageById.values()) {
      for (const [key] of USAGE_FIELDS) tokens[key] += usage[key];
    }
    return {
      turns: usageById.size,
      tokens,
      startedMs,
      endedMs,
      toolCalls,
      skillLoads,
    };
  },
};
