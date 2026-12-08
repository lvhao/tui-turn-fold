/**
 * Turn-fold state machine: one fold per user turn, incremental stream parsing,
 * cached views, and persisted turn-fold-final / turn-fold-duration entries.
 */
import {
  callLabel, cleanLine, resultPreview, shortLabel, shouldSummarize, thinkingPhase, turnStats,
  type Call, type FoldMode, type RunningTool, type SegmentView,
} from "./format.ts";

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

type LiveTool = RunningTool & { startedAt: number };
type Turn = {
  id: string; startedAt: number; mode: FoldMode; closed: boolean; finished: boolean; hadActivity: boolean; view?: SegmentView;
  calls: Call[]; running: Map<string, LiveTool>; pending: Set<string>; done: Set<string>; thoughts: string[];
  thinkingMs: number; thinkingFrom?: number; msgTs?: number; msgStartedAt: number; msgThinkingMs: number;
  blockCount: number; tail: number; lastText?: string;
};

const MAX_THOUGHTS = 10, THOUGHT_CHARS = 200;
const activeMs = (now: number, from?: number): number => (from === undefined ? 0 : Math.max(0, now - from));
const num = (v: unknown, fallback = 0): number => (typeof v === "number" ? v : fallback);
const pick = (v: SegmentView) => ({ calls: v.calls, thoughts: v.thoughts, thinkingMs: v.thinkingMs, durationMs: v.durationMs });

/** Scan from the tail so huge thinking blocks only clean the last 10 lines. */
function thinkingLines(text: string): string[] {
  const out: string[] = [];
  for (let end = text.length; end > 0 && out.length < MAX_THOUGHTS; ) {
    const nl = text.lastIndexOf("\n", end - 1);
    const line = cleanLine(text.slice(nl + 1, end));
    if (line) out.push(line.length > THOUGHT_CHARS ? `${line.slice(0, THOUGHT_CHARS - 1)}…` : line);
    end = nl;
  }
  return out.reverse();
}

/** v1/v2 entries predate `turn-fold-final` v3 and may still carry live state. */
function normalizeFinal(d: any): SegmentView {
  const running: any[] = Array.isArray(d?.runningCalls) ? d.runningCalls : [];
  const legacy = d?.v !== 3 && (Boolean(d?.thinkingActive) || running.length > 0);
  return {
    calls: Array.isArray(d?.calls) ? d.calls : [], thoughts: Array.isArray(d?.thoughts) ? d.thoughts : [],
    thinkingMs: num(d?.thinkingMs), durationMs: num(d?.durationMs, num(d?.duration)),
    live: legacy, thinkingActive: legacy && Boolean(d?.thinkingActive), thinkingSegmentMs: num(d?.thinkingSegmentMs),
    running: legacy ? running.map((c) => ({ name: String(c.name ?? "tool"), label: String(c.label ?? ""), folded: true })) : [],
    summary: typeof d?.summary === "string" ? d.summary : undefined,
  };
}

export class TurnFoldSession {
  private mode: FoldMode;
  private cwd: string;
  private turns: Turn[] = [];
  private turnById = new Map<string, Turn>();
  private turnByTool = new Map<string, Turn>();
  private finals = new Map<string, SegmentView>();
  private indexed = 0;
  private indexedTail: any;

  constructor(private deps: SessionDeps) {
    this.mode = deps.mode ?? "smart";
    this.cwd = deps.cwd?.() ?? "";
  }

  setMode(mode: FoldMode): void { this.mode = mode; }

  startUserMessage(): void {
    const last = this.currentTurn();
    if (last) last.closed = true;
    this.createTurn();
  }

  startAssistantMessage(timestamp?: number): Turn {
    const known = this.byTs(timestamp);
    if (known) return known;
    const turn = this.currentTurn() ?? this.createTurn();
    this.closeThinking(turn);
    return Object.assign(turn, {
      msgTs: timestamp, msgStartedAt: this.deps.now(), msgThinkingMs: 0,
      blockCount: 0, tail: 0, lastText: undefined, hadActivity: true, view: undefined,
    });
  }

  updateAssistantMessage(timestamp: number | undefined, content: readonly any[] | undefined): void {
    const turn = (typeof timestamp === "number" ? this.byTs(timestamp) : this.currentTurn()) ?? this.startAssistantMessage(timestamp);
    if (turn.finished) return;
    if (Array.isArray(content) && this.syncContent(turn, content)) turn.view = undefined;
    const isThinking = content?.at(-1)?.type === "thinking";
    if (isThinking && turn.thinkingFrom === undefined) { turn.thinkingFrom = this.deps.now(); turn.view = undefined; }
    else if (!isThinking) this.closeThinking(turn);
    turn.hadActivity = true;
  }

