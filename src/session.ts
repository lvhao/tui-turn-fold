/**
 * Turn-fold state machine: one fold per user turn, incremental stream parsing,
 * cached views, and persisted turn-fold-final / turn-fold-duration entries.
 */
import {
  callLabel, isFolded, resultPreview, shortLabel, shouldSummarize, turnStats,
  type Call, type FoldMode, type RunningTool, type SegmentView, type ViewEvent,
} from "./format.ts";

export type StatusInfo = {
  id: string; elapsedMs: number; thinkingMs: number; outputTokens: number;
  /** A thinking block is open right now: Claude Code's byline says `thinking`, not `thought for`. */
  thinkingActive: boolean;
  /** When the last thinking block closed; the byline shows its duration for 2s, like Claude Code. */
  thinkingEndedAt?: number;
};

export type SessionDeps = {
  appendEntry: (customType: string, data: unknown) => void;
  getEntries: () => any[];
  now: () => number;
  nextId: () => string;
  cwd?: () => string;
  mode?: FoldMode;
};

type LiveTool = RunningTool & { startedAt: number; args?: unknown };
type Turn = {
  id: string; startedAt: number; mode: FoldMode; closed: boolean; finished: boolean; hadActivity: boolean; view?: SegmentView;
  calls: Call[]; running: Map<string, LiveTool>; pending: Set<string>; done: Set<string>; thoughts: string[]; events: ViewEvent[]; msgs: number[];
  thinkingMs: number; thinkingFrom?: number; thinkingEndedAt?: number; msgTs?: number; outputTokens: number;
  blockCount: number; tail: number; lastText?: string; summaryPlaced: boolean; endedAt?: number; aborted: boolean;
};

const activeMs = (now: number, from?: number): number => (from === undefined ? 0 : Math.max(0, now - from));
const num = (v: unknown, fallback = 0): number => (typeof v === "number" ? v : fallback);

/** What a reload pulls out of the session messages to rebuild one fold. */
type Rehydrate = {
  wantedTs: Set<number>; wantedCalls: Set<string>;
  thinking: Map<number, string[]>; args: Map<string, unknown>; results: Map<string, unknown>;
};
const emptyRehydrate = (wantedTs = new Set<number>(), wantedCalls = new Set<string>()): Rehydrate =>
  ({ wantedTs, wantedCalls, thinking: new Map(), args: new Map(), results: new Map() });
const needsPayload = (v: SegmentView): boolean =>
  Boolean(v.msgs?.length && !v.thoughts.length)
  || v.calls.some((c) => c.id && (c.args === undefined || c.result === undefined));

/** The persisted slice of a view: ids and previews, never thinking text or tool output. */
const persistedView = (v: SegmentView) => ({
  // Tool arguments and results stay in the session messages; the entry only keeps the ids and previews.
  calls: v.calls.map(({ name, label, ms, error, interrupted, preview, folded, id }) => ({ name, label, ms, error, interrupted, preview, folded, id })),
  thinkingMs: v.thinkingMs, durationMs: v.durationMs, events: v.events,
});

/** True once the turn has something the fold would show. */
const hasFoldable = (turn: Turn): boolean =>
  turn.thoughts.length > 0 || turn.thinkingMs > 0 || turn.calls.some(isFolded)
  || turn.running.size > 0 || turn.pending.size > 0;

/** Raw thinking blocks of a persisted assistant message, in order. */
function thinkingBlocks(content: any): string[] {
  const out: string[] = [];
  for (const block of Array.isArray(content) ? content : []) {
    if (block?.type === "thinking") out.push(String(block.thinking ?? ""));
  }
  return out;
}

/** The settled facts a duration entry carries, for the bar and for legacy finals. */
type TurnMeta = { durationMs: number; endedAt?: number; aborted?: boolean; stats?: any };

/** v1/v2 entries predate `turn-fold-final` v3 and may still carry live state. */
function normalizeFinal(d: any): SegmentView {
  const running: any[] = Array.isArray(d?.runningCalls) ? d.runningCalls : [];
  const legacy = d?.v !== 3 && (Boolean(d?.thinkingActive) || running.length > 0);
  return {
    id: d?.id === undefined ? undefined : String(d.id),
    calls: Array.isArray(d?.calls) ? d.calls : [], thoughts: Array.isArray(d?.thoughts) ? d.thoughts : [],
    msgs: Array.isArray(d?.msgs) ? d.msgs : undefined,
    thinkingMs: num(d?.thinkingMs), durationMs: num(d?.durationMs, num(d?.duration)),
    live: legacy, thinkingActive: legacy && Boolean(d?.thinkingActive), thinkingSegmentMs: num(d?.thinkingSegmentMs),
    running: legacy ? running.map((c) => ({ name: String(c.name ?? "tool"), label: String(c.label ?? ""), folded: true })) : [],
    summary: typeof d?.summary === "string" ? d.summary : undefined, settled: true,
    events: Array.isArray(d?.events) ? d.events : undefined,
    endedAt: typeof d?.endedAt === "number" ? d.endedAt : undefined, aborted: Boolean(d?.aborted),
  };
}

