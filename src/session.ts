/**
 * Turn-fold state machine.
 *
 * The session owns everything that used to live in module globals: turns,
 * segments, tool routing, thinking clocks, persisted fold data, and the live
 * status snapshot. It never imports the Pi runtime, so it runs under `bun test`
 * with a small stub.
 */
import { thinkingPhase, type SegmentView } from "./format.ts";
import {
  callLabel,
  cleanLine,
  resultPreview,
  shortLabel,
  shouldSummarize,
  type Call,
  type FoldMode,
  type RunningTool,
} from "./tools.ts";

export type SegmentData = {
  v: 3;
  id: string;
  turnId: string;
  calls: Call[];
  thoughts: string[];
  thinkingMs: number;
  durationMs: number;
  summary?: string;
};

export type StatusInfo =
  | { kind: "thinking"; label: string; elapsedMs: number; thinkingMs: number }
  | { kind: "tool"; name: string; label: string; elapsedMs: number; toolMs: number };

export type SessionDeps = {
  appendEntry: (customType: string, data: unknown) => void;
  getEntries: () => any[];
  now: () => number;
  nextId: () => string;
  cwd?: () => string;
  mode?: FoldMode;
};

type Segment = {
  id: string;
  turnId: string;
  assistantTimestamp?: number;
  startedAt: number;
  endedAt?: number;
  calls: Call[];
  running: Map<string, RunningTool>;
  /** Tool calls declared by the assistant but not started yet. */
  pending: Set<string>;
  done: Set<string>;
  thoughts: string[];
  thoughtBlocks: Map<number, string[]>;
  thinkingMs: number;
  thinkingStartedAt?: number;
  thinkingActive: boolean;
  placed: boolean;
  finalized: boolean;
  summary?: string;
};

type Turn = {
  id: string;
  startedAt: number;
  segments: Segment[];
  currentSegmentId?: string;
  closed: boolean;
  settled: boolean;
  durationEmitted: boolean;
  hadActivity: boolean;
  aborted: boolean;
  mode: FoldMode;
};

const THOUGHT_LINES = 10;
const THOUGHT_LINE_CHARS = 200;

function thinkingLines(text: string): string[] {
  return text
    .split("\n")
    .map(cleanLine)
    .map((line) => (line.length > THOUGHT_LINE_CHARS ? `${line.slice(0, THOUGHT_LINE_CHARS - 1)}…` : line))
    .filter(Boolean)
    .slice(-THOUGHT_LINES);
}

function normalizeFinal(data: any): SegmentView {
  const calls: Call[] = Array.isArray(data?.calls) ? data.calls : [];
  const thoughts: string[] = Array.isArray(data?.thoughts) ? data.thoughts : [];
  const runningCalls: Call[] = Array.isArray(data?.runningCalls) ? data.runningCalls : [];
  const legacyLive = data?.v !== 3 && (!!data?.thinkingActive || runningCalls.length > 0);

  return {
    calls,
    thoughts,
    thinkingMs: typeof data?.thinkingMs === "number" ? data.thinkingMs : 0,
    durationMs:
      typeof data?.durationMs === "number"
        ? data.durationMs
        : typeof data?.duration === "number"
          ? data.duration
          : 0,
    live: legacyLive,
    thinkingActive: legacyLive && !!data?.thinkingActive,
    thinkingSegmentMs: typeof data?.thinkingSegmentMs === "number" ? data.thinkingSegmentMs : 0,
    running: legacyLive
      ? runningCalls.map((call) => ({
          name: String(call.name ?? "tool"),
          label: String(call.label ?? ""),
          folded: true,
        }))
      : [],
    summary: typeof data?.summary === "string" ? data.summary : undefined,
  };
}

export class TurnFoldSession {
  private mode: FoldMode;
  private cwd: string;
  private turns: Turn[] = [];
  private segmentById = new Map<string, Segment>();
  private segmentByToolCall = new Map<string, Segment>();
  private turnById = new Map<string, Turn>();
  private finalCache = new Map<string, SegmentView>();
  private deps: SessionDeps;

  constructor(deps: SessionDeps) {
    this.deps = deps;
    this.mode = deps.mode ?? "smart";
    this.cwd = deps.cwd?.() ?? "";
  }

  /** Clear per-session state; mode and cwd survive. */
  reset(): void {
    this.turns = [];
    this.segmentById.clear();
    this.segmentByToolCall.clear();
    this.turnById.clear();
    this.finalCache.clear();
  }

  /** New turns use the new mode; a turn already running keeps its own mode. */
  setMode(mode: FoldMode): void {
    this.mode = mode;
  }

  setCwd(cwd: string): void {
    this.cwd = cwd;
  }