  endAssistantMessage(timestamp: number | undefined, content?: readonly any[]): void {
    if (Array.isArray(content)) this.updateAssistantMessage(timestamp, content);
    const turn = this.byTs(timestamp);
    if (!turn || turn.finished) return;
    this.closeThinking(turn);
    this.maybeFinish(turn);
  }

  toolStart(id: string, name: string, args: unknown, parentId?: string): void {
    const turn = this.turnOf(id, parentId), now = this.deps.now();
    if (turn.finished) return;
    this.closeThinking(turn);
    turn.pending.delete(id);
    turn.done.delete(id);
    turn.running.set(id, {
      name, label: shortLabel(name, callLabel(name, args), this.cwd),
      folded: shouldSummarize(name, turn.mode), startedAt: now,
    });
    this.turnByTool.set(id, turn);
    turn.hadActivity = true;
    turn.view = undefined;
  }

  toolEnd(id: string, name: string, result: unknown, isError: boolean, durationMs?: number, parentId?: string): void {
    const turn = this.turnByTool.get(id) ?? (parentId ? this.turnByTool.get(parentId) : undefined) ?? this.currentTurn();
    if (!turn || turn.finished) return;
    const tool = turn.running.get(id);
    turn.running.delete(id);
    turn.pending.delete(id);
    turn.done.add(id);
    const ms = typeof durationMs === "number" ? durationMs : tool ? Math.max(0, this.deps.now() - tool.startedAt) : undefined;
    turn.hadActivity = true;
    turn.view = undefined;
    turn.calls.push({
      name: name || tool?.name || "tool", label: tool?.label ?? "", ms,
      error: Boolean(isError), preview: isError ? "" : resultPreview(result),
      folded: tool?.folded ?? shouldSummarize(name, turn.mode),
    });
    this.maybeFinish(turn);
  }

  settle(aborted: boolean): void {
    const at = this.deps.now();
    this.turns.forEach((turn, i) => this.finish(turn, at, aborted && i === this.turns.length - 1));
    this.turns = [];
    this.turnById.clear();
    this.turnByTool.clear();
  }
  resolve(id: string): SegmentView | undefined {
    const turn = this.turnById.get(id);
    if (turn && !turn.finished) return this.view(turn, this.deps.now(), true);
    const cached = this.finals.get(id);
    if (cached) return cached;
    let entries: any[];
    try { entries = this.deps.getEntries() ?? []; } catch { return undefined; }
    if (entries.length < this.indexed || (this.indexed > 0 && entries[this.indexed - 1] !== this.indexedTail)) this.indexed = 0;
    while (this.indexed < entries.length) {
      const e = entries[this.indexed++];
      if (e?.type === "custom" && e.customType === "turn-fold-final" && e.data?.id !== undefined) {
        this.finals.set(String(e.data.id), normalizeFinal(e.data));
      }
    }
    this.indexedTail = entries.at(-1);
    return this.finals.get(id);
  }

