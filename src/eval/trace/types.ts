/** Transcript reader contract for `asm eval trace` (#953). */

/** A transcript that cannot be read or is not in a format asm knows. */
export class TraceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TraceError";
  }
}

/** One parsed JSONL line, with its 1-based line number for error messages. */
export interface TraceRecord {
  line: number;
  value: Record<string, unknown>;
}

/** One tool call, as the adapter saw it. `command` never leaves this module. */
export interface TraceToolCall {
  name: string;
  isError: boolean;
  /** `Read`'s `file_path`, `/`-separated. */
  filePath?: string;
  /** A shell command, kept only to match `avoid` fragments in memory. */
  command?: string;
}

/** A skill the agent loaded; `dir` when the transcript names its folder. */
export interface TraceSkillLoad {
  name: string;
  dir: string | null;
}

export interface TraceTokens {
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number;
}

/** What an adapter extracts from a transcript: no text, only structure. */
export interface TraceEvents {
  /** Model responses (assistant messages, once per message id). */
  turns: number;
  tokens: TraceTokens;
  /** Epoch ms of the first and last timestamped record, or null. */
  startedMs: number | null;
  endedMs: number | null;
  toolCalls: TraceToolCall[];
  skillLoads: TraceSkillLoad[];
}

/**
 * Reads one agent's transcript format. `detect` decides from structure
 * alone; `parse` throws {@link TraceError} on the first malformed record,
 * naming its line number and never its content.
 */
export interface TranscriptAdapter {
  id: string;
  detect(records: readonly TraceRecord[]): boolean;
  parse(records: readonly TraceRecord[]): TraceEvents;
}