  startUserMessage(): void {
    const last = this.currentTurn();
    if (last) {
      last.closed = true;
      for (const segment of last.segments) this.place(segment);
    }
    this.createTurn();
  }

  startAssistantMessage(timestamp?: number): Segment {
    const existing = this.findSegmentByTimestamp(timestamp);
    if (existing) {
      const turn = this.turnById.get(existing.turnId);
      if (turn) turn.currentSegmentId = existing.id;
      return existing;
    }

    const turn = this.currentTurn() ?? this.createTurn();
    const previous = turn.segments.find((segment) => segment.id === turn.currentSegmentId);
    if (previous && !previous.finalized) {
      this.closeThinking(previous);
      this.place(previous);
      if (previous.running.size === 0 && previous.pending.size === 0) {
        this.finalizeSegment(previous, this.deps.now());
      }
    }

    const segment: Segment = {
      id: this.deps.nextId(),
      turnId: turn.id,
      assistantTimestamp: timestamp,
      startedAt: this.deps.now(),
      calls: [],
      running: new Map(),
      pending: new Set(),
      done: new Set(),
      thoughts: [],
      thoughtBlocks: new Map(),
      thinkingMs: 0,
      thinkingActive: false,
      placed: false,
      finalized: false,
    };
    turn.segments.push(segment);
    turn.currentSegmentId = segment.id;
    turn.hadActivity = true;
    this.segmentById.set(segment.id, segment);
    return segment;
  }

  updateAssistantMessage(timestamp: number | undefined, content: readonly any[] | undefined): void {
    const segment = this.findSegmentByTimestamp(timestamp) ?? this.startAssistantMessage(timestamp);
    if (segment.finalized) return;

    const blocks = new Map<number, string[]>();
    let lastIsThinking = false;

    if (Array.isArray(content)) {
      content.forEach((block, index) => {
        if (!block || typeof block !== "object") return;
        if (block.type === "thinking") {
          const lines = thinkingLines(String(block.thinking ?? ""));
          if (lines.length > 0) blocks.set(index, lines);
        } else if (block.type === "toolCall" && block.id) {
          this.segmentByToolCall.set(String(block.id), segment);
          if (!segment.done.has(String(block.id)) && !segment.running.has(String(block.id))) {
            segment.pending.add(String(block.id));
          }
        }
      });
      lastIsThinking = content[content.length - 1]?.type === "thinking";
    }

    if (blocks.size > 0) {
      segment.thoughtBlocks = blocks;
      segment.thoughts = [...blocks.values()].flat().slice(-THOUGHT_LINES);
    }

    if (lastIsThinking) {
      segment.thinkingActive = true;
      if (segment.thinkingStartedAt === undefined) segment.thinkingStartedAt = this.deps.now();
    } else {
      this.closeThinking(segment);
    }

    const turn = this.turnById.get(segment.turnId);
    if (turn) turn.hadActivity = true;
    // Live thinking belongs to the bottom status bar. Place the fold only on
    // the first tool call so one assistant step yields one line above its tools.
    if (!lastIsThinking && segment.running.size === 0 && segment.placed === false) {
      const hasTool = Array.isArray(content) && content.some(
        (block) => block && typeof block === "object" && block.type === "toolCall",
      );
      if (hasTool) this.place(segment);
    }
  }

  endAssistantMessage(timestamp: number | undefined, content?: readonly any[]): void {
    if (Array.isArray(content)) this.updateAssistantMessage(timestamp, content);
    const segment = this.findSegmentByTimestamp(timestamp);
    if (!segment || segment.finalized) return;
    this.closeThinking(segment);
    this.place(segment);
  }

  toolStart(id: string, name: string, args: unknown, parentToolCallId?: string): void {
    const segment =
      this.segmentByToolCall.get(id) ??
      (parentToolCallId ? this.segmentByToolCall.get(parentToolCallId) : undefined) ??
      this.currentSegment() ??
      this.startAssistantMessage(undefined);
    if (segment.finalized) return;

    this.closeThinking(segment);
    segment.pending.delete(id);
    segment.done.delete(id);
    const turn = this.turnById.get(segment.turnId);
    const label = shortLabel(name, callLabel(name, args), this.cwd);
    segment.running.set(id, {
      name,
      label,
      startedAt: this.deps.now(),
      summarized: shouldSummarize(name, turn?.mode ?? this.mode),
    });
    this.segmentByToolCall.set(id, segment);
    if (turn) turn.hadActivity = true;
    this.place(segment);
  }

