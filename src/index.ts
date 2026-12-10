import { type ExtensionAPI, type ExtensionContext, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, truncateToWidth, visibleWidth, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";
import {
  callLabel, formatActionRows, formatDuration, formatToolCall, formatToolResult, formatTurnLine,
  isFolded, isKnownTool, presentVerbFor, shouldSummarize, startsBlock,
  type FoldMode, type SegmentView,
} from "./format.ts";
import { TurnFoldSession, type StatusInfo } from "./session.ts";

const FRAMES = process.env.TERM === "xterm-ghostty" ? ["·", "✢", "✳", "✶", "✻", "✻"] : ["·", "✢", "✳", "✶", "✻", "✽"];
const FRAME_MS = 80, STATUS_MS = 500;

/** Legacy `off` configs fall back to `smart`; `compact` sessions stay compact. */
function readMode(entries: readonly any[]): FoldMode {
  for (let i = entries.length - 1; i >= 0; i--) {
    const mode = entries[i]?.customType === "turn-fold-config" ? entries[i].data?.mode : undefined;
    if (mode === "compact") return "compact";
    if (mode === "smart" || mode === "off") return "smart";
  }
  return "smart";
}

/** Cut at a word boundary by display columns rather than UTF-16 code units. */
function clip(text: string, budget: number): string {
  if (visibleWidth(text) <= budget) return text;
  const cut = sliceByColumn(text, 0, Math.max(1, budget - 1), true);
  const space = cut.lastIndexOf(" ");
  return `${(space > budget * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Lines that truncate to width and only re-render when the text changes. */
function lines(getLines: () => string[]): Component {
  let last: string[] | undefined, lastWidth = -1, cached: readonly string[] = [];
  return {
    render(width: number): readonly string[] {
      const next = getLines();
      if (last && width === lastWidth && next.length === last.length && next.every((l, i) => l === last![i])) return cached;
      last = next; lastWidth = width;
      return (cached = next.map((l) => truncateToWidth(l, width, "…")));
    },
    invalidate(): void { last = undefined; },
  };
}

/** Claude Code's live line: `<Verb>… (12s · ↓ 202 tokens · thinking)`. */
function formatStatus(info: StatusInfo, columns: number, now: number): string {
  const parts: string[] = [];
  if (info.elapsedMs >= 1000) parts.push(formatDuration(info.elapsedMs));
  if (info.outputTokens > 0) parts.push(`↓ ${info.outputTokens} tokens`);
  // Claude Code says `thinking` while a block is open, then its duration for 2s.
  if (info.thinkingActive) parts.push("thinking");
  else if (info.thinkingMs >= 1000 && info.thinkingEndedAt !== undefined && now - info.thinkingEndedAt < 2000) {
    parts.push(`thought for ${formatDuration(info.thinkingMs)}`);
  }
  if (columns >= 72) parts.push("esc to interrupt");
  const tail = ` (${parts.join(" · ")})`;
  return `${clip(`${presentVerbFor(info.id)}…`, Math.max(12, columns - visibleWidth(tail) - 4))}${tail}`;
}

const expandable = (v?: SegmentView): v is SegmentView =>
  Boolean(v && (v.thoughts.length > 0 || v.calls.some(isFolded) || v.running.some(isFolded)));

/**
 * Each row carries its own click target: clicking the header opens the fold, clicking an
 * action row opens that action's detail. The right-hand arrow is the affordance.
 */
function clickableRows(getRows: () => { text: string; meta?: string; arrow?: string; onClick?: () => void }[]): Component {
  let cache: { width: number; key: string; lines: string[] } | undefined;
  return {
    render(width: number): string[] {
      const rows = getRows();
      const key = rows.map((r) => `${r.text}\u0000${r.meta ?? ""}\u0000${r.arrow ?? ""}`).join("\u0001");
      if (cache && cache.width === width && cache.key === key) return cache.lines;
      const rendered = rows.map(({ text, meta, arrow }) => {
        const arrowW = arrow ? visibleWidth(arrow) : 0;
        // Reserve a right-hand scan column so timing never collides with a long label.
        const showMeta = Boolean(meta && width > visibleWidth(meta!) + arrowW + 4);
        const metaW = showMeta ? visibleWidth(meta!) : 0;
        const base = truncateToWidth(text, Math.max(1, width - metaW - (showMeta ? 1 : 0) - arrowW), "…");
        const pad = Math.max(0, width - visibleWidth(base) - metaW - (showMeta ? 1 : 0) - arrowW);
        const scan = showMeta ? meta! : "";
        return `${base}${" ".repeat(pad + (showMeta ? 1 : 0))}${scan}${arrow ?? ""}`;
      });
      cache = { width, key, lines: rendered };
      return rendered;
    },
    invalidate(): void { cache = undefined; },
    handleMouse(ev: TuiMouseEvent) {
      if (ev.type !== "click" || ev.button !== "left") return undefined;
      const onClick = getRows()[ev.y]?.onClick;
      if (!onClick) return undefined;
      onClick();
      cache = undefined;
      return { handled: true, render: true };
    },
  };
}

/** A clickable entry: one header line; while open, one line per action, and detail on demand. */
function foldEntry(o: {
  id: string; key: string; expanded: boolean; theme: any; togglable?: boolean; allowEmpty?: boolean; cwd: () => string;
  resolve: (id: string) => SegmentView | undefined; expandedIds: Set<string>;
  visible?: (view: SegmentView | undefined) => boolean;
  head: (view: SegmentView | undefined, open: boolean, canOpen: boolean) => string | undefined;
}): Component | undefined {
  let open = o.expanded || o.expandedIds.has(o.key);
  const detailIds = new Set<number>();
  const can = (v?: SegmentView): v is SegmentView => Boolean(v && (!o.togglable || expandable(v)));
  const buildRows = (): { text: string; meta?: string; arrow?: string; onClick?: () => void }[] => {
    const view = o.resolve(o.id);
    if (!view || (o.visible && !o.visible(view))) return [];
    const ok = can(view);
    const first = o.head(view, ok && open, ok);
    const rows: { text: string; meta?: string; arrow?: string; onClick?: () => void }[] = [];
    if (first) {
      rows.push({
        text: first,
        onClick: () => {
          if (!can(o.resolve(o.id))) return;
          open = !open;
          if (open) o.expandedIds.add(o.key); else o.expandedIds.delete(o.key);
        },
      });
    }
    if (!(ok && open)) return rows;
    formatActionRows(view, o.theme, o.cwd()).forEach((action, index) => {
      const detailOpen = detailIds.has(index);
      rows.push({
        text: action.label,
        meta: action.meta,
        arrow: action.detail.length ? (detailOpen ? "▾" : "▸") : undefined,
        onClick: () => {
          if (!action.detail.length) return;
          if (detailOpen) detailIds.delete(index); else detailIds.add(index);
        },
      });
      if (detailOpen) for (const line of action.detail) rows.push({ text: line });
    });
    return rows;
  };
  if (!o.allowEmpty && !buildRows().length) return undefined;
  return clickableRows(buildRows);
}

function compactTool(toolName: string): ToolRenderers {
  return {
    renderShell: "self",
    renderCall: (args: any, theme: any, call: any): Component =>
      lines(() => [formatToolCall(toolName, callLabel(toolName, args), call.cwd ?? "", theme)]),
    renderResult: (result: any, opts: any, theme: any, call: any): Component =>
      lines(() => formatToolResult({
        name: toolName, result, args: call.args, isError: Boolean(call.isError), isPartial: Boolean(opts.isPartial),
        expanded: Boolean(opts.expanded), durationMs: call.durationMs, style: theme, cwd: call.cwd ?? "",
        expandHint: opts.expanded ? undefined : call.keyHint?.("app.tools.expand", "to expand"),
      })),
  };
}

/** A folded tool keeps no rows at all: the turn's single line is the only trace. */
function hiddenTool(): ToolRenderers {
  return {
    renderShell: "self",
    renderCall: () => lines(() => []),
    renderResult: () => lines(() => []),
  };
}

export default function turnFold(pi: ExtensionAPI): void {
  let mode: FoldMode = "smart";
  let session: TurnFoldSession | undefined;
  let ctx: ExtensionContext | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastStatus: string | undefined;
  const expandedIds = new Set<string>();

  const setWorking = (target: ExtensionContext | undefined, text: string | undefined): void => {
    try { target?.ui.setWorkingMessage(text); } catch { /* UI may be torn down. */ }
  };

  const updateStatus = (): void => {
    if (!session || !ctx) return;
    const info = session.status();
    const text = info ? formatStatus(info, process.stdout.columns ?? 80, Date.now()) : undefined;
    if (text === lastStatus) return;
    lastStatus = text;
    setWorking(ctx, text || "Working…");
  };

  const ensureTimer = (): void => {
    if (!session || !ctx) return;
    if (timer) return;
    updateStatus();
    timer = setInterval(updateStatus, STATUS_MS);
  };

  const stopTimer = (nextCtx?: ExtensionContext): void => {
    if (timer) clearInterval(timer);
    timer = lastStatus = undefined;
    setWorking(nextCtx ?? ctx, undefined);
    if (nextCtx) ctx = nextCtx;
  };

  const resolve = (id: string) => session?.resolve(id);
  const cwd = (): string => ctx?.sessionManager?.getCwd?.() ?? ctx?.cwd ?? "";

  pi.on("session_start", (_event: unknown, nextCtx: ExtensionContext) => {
    stopTimer(nextCtx);
    expandedIds.clear();
    mode = readMode(nextCtx.sessionManager.getEntries());
    session = new TurnFoldSession({
      appendEntry: (customType, data) => pi.appendEntry(customType, data),
      getEntries: () => nextCtx.sessionManager.getEntries(),
      now: () => Date.now(),
      nextId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      cwd: () => nextCtx.sessionManager.getCwd?.() ?? nextCtx.cwd ?? "",
      mode,
    });
    if (!nextCtx.ui) return;
    const fg = nextCtx.ui.theme?.fg?.bind(nextCtx.ui.theme);
    nextCtx.ui.setWorkingIndicator?.({ frames: FRAMES.map((f) => (fg ? fg("accent", f) : f)), intervalMs: FRAME_MS });
    nextCtx.ui.setHiddenThinkingLabel?.("");
  });

  pi.on("message_start", (e: any) => {
    if (!session) return;
    if (e?.message?.role === "user") session.startUserMessage();
    else if (e?.message?.role === "assistant") session.startAssistantMessage(e.message.timestamp);
    else return;
    ensureTimer();
  });

  // message_update / message_end and both tool events share their argument shape.
  const onMessage = (e: any, end: boolean): void => {
    if (e?.message?.role !== "assistant") return;
    const { timestamp, content } = e.message;
    if (!end) {
      const ev = e.assistantMessageEvent as any;
      const usage = ev?.partial?.usage ?? ev?.usage;
      if (usage && typeof usage.output === "number") session?.setOutputTokens(usage.output);
    }
    if (end) session?.endAssistantMessage(timestamp, content);
    else session?.updateAssistantMessage(timestamp, content);
    updateStatus();
  };
  pi.on("message_update", (e: any) => onMessage(e, false));
  pi.on("message_end", (e: any) => onMessage(e, true));

  const onTool = (e: any, end: boolean): void => {
    const id = String(e?.toolCallId ?? "");
    if (!session || !id) return;
    const name = String(e.toolName ?? "?"), parent = e.parentToolCallId ? String(e.parentToolCallId) : undefined;
    if (end) session.toolEnd(id, name, e.result, Boolean(e.isError), typeof e.durationMs === "number" ? e.durationMs : undefined, parent);
    else session.toolStart(id, name, e.args, parent);
    ensureTimer();
    updateStatus();
  };
  pi.on("tool_execution_start", (e: any) => onTool(e, false));
  pi.on("tool_execution_end", (e: any) => onTool(e, true));

  pi.on("agent_settled", (e: any) => { session?.settle(Boolean(e?.aborted)); stopTimer(); });
  pi.on("session_shutdown", () => { session?.settle(false); stopTimer(); });

  pi.registerEntryRenderer<{ id: string }>("turn-fold-summary", (entry, options, theme) => {
    const id = entry.data?.id;
    if (!id) return undefined;
    return foldEntry({
      id, key: `summary:${id}`, theme, resolve, cwd, expanded: options.expanded, expandedIds, togglable: true,
      // One bar per turn: present tense while it runs, past tense once it settles.
      head: (view, open, canOpen) => {
        if (!view) return undefined;
        const line = formatTurnLine(view, theme);
        if (!line || !canOpen) return line;
        return `${line} ${theme.fg("dim", open ? "▾" : "▸")}`;
      },
    });
  });

  // Duration entries are the sum of the bar's past tense: the summary entry renders the bar
  // when it exists, and this one only covers turns that never got a summary entry (pre-v3
  // sessions, or a turn aborted before its first assistant step).
  pi.registerEntryRenderer<{ id: string }>("turn-fold-duration", (entry, _options, theme) => {
    const id = String(entry.data?.id ?? "");
    if (!id || session?.hasSummary(id)) return undefined;
    const view = resolve(id);
    return view ? lines(() => [formatTurnLine(view, theme) ?? ""]) : undefined;
  });

  /** Folded tools contribute no rows: the live line is the single trace while a turn runs. */
  pi.registerToolRenderer((toolName: string, next: () => ToolRenderers | undefined) =>
    shouldSummarize(toolName, mode)
      ? hiddenTool()
      : isKnownTool(toolName) ? compactTool(toolName) : next(),
  );

  // Claude Code's assistant answer is prefixed with a green `⏺`. The markdown transformer is
  // the only hook for that text, so the bullet stays part of the first paragraph: a heading,
  // list, fence, quote or table at the top would otherwise swallow it (and break the block),
  // so those answers go without. Adding it while streaming keeps it from popping in late.
  pi.registerMarkdownTransformer((markdown, context) => {
    if (context.messageType !== "assistant" || !markdown.trim() || startsBlock(markdown)) return markdown;
    // Raw ANSI: 32m for the bullet, reset so the answer body stays default.
    return markdown.replace(/^(\s*)/, `$1\x1b[32m⏺\x1b[0m `);
  }, { messageTypes: ["assistant"] });

  // Thinking renders inline above the answer; the expanded fold carries the same text,
  // so the transcript keeps only the collapsed summary.
  pi.registerMarkdownTransformer(() => "", { messageTypes: ["assistant-thinking"] });
}
