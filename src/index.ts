/**
 * Pi host adapter for tui-turn-fold: wires extension events, the status line,
 * and entry/tool renderers to `session.ts` and `format.ts`.
 */
import type { ExtensionAPI, ExtensionContext, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { MouseRegion, sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import {
  callLabel, displayName, formatDuration, formatDurationLine, formatExpandedLines, formatSummaryLine,
  formatToolCall, formatToolResult, isKnownTool, isReadOnlyTool, presentVerb,
  type FoldMode, type SegmentView, type TurnStats,
} from "./format.ts";
import { TurnFoldSession, type StatusInfo } from "./session.ts";

const FRAMES = process.env.TERM === "xterm-ghostty" ? ["·", "✢", "✳", "✶", "✻", "✻"] : ["·", "✢", "✳", "✶", "✻", "✽"];
const FRAME_MS = 80, STATUS_MS = 500;
const EMPTY: Component = { render: () => [], invalidate() {} };
const BLANK: ToolRenderers = { renderShell: "self", renderCall: () => EMPTY, renderResult: () => EMPTY };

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

function formatStatus(info: StatusInfo, columns: number, interruptHint: string): string {
  const tail = ` · ${formatDuration(info.elapsedMs)} · ${columns >= 72 ? interruptHint : "esc"}`;
  const head = info.kind === "thinking" ? `${info.label}…` : `${presentVerb(info.name)} ${info.label || displayName(info.name)}`;
  return `${clip(head, Math.max(12, columns - visibleWidth(tail) - 4))}${tail}`;
}

const expandable = (v?: SegmentView): v is SegmentView =>
  Boolean(v && (v.thoughts.length > 0 || v.calls.some((c) => c.folded !== false) || v.running.some((c) => c.folded !== false)));

/** A clickable entry: one header line, plus the expanded detail while open. */
function foldEntry(o: {
  id: string; key: string; expanded: boolean; theme: any; togglable?: boolean;
  resolve: (id: string) => SegmentView | undefined; expandedIds: Set<string>;
  head: (view: SegmentView | undefined, open: boolean, canOpen: boolean) => string | undefined;
}): Component | undefined {
  let open = o.expanded || o.expandedIds.has(o.key);
  const can = (v?: SegmentView): v is SegmentView => Boolean(v && (!o.togglable || expandable(v)));
  const render = (): string[] => {
    const view = o.resolve(o.id), ok = can(view);
    const first = o.head(view, ok && open, ok);
    return !first ? [] : ok && open ? [first, ...formatExpandedLines(view, o.theme)] : [first];
  };
  if (!render().length) return undefined;
  return new MouseRegion(lines(render), (ev: any) => {
    if (ev.type !== "click" || ev.button !== "left" || !can(o.resolve(o.id))) return undefined;
    open = !open;
    if (open) o.expandedIds.add(o.key); else o.expandedIds.delete(o.key);
    return { handled: true, render: true };
  });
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
      })),
  };
}

export default function turnFold(pi: ExtensionAPI): void {
  let mode: FoldMode = "smart";
  let session: TurnFoldSession | undefined;
  let ctx: ExtensionContext | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastStatus: string | undefined;
  const expandedIds = new Set<string>();
  const hints = { interrupt: "esc to interrupt", expand: "ctrl+o to expand" };

  const setWorking = (target: ExtensionContext | undefined, text: string | undefined): void => {
    try { target?.ui.setWorkingMessage(text); } catch { /* UI may be torn down. */ }
  };

  const updateStatus = (): void => {
    if (!session || !ctx) return;
    const info = session.status();
    const text = info ? formatStatus(info, process.stdout.columns ?? 80, hints.interrupt) : undefined;
    if (text === lastStatus) return;
    lastStatus = text;
    setWorking(ctx, text);
  };

  const ensureTimer = (): void => {
    if (!session || !ctx || timer) return;
    updateStatus();
    timer = setInterval(updateStatus, STATUS_MS);
  };

  const stopTimer = (nextCtx?: ExtensionContext): void => {
    if (timer) clearInterval(timer);
    timer = lastStatus = undefined;
    setWorking(nextCtx ?? ctx, undefined);
    if (nextCtx) ctx = nextCtx;
  };

  const syncHints = (options: any): void => {
    hints.interrupt = stripTerminalSequences(options.keyHint?.("app.interrupt", "to interrupt") ?? hints.interrupt);
    hints.expand = stripTerminalSequences(options.keyHint?.("app.tools.expand", "to expand") ?? hints.expand);
  };

  const resolve = (id: string) => session?.resolve(id);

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
    nextCtx.ui.setHiddenThinkingLabel?.("");
    const fg = nextCtx.ui.theme?.fg?.bind(nextCtx.ui.theme);
    nextCtx.ui.setWorkingIndicator?.({ frames: FRAMES.map((f) => (fg ? fg("accent", f) : f)), intervalMs: FRAME_MS });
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
    syncHints(options);
    return foldEntry({
      id, key: `summary:${id}`, theme, resolve, expanded: options.expanded, expandedIds,
      head: (view, open) => (view ? formatSummaryLine(view, { live: view.live, expanded: open, style: theme, hint: hints.expand }) : undefined),
    });
  });

  pi.registerEntryRenderer<{ id: string; duration: number; finishedAt: number; aborted?: boolean; stats?: TurnStats }>(
    "turn-fold-duration",
    (entry, options, theme) => {
      syncHints(options);
      const duration = Number(entry.data?.duration);
      if (!Number.isFinite(duration)) return undefined;
      return foldEntry({
        id: String(entry.data?.id ?? ""), key: `duration:${entry.data?.id}`, theme, resolve, expanded: options.expanded, expandedIds, togglable: true,
        head: (_view, open, canOpen) => formatDurationLine(duration, Boolean(entry.data?.aborted), theme, entry.data?.stats, canOpen && !open ? hints.expand : undefined),
      });
    },
  );

  pi.registerMarkdownTransformer(() => "", { messageTypes: ["assistant-thinking"] });

  pi.registerToolRenderer((toolName: string, next: () => ToolRenderers | undefined) =>
    mode === "compact" || isReadOnlyTool(toolName) ? BLANK : isKnownTool(toolName) ? compactTool(toolName) : next(),
  );
}