  /** Newest running tool in any open turn, else the current turn's thinking clock. */
  status(): StatusInfo | undefined {
    const now = this.deps.now();
    let latest: LiveTool | undefined;
    for (const turn of this.turns) {
      if (turn.finished) continue;
      for (const tool of turn.running.values()) if (!latest || tool.startedAt >= latest.startedAt) latest = tool;
    }
    if (latest) return { kind: "tool", name: latest.name, label: latest.label, elapsedMs: Math.max(0, now - latest.startedAt), toolMs: Math.max(0, now - latest.startedAt) };
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const turn = this.turns[i];
      if (turn.finished || turn.thinkingFrom === undefined) continue;
      const thinkingMs = turn.msgThinkingMs + activeMs(now, turn.thinkingFrom);
      return { kind: "thinking", label: thinkingPhase(thinkingMs), elapsedMs: Math.max(0, now - turn.msgStartedAt), thinkingMs };
    }
    return undefined;
  }

  private turnOf(id: string, parentId?: string): Turn {
    return this.turnByTool.get(id) ?? (parentId ? this.turnByTool.get(parentId) : undefined)
      ?? this.currentTurn() ?? this.startAssistantMessage(undefined);
  }

  private byTs(ts?: number): Turn | undefined { return typeof ts === "number" ? this.turns.find((t) => t.msgTs === ts) : undefined; }
  private currentTurn(): Turn | undefined {
    for (let i = this.turns.length - 1; i >= 0; i--) if (!this.turns[i].finished) return this.turns[i];
    return undefined;
  }
  private maybeFinish(turn: Turn): void {
    if (turn.closed && !turn.running.size && !turn.pending.size && turn.thinkingFrom === undefined) this.finish(turn, this.deps.now(), false);
  }

  private syncContent(turn: Turn, content: readonly any[]): boolean {
    const last = content.at(-1);
    const thought = (b: any) => b?.type === "thinking" && String(b.thinking ?? "") !== turn.lastText;
    if (content.length === turn.blockCount) {
      if (!thought(last) && !(last?.type === "toolCall" && last.id && !this.turnByTool.has(String(last.id)))) return false;
      this.learn(turn, last, true);
      return true;
    }
    if (content.length < turn.blockCount) { turn.blockCount = 0; turn.thoughts = []; }
    else if (turn.blockCount > 0 && thought(content[turn.blockCount - 1])) this.learn(turn, content[turn.blockCount - 1], true);
    turn.tail = 0;
    turn.lastText = undefined;
    for (let i = turn.blockCount; i < content.length; i++) this.learn(turn, content[i], i === content.length - 1);
    turn.blockCount = content.length;
    return true;  }

  private learn(turn: Turn, block: any, isLast: boolean): void {
    if (!block || typeof block !== "object") return;
    if (block.type === "toolCall" && block.id) {
      const id = String(block.id);
      this.turnByTool.set(id, turn);
      if (!turn.done.has(id) && !turn.running.has(id)) turn.pending.add(id);
      return;
    }
    if (block.type !== "thinking") return;
    const text = String(block.thinking ?? ""), lines = thinkingLines(text);
    if (isLast) {
      turn.lastText = text;
      if (turn.tail > 0) turn.thoughts.splice(turn.thoughts.length - turn.tail);
      turn.tail = lines.length;
    }
    turn.thoughts.push(...lines);
    if (!isLast) turn.tail = 0;
    if (turn.thoughts.length > MAX_THOUGHTS) turn.thoughts.splice(0, turn.thoughts.length - MAX_THOUGHTS);
  }

  private createTurn(): Turn {
    const now = this.deps.now();
    const turn: Turn = {
      id: this.deps.nextId(), startedAt: now, mode: this.mode, calls: [], running: new Map(), pending: new Set(), done: new Set(),
      thoughts: [], thinkingMs: 0, msgStartedAt: now, msgThinkingMs: 0, blockCount: 0, tail: 0,
      closed: false, finished: false, hadActivity: false,
    };
    this.turns.push(turn);
    this.turnById.set(turn.id, turn);
    return turn;
  }

  private closeThinking(turn: Turn, at?: number): void {
    if (turn.thinkingFrom === undefined) return;
    const dt = activeMs(at ?? this.deps.now(), turn.thinkingFrom);
    turn.thinkingMs += dt;
    turn.msgThinkingMs += dt;
    turn.thinkingFrom = undefined;
    turn.view = undefined;  }

  private finish(turn: Turn, endedAt: number, aborted: boolean): void {
    if (turn.finished) return;
    this.closeThinking(turn, endedAt);
    for (const tool of turn.running.values()) {
      turn.calls.push({ name: tool.name, label: tool.label, ms: Math.max(0, endedAt - tool.startedAt), error: false, preview: "interrupted", folded: tool.folded });
    }
    turn.running.clear();
    turn.pending.clear();
    turn.finished = true;
    if (turn.mode === "off") return;
    if (turn.thoughts.length > 0 || turn.thinkingMs > 0 || turn.calls.some((c) => c.folded !== false)) {
      const view = this.view(turn, endedAt, false);
      this.finals.set(turn.id, view);
      this.deps.appendEntry("turn-fold-final", { v: 3, id: turn.id, turnId: turn.id, ...pick(view) });
    }
    if (turn.hadActivity) {
      this.deps.appendEntry("turn-fold-duration", {
        id: turn.id, duration: Math.max(0, endedAt - turn.startedAt), finishedAt: endedAt, aborted, stats: turnStats(turn.calls),
      });
    }
  }

  /**
   * Live views are recomputed in place so entry components can memoise on the
   * view identity; a finished turn hands out a frozen copy.
   */
  private view(turn: Turn, at: number, live: boolean): SegmentView {
    const active = live ? activeMs(at, turn.thinkingFrom) : 0, running = live ? [...turn.running.values()] : [];
    const fold = live && (turn.thinkingFrom !== undefined || running.some((t) => t.folded));
    const next: SegmentView = {
      calls: live ? turn.calls : [...turn.calls], thoughts: live ? turn.thoughts : [...turn.thoughts],
      thinkingMs: turn.thinkingMs + active, durationMs: Math.max(0, at - turn.startedAt),
      live: fold, thinkingActive: fold && turn.thinkingFrom !== undefined, thinkingSegmentMs: active,
      running: fold ? running.map(({ name, label, folded }) => ({ name, label, folded })) : [],
    };
    return live ? Object.assign((turn.view ??= next), next) : next;
  }
}