export class TurnFoldSession {
  private mode: FoldMode;
  private cwd: string;
  private turns: Turn[] = [];
  private turnById = new Map<string, Turn>();
  private turnByTool = new Map<string, Turn>();
  private finals = new Map<string, SegmentView>();
  private metas = new Map<string, TurnMeta>();
  private summaries = new Set<string>();
  private indexed = 0;
  private indexedTail: any;

  constructor(private deps: SessionDeps) {
    this.mode = deps.mode ?? "smart";
    this.cwd = deps.cwd?.() ?? "";
  }

  setMode(mode: FoldMode): void { this.mode = mode; }

  setOutputTokens(tokens: number): void {
    const turn = this.currentTurn();
    if (turn && Number.isFinite(tokens) && tokens >= 0) turn.outputTokens = tokens;
  }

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
    if (typeof timestamp === "number" && !turn.msgs.includes(timestamp)) turn.msgs.push(timestamp);
    // pi appends the assistant message entry after message_end, so placing the fold now puts
    // it above this step's thinking/tools and answer. The line is live from the turn's first
    // assistant step on, instead of appearing only once the turn settles.
    this.placeSummary(turn);
    return Object.assign(turn, {
      msgTs: timestamp,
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
    // The final answer's message is the one with text and no tool call. pi emits `message_end`
    // before it appends the message entry (agent-session.js: extension event, then
    // `appendMessage`), so an entry placed here lands above the answer.
    if (Array.isArray(content) && !content.some((b) => b?.type === "toolCall")
      && content.some((b) => b?.type === "text" && String(b.text ?? "").trim())
      && hasFoldable(turn)) this.placeSummary(turn);
    this.maybeFinish(turn);
  }

  toolStart(id: string, name: string, args: unknown, parentId?: string): void {
    const turn = this.turnOf(id, parentId), now = this.deps.now();
    if (turn.finished) return;
    this.closeThinking(turn);
    turn.tail = 0;
    turn.pending.delete(id);
    turn.done.delete(id);
    if (!turn.events.some((e) => e.type === "call" && e.id === id)) turn.events.push({ type: "call", id });
    turn.running.set(id, {
      id, name, label: shortLabel(name, callLabel(name, args), this.cwd), args,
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
    let ms = durationMs;
    if (typeof ms !== "number") ms = tool ? Math.max(0, this.deps.now() - tool.startedAt) : undefined;
    turn.hadActivity = true;
    turn.view = undefined;
    turn.calls.push({
      id, name: name || tool?.name || "tool", label: tool?.label ?? "", ms, args: tool?.args, result,
      error: Boolean(isError), preview: resultPreview(result),
      folded: tool?.folded ?? shouldSummarize(name, turn.mode),
    });
    this.maybeFinish(turn);
  }

  settle(aborted: boolean): void {
    const at = this.deps.now();
    this.turns.forEach((turn, i) => {
      this.finish(turn, at, aborted && i === this.turns.length - 1);
    });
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
    this.syncEntries(entries);
    const final = this.finals.get(id);
    if (final) return final;
    const meta = this.metas.get(id);
    return meta ? this.metaView(id, meta) : undefined;
  }

  /** True when the turn already has a summary bar; its duration entry then stays silent. */
  hasSummary(id: string): boolean {
    if (this.summaries.has(id)) return true;
    try { this.syncEntries(this.deps.getEntries() ?? []); } catch { return false; }
    return this.summaries.has(id);
  }

  /** A turn without a final still gets a bar: the duration entry carries everything it needs. */
  private metaView(id: string, meta: TurnMeta): SegmentView {
    return {
      id, calls: [], thoughts: [], thinkingMs: 0, durationMs: meta.durationMs, live: false,
      thinkingActive: false, thinkingSegmentMs: 0, running: [], settled: true,
      endedAt: meta.endedAt, aborted: meta.aborted, stats: meta.stats,
    };
  }

  /**
   * Index new session entries; thinking text, tool arguments and results stay in the
   * messages, so a fold only stores their ids and rehydrates on reload.
   */
  private syncEntries(entries: any[]): void {
    const wantedTs = new Set<number>(), wantedCalls = new Set<string>();
    for (let i = this.indexed; i < entries.length; i++) {
      const e = entries[i];
      if (e?.type === "custom" && e.customType === "turn-fold-summary" && e.data?.id !== undefined) {
        this.summaries.add(String(e.data.id));
      }
      if (e?.type !== "custom" || e.customType !== "turn-fold-final") continue;
      if (Array.isArray(e.data?.msgs)) for (const ts of e.data.msgs) if (typeof ts === "number") wantedTs.add(ts);
      if (Array.isArray(e.data?.calls)) for (const c of e.data.calls) if (typeof c?.id === "string") wantedCalls.add(c.id);
    }
    const payload = emptyRehydrate(wantedTs, wantedCalls);
    const touched: string[] = [];
    while (this.indexed < entries.length) {
      const e = entries[this.indexed++];
      if (e?.type === "message") {
        this.collectPayload(e.message, payload);
      } else if (e?.type === "custom" && e.customType === "turn-fold-duration" && e.data?.id !== undefined) {
        this.metas.set(String(e.data.id), {
          durationMs: num(e.data.duration, num(e.data.durationMs)),
          endedAt: typeof e.data.finishedAt === "number" ? e.data.finishedAt : undefined,
          aborted: Boolean(e.data.aborted), stats: e.data.stats,
        });
      } else if (e?.type === "custom" && e.customType === "turn-fold-final" && e.data?.id !== undefined) {
        const view = normalizeFinal(e.data);
        if (view.msgs) view.thoughts = view.msgs.flatMap((ts) => (payload.thinking.get(ts) ?? []).map((t) => t.trim()).filter(Boolean));
        const id = String(e.data.id);
        touched.push(id);
        this.finals.set(id, view);
      }
    }
    for (const id of touched) {
      const view = this.finals.get(id)!;
      for (const call of view.calls) {
        if (!call.id) continue;
        if (call.args === undefined) call.args = payload.args.get(call.id);
        if (call.result === undefined) call.result = payload.results.get(call.id);
      }
      // A final indexed after its messages were consumed (placed mid-turn, indexed on reload)
      // gets nothing from this window, so read the earlier entries for its ids.
      if (needsPayload(view)) this.rehydrate(view, entries);
      const meta = this.metas.get(id);
      if (meta) {
        if (view.endedAt === undefined) view.endedAt = meta.endedAt;
        if (view.aborted === undefined) view.aborted = meta.aborted;
        if (!view.durationMs) view.durationMs = meta.durationMs;
        if (!view.stats) view.stats = meta.stats;
      }
    }
    this.indexedTail = entries.at(-1);
  }

  /** Fill one view from the whole entry log, for a final that arrived late. */
  private rehydrate(view: SegmentView, entries: any[]): void {
    const ids = view.calls.map((c) => c.id).filter((id): id is string => Boolean(id));
    const payload = emptyRehydrate(new Set(view.msgs ?? []), new Set(ids));
    for (const e of entries) if (e?.type === "message") this.collectPayload(e.message, payload);
    if (view.msgs) {
      const thoughts = view.msgs.flatMap((ts) => (payload.thinking.get(ts) ?? []).map((t) => t.trim()).filter(Boolean));
      if (thoughts.length) view.thoughts = thoughts;
    }
    for (const call of view.calls) {
      if (!call.id) continue;
      if (call.args === undefined) call.args = payload.args.get(call.id);
      if (call.result === undefined) call.result = payload.results.get(call.id);
    }
  }

  /** Pull the wanted thinking blocks, tool arguments and tool results out of one message. */
  private collectPayload(msg: any, p: Rehydrate): void {
    if (msg?.role === "toolResult") {
      if (p.wantedCalls.has(msg.toolCallId)) p.results.set(msg.toolCallId, msg);
      return;
    }
    if (msg?.role !== "assistant") return;
    if (typeof msg.timestamp === "number" && p.wantedTs.has(msg.timestamp)) {
      p.thinking.set(msg.timestamp, thinkingBlocks(msg.content));
    }
    if (!Array.isArray(msg.content)) return;
    for (const block of msg.content) {
      if (block?.type === "toolCall" && p.wantedCalls.has(block.id)) p.args.set(block.id, block.arguments);
    }
  }

  /** Newest open turn: what Claude Code's spinner describes, start to settle. */
  status(): StatusInfo | undefined {
    const now = this.deps.now();
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const turn = this.turns[i];
      if (turn.finished) continue;
      return {
        id: turn.id,
        elapsedMs: Math.max(0, now - turn.startedAt),
        thinkingMs: turn.thinkingMs + activeMs(now, turn.thinkingFrom),
        outputTokens: turn.outputTokens,
        thinkingActive: turn.thinkingFrom !== undefined,
        thinkingEndedAt: turn.thinkingEndedAt,
      };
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
    if (content.length < turn.blockCount) { turn.blockCount = 0; turn.thoughts = []; turn.events = turn.events.filter((e) => e.type === "call"); }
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
    const text = String(block.thinking ?? "");
    if (isLast) {
      turn.lastText = text;
      // The last block is re-learned on every streaming update: replace it, don't append.
      if (turn.tail > 0) {
        turn.thoughts.pop();
        // A tool may have landed after the streamed tail; don't eat its event.
        if (turn.events.at(-1)?.type === "thought") turn.events.pop();
        turn.tail = 0;
      }
    }
    const body = text.trim();
    if (body) {
      turn.events.push({ type: "thought", index: turn.thoughts.length });
      turn.thoughts.push(body);
      turn.tail = isLast ? 1 : 0;
    }
  }

  private createTurn(): Turn {
    const now = this.deps.now();
    const turn: Turn = {
      id: this.deps.nextId(), startedAt: now, mode: this.mode, calls: [], running: new Map(), pending: new Set(), done: new Set(),
      thoughts: [], events: [], msgs: [], thinkingMs: 0, outputTokens: 0, blockCount: 0, tail: 0,
      closed: false, finished: false, hadActivity: false, summaryPlaced: false, aborted: false,
    };
    this.turns.push(turn);
    this.turnById.set(turn.id, turn);
    return turn;
  }

  private closeThinking(turn: Turn, at?: number): void {
    if (turn.thinkingFrom === undefined) return;
    const endedAt = at ?? this.deps.now();
    turn.thinkingMs += activeMs(endedAt, turn.thinkingFrom);
    turn.thinkingFrom = undefined;
    turn.thinkingEndedAt = endedAt;
    turn.view = undefined;  }

  /** Place the turn's summary entry once; it is live from the turn's first assistant step. */
  private placeSummary(turn: Turn): void {
    if (turn.summaryPlaced || turn.finished || turn.mode === "off") return;
    turn.summaryPlaced = true;
    this.summaries.add(turn.id);
    this.deps.appendEntry("turn-fold-summary", { id: turn.id });
  }

  private finish(turn: Turn, endedAt: number, aborted: boolean): void {
    if (turn.finished) return;
    this.closeThinking(turn, endedAt);
    for (const [id, tool] of turn.running) {
      turn.calls.push({
        id, name: tool.name, label: tool.label, args: tool.args, ms: Math.max(0, endedAt - tool.startedAt),
        error: false, interrupted: true, preview: "interrupted", folded: tool.folded,
      });
    }
    turn.running.clear();
    turn.pending.clear();
    if (hasFoldable(turn)) this.placeSummary(turn);
    turn.endedAt = endedAt;
    turn.aborted = aborted;
    turn.finished = true;
    if (turn.mode === "off") return;
    if (hasFoldable(turn)) {
      const view = this.view(turn, endedAt, false);
      view.settled = true;
      // Keep the ledger facts the duration entry records on the in-memory final too, so
      // resolving a live session and reloading it render the same bar.
      view.stats = turnStats(turn.calls);
      this.finals.set(turn.id, view);
      this.deps.appendEntry("turn-fold-final", {
        v: 3, id: turn.id, turnId: turn.id, ...persistedView(view), msgs: [...turn.msgs], endedAt, aborted,
      });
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
      id: turn.id,
      calls: live ? turn.calls : [...turn.calls], thoughts: live ? turn.thoughts : [...turn.thoughts],
      events: live ? turn.events : [...turn.events],
      thinkingMs: turn.thinkingMs + active, durationMs: Math.max(0, at - turn.startedAt),
      live: fold, thinkingActive: fold && turn.thinkingFrom !== undefined, thinkingSegmentMs: active,
      running: fold ? running.map(({ id, name, label, folded }) => ({ id, name, label, folded })) : [], settled: false,
      endedAt: live ? undefined : turn.endedAt, aborted: turn.aborted,
    };
    if (!live) return next;
    if (!turn.view) turn.view = next;
    return Object.assign(turn.view, next);
  }
}