  toolEnd(
    id: string,
    name: string,
    result: unknown,
    isError: boolean,
    durationMs?: number,
    parentToolCallId?: string,
  ): void {
    const segment =
      this.segmentByToolCall.get(id) ??
      (parentToolCallId ? this.segmentByToolCall.get(parentToolCallId) : undefined) ??
      this.currentSegment();
    if (!segment || segment.finalized) return;

    const running = segment.running.get(id);
    segment.running.delete(id);
    segment.pending.delete(id);
    segment.done.add(id);

    const ms =
      typeof durationMs === "number"
        ? durationMs
        : running
          ? Math.max(0, this.deps.now() - running.startedAt)
          : undefined;

    const turn = this.turnById.get(segment.turnId);
    if (turn) turn.hadActivity = true;
    const folded = running?.summarized ?? shouldSummarize(name, turn?.mode ?? this.mode);
    segment.calls.push({
      name: name || running?.name || "tool",
      label: running?.label ?? "",
      ms,
      error: !!isError,
      preview: isError ? "" : resultPreview(result),
      folded,
    });

    this.place(segment);
    if (turn?.closed) this.tryFinalizeTurn(turn);
  }

  settle(aborted: boolean): void {
    const at = this.deps.now();
    const turns = this.turns;
    this.turns = [];

    turns.forEach((turn, index) => {
      if (turn.settled) return;
      turn.aborted = aborted && index === turns.length - 1;
      for (const segment of turn.segments) this.place(segment);
      for (const segment of turn.segments) this.finalizeSegment(segment, at);
      turn.settled = true;
      if (turn.mode !== "off" && turn.hadActivity && !turn.durationEmitted) {
        turn.durationEmitted = true;
        this.deps.appendEntry("turn-fold-duration", {
          id: turn.id,
          duration: Math.max(0, at - turn.startedAt),
          finishedAt: at,
          aborted: turn.aborted,
        });
      }
    });

    this.segmentById.clear();
    this.segmentByToolCall.clear();
    this.turnById.clear();
  }

  /** Resolve a summary entry id, live or from the persisted transcript. */
  resolve(id: string): SegmentView | undefined {
    const segment = this.segmentById.get(id);
    if (segment) return this.view(segment, !segment.finalized);

    const cached = this.finalCache.get(id);
    if (cached) return cached;

    let entries: any[] = [];
    try {
      entries = this.deps.getEntries() ?? [];
    } catch {
      entries = [];
    }
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry?.type !== "custom" || entry.customType !== "turn-fold-final") continue;
      if (entry.data?.id !== id) continue;
      const view = normalizeFinal(entry.data);
      this.finalCache.set(id, view);
      return view;
    }
    return undefined;
  }

  /** Latest running tool in any turn, else the current segment's thinking clock. */
  status(): StatusInfo | undefined {
    const now = this.deps.now();
    let latest: RunningTool | undefined;
    for (const turn of this.turns) {
      for (const segment of turn.segments) {
        for (const tool of segment.running.values()) {
          if (!latest || tool.startedAt >= latest.startedAt) latest = tool;
        }
      }
    }
    if (latest) {
      return {
        kind: "tool",
        name: latest.name,
        label: shortLabel(latest.name, latest.label, this.cwd),
        elapsedMs: Math.max(0, now - latest.startedAt),
        toolMs: Math.max(0, now - latest.startedAt),
      };
    }

    const turn = this.currentTurn() ?? this.turns[this.turns.length - 1];
    const segment =
      turn?.segments.find((candidate) => candidate.id === turn.currentSegmentId) ??
      turn?.segments[turn.segments.length - 1];
    if (!segment || segment.finalized || !segment.thinkingActive) return undefined;

    const thinkingMs =
      segment.thinkingMs +
      (segment.thinkingStartedAt === undefined ? 0 : Math.max(0, now - segment.thinkingStartedAt));
    return {
      kind: "thinking",
      label: thinkingPhase(thinkingMs),
      elapsedMs: Math.max(0, now - segment.startedAt),
      thinkingMs,
    };
  }

  private createTurn(): Turn {
    const turn: Turn = {
      id: this.deps.nextId(),
      startedAt: this.deps.now(),
      segments: [],
      closed: false,
      settled: false,
      durationEmitted: false,
      hadActivity: false,
      aborted: false,
      mode: this.mode,
    };
    this.turns.push(turn);
    this.turnById.set(turn.id, turn);
    return turn;
  }

  private currentTurn(): Turn | undefined {
    for (let i = this.turns.length - 1; i >= 0; i--) {
      if (!this.turns[i].settled) return this.turns[i];
    }
    return undefined;
  }

  private currentSegment(): Segment | undefined {
    const turn = this.currentTurn() ?? this.turns[this.turns.length - 1];
    if (!turn) return undefined;
    return (
      turn.segments.find((segment) => segment.id === turn.currentSegmentId) ??
      turn.segments[turn.segments.length - 1]
    );
  }

  private findSegmentByTimestamp(timestamp: number | undefined): Segment | undefined {
    if (typeof timestamp !== "number") return undefined;
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const segments = this.turns[i].segments;
      for (let j = segments.length - 1; j >= 0; j--) {
        if (segments[j].assistantTimestamp === timestamp) return segments[j];
      }
    }
    return undefined;
  }

  private place(segment: Segment): void {
    if (segment.placed || segment.finalized) return;
    const turn = this.turnById.get(segment.turnId);
    if (!turn) return;
    if (!this.hasContent(segment, turn.mode)) return;
    segment.placed = true;
    this.deps.appendEntry("turn-fold-summary", { id: segment.id });
  }

  private finalizeSegment(segment: Segment, endedAt: number): void {
    if (segment.finalized) return;
    this.closeThinking(segment, endedAt);

    for (const [id, tool] of segment.running) {
      segment.calls.push({
        name: tool.name,
        label: tool.label,
        ms: Math.max(0, endedAt - tool.startedAt),
        error: false,
        preview: "interrupted",
        folded: tool.summarized,
      });
      segment.done.add(id);
    }
    segment.running.clear();
    segment.pending.clear();
    segment.endedAt = endedAt;
    segment.finalized = true;

    const turn = this.turnById.get(segment.turnId);
    if (!turn) return;
    if (!this.hasContent(segment, turn.mode)) return;

    const data: SegmentData = {
      v: 3,
      id: segment.id,
      turnId: segment.turnId,
      calls: segment.calls,
      thoughts: segment.thoughts,
      thinkingMs: segment.thinkingMs,
      durationMs: Math.max(0, endedAt - segment.startedAt),
      ...(segment.summary ? { summary: segment.summary } : {}),
    };
    this.finalCache.set(segment.id, normalizeFinal(data));
    this.deps.appendEntry("turn-fold-final", data);
  }

  private tryFinalizeTurn(turn: Turn): void {
    if (turn.settled) return;
    const busy = turn.segments.some(
      (segment) => segment.running.size > 0 || segment.pending.size > 0 || segment.thinkingActive,
    );
    if (busy) return;

    const at = this.deps.now();
    turn.settled = true;
    for (const segment of turn.segments) this.place(segment);
    for (const segment of turn.segments) this.finalizeSegment(segment, at);
    if (turn.mode !== "off" && turn.hadActivity && !turn.durationEmitted) {
      turn.durationEmitted = true;
      this.deps.appendEntry("turn-fold-duration", {
        id: turn.id,
        duration: Math.max(0, at - turn.startedAt),
        finishedAt: at,
        aborted: turn.aborted,
      });
    }
  }

  private pruneSettled(): void {
    const keep: Turn[] = [];
    for (const turn of this.turns) {
      if (!turn.settled) {
        keep.push(turn);
        continue;
      }
      for (const segment of turn.segments) this.segmentById.delete(segment.id);
      this.turnById.delete(turn.id);
    }
    this.turns = keep;
  }

  private closeThinking(segment: Segment, at?: number): void {
    if (segment.thinkingStartedAt !== undefined) {
      segment.thinkingMs += Math.max(0, (at ?? this.deps.now()) - segment.thinkingStartedAt);
      segment.thinkingStartedAt = undefined;
    }
    segment.thinkingActive = false;
  }

  private hasContent(segment: Segment, mode: FoldMode): boolean {
    if (mode === "off") return false;
    const hasCalls =
      mode === "compact"
        ? segment.calls.length > 0 || segment.running.size > 0
        : segment.calls.some((call) => call.folded !== false) ||
          [...segment.running.values()].some((tool) => tool.summarized);
    return hasCalls || segment.thoughts.length > 0 || segment.thinkingMs > 0 || segment.thinkingActive;
  }

  private view(segment: Segment, live: boolean): SegmentView {
    const now = this.deps.now();
    const activeThinkingMs =
      live && segment.thinkingStartedAt !== undefined
        ? Math.max(0, now - segment.thinkingStartedAt)
        : 0;
    const hasFoldedRunning = [...segment.running.values()].some((tool) => tool.summarized);
    const foldLive = live && (segment.thinkingActive || hasFoldedRunning);

    return {
      calls: segment.calls,
      thoughts: segment.thoughts,
      thinkingMs: segment.thinkingMs + activeThinkingMs,
      durationMs: Math.max(0, (live ? now : (segment.endedAt ?? now)) - segment.startedAt),
      live: foldLive,
      thinkingActive: foldLive && segment.thinkingActive,
      thinkingSegmentMs: activeThinkingMs,
      running: foldLive
        ? [...segment.running.values()].map((tool) => ({
            name: tool.name,
            label: shortLabel(tool.name, tool.label, this.cwd),
            folded: tool.summarized,
          }))
        : [],
      ...(segment.summary ? { summary: segment.summary } : {}),
    };
  }
}
