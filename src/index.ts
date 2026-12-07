/**
 * Pi host adapter for pi-turn-fold.
 *
 * The state machine lives in `session.ts` and the pure formatting in
 * `format.ts`; this file only wires the extension API, the status bar and the
 * TUI components together.
 */
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { formatDuration } from "./format.ts";
import {
  blankToolRenderers,
  compactToolRenderers,
  durationEntryComponent,
  summaryEntryComponent,
} from "./render.ts";
import { TurnFoldSession, type StatusInfo } from "./session.ts";
import {
  displayName,
  isKnownTool,
  isReadOnlyTool,
  presentVerb,
  type FoldMode,
} from "./tools.ts";

const FRAMES =
  process.env.TERM === "xterm-ghostty"
    ? ["·", "✢", "✳", "✶", "✻", "✻"]
    : ["·", "✢", "✳", "✶", "✻", "✽"];
const FRAME_MS = 80;
const STATUS_MS = 500;

const state: { mode: FoldMode } = { mode: "smart" };
let session: TurnFoldSession | undefined;
let sessionCtx: ExtensionContext | undefined;
let statusTimer: ReturnType<typeof setInterval> | undefined;
let lastStatus: string | undefined;
const expandedIds = new Set<string>();
const hints = { interrupt: "esc to interrupt", expand: "ctrl+o to expand" };

function readMode(entries: readonly any[]): FoldMode {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type !== "custom" || entry.customType !== "turn-fold-config") continue;
    const mode = entry.data?.mode;
    if (mode === "smart" || mode === "compact" || mode === "off") return mode;
  }
  return "smart";
}

function applyModeUi(mode: FoldMode, ctx: ExtensionContext): void {
  if (!ctx.ui) return;
  if (mode === "off") {
    stopStatusTimer(ctx);
    ctx.ui.setHiddenThinkingLabel?.(undefined);
    ctx.ui.setWorkingIndicator?.(undefined);
    return;
  }

  ctx.ui.setHiddenThinkingLabel?.("");
  const fg = ctx.ui.theme?.fg?.bind(ctx.ui.theme);
  ctx.ui.setWorkingIndicator?.({
    frames: FRAMES.map((frame) => (fg ? fg("accent", frame) : frame)),
    intervalMs: FRAME_MS,
  });
}

function formatStatus(info: StatusInfo): string {
  const elapsed = formatDuration(info.elapsedMs);
  if (info.kind === "tool") {
    const label = info.label || displayName(info.name);
    const short = label.length > 60 ? `${label.slice(0, 59)}…` : label;
    return `${presentVerb(info.name)} ${short}… (${elapsed} · ${hints.interrupt} · ${hints.expand})`;
  }
  const short = info.label.length > 60 ? `${info.label.slice(0, 59)}…` : info.label;
  return `${short}… (${elapsed} · ${hints.interrupt})`;
}

function updateStatus(): void {
  if (!session || !sessionCtx || state.mode === "off") return;
  const info = session.status();
  const text = info ? formatStatus(info) : undefined;
  if (text === lastStatus) return;
  lastStatus = text;
  try {
    sessionCtx.ui.setWorkingMessage(text);
  } catch {
    // The UI can be torn down before the interval is cleared.
  }
}

function ensureStatusTimer(): void {
  if (!session || !sessionCtx || state.mode === "off" || statusTimer) return;
  updateStatus();
  statusTimer = setInterval(updateStatus, STATUS_MS);
}

function stopStatusTimer(ctx?: ExtensionContext): void {
  if (statusTimer) {
    clearInterval(statusTimer);
    statusTimer = undefined;
  }
  lastStatus = undefined;
  const target = ctx ?? sessionCtx;
  try {
    target?.ui.setWorkingMessage(undefined);
  } catch {
    // The UI can be torn down before the interval is cleared.
  }
  if (ctx) sessionCtx = ctx;
}

function assistantMessage(event: any): any | undefined {
  const message = event?.message;
  return message?.role === "assistant" ? message : undefined;
}

export default function turnFold(pi: ExtensionAPI): void {
  const saveMode = (mode: FoldMode): void => {
    try {
      pi.appendEntry("turn-fold-config", { mode });
    } catch {
      // The session may be shutting down.
    }
  };

  pi.on("session_start", (_event: unknown, ctx: ExtensionContext) => {
    stopStatusTimer(ctx);
    sessionCtx = ctx;
    expandedIds.clear();

    const mode = readMode(ctx.sessionManager.getEntries());
    state.mode = mode;
    session = new TurnFoldSession({
      appendEntry: (customType, data) => pi.appendEntry(customType, data),
      getEntries: () => ctx.sessionManager.getEntries(),
      now: () => Date.now(),
      nextId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      cwd: () => ctx.sessionManager.getCwd?.() ?? ctx.cwd ?? "",
      mode,
    });
    applyModeUi(mode, ctx);
  });

  pi.on("message_start", (event: any) => {
    if (!session) return;
    const message = event?.message;
    if (message?.role === "user") {
      session.startUserMessage();
      ensureStatusTimer();
      return;
    }
    if (message?.role === "assistant") {
      session.startAssistantMessage(message.timestamp);
      ensureStatusTimer();
    }
  });

  pi.on("message_update", (event: any) => {
    if (!session) return;
    const message = assistantMessage(event);
    if (!message) return;
    session.updateAssistantMessage(message.timestamp, message.content);
    updateStatus();
  });

  pi.on("message_end", (event: any) => {
    if (!session) return;
    const message = assistantMessage(event);
    if (!message) return;
    session.endAssistantMessage(message.timestamp, message.content);
    updateStatus();
  });

  pi.on("tool_execution_start", (event: any) => {
    if (!session) return;
    const id = String(event?.toolCallId ?? "");
    if (!id) return;
    session.toolStart(
      id,
      String(event.toolName ?? "?"),
      event.args,
      event.parentToolCallId ? String(event.parentToolCallId) : undefined,
    );
    ensureStatusTimer();
    updateStatus();
  });

  pi.on("tool_execution_end", (event: any) => {
    if (!session) return;
    const id = String(event?.toolCallId ?? "");
    if (!id) return;
    session.toolEnd(
      id,
      String(event.toolName ?? "?"),
      event.result,
      Boolean(event.isError),
      typeof event.durationMs === "number" ? event.durationMs : undefined,
      event.parentToolCallId ? String(event.parentToolCallId) : undefined,
    );
    updateStatus();
  });

  pi.on("agent_settled", (event: any) => {
    if (!session) return;
    session.settle(Boolean(event?.aborted));
    stopStatusTimer();
  });

  pi.on("session_shutdown", () => {
    session?.settle(false);
    stopStatusTimer();
  });

  pi.registerEntryRenderer<{ id: string }>("turn-fold-summary", (entry, options, theme) => {
    const id = entry.data?.id;
    if (!id) return undefined;
    hints.interrupt =
      options.keyHint?.("app.interrupt", "to interrupt") ?? hints.interrupt;
    hints.expand =
      options.keyHint?.("app.tools.expand", "to expand") ?? hints.expand;
    const active = session;
    if (!active) return undefined;
    return summaryEntryComponent({
      id,
      resolve: (entryId) => active.resolve(entryId),
      theme,
      expanded: options.expanded,
      hint: hints.expand,
      expandedIds,
    });
  });

  pi.registerEntryRenderer<{
    id: string;
    duration: number;
    finishedAt: number;
    aborted?: boolean;
  }>("turn-fold-duration", (entry, _options, theme) =>
    durationEntryComponent({
      duration: Number(entry.data?.duration),
      aborted: Boolean(entry.data?.aborted),
      theme,
    }),
  );

  pi.registerMarkdownTransformer(
    (markdown: string) => (state.mode === "off" ? markdown : ""),
    { messageTypes: ["assistant-thinking"] },
  );

  pi.registerToolRenderer((toolName: string, next: () => ToolRenderers | undefined) => {
    if (state.mode === "off") return next();
    if (state.mode === "compact") return blankToolRenderers();
    if (isReadOnlyTool(toolName)) return blankToolRenderers();
    if (isKnownTool(toolName)) return compactToolRenderers(toolName);
    return next();
  });

  pi.registerCommand("turnfold", {
    description: "Turn folding: /turnfold [smart|compact|off]",
    handler: async (args: string, ctx: ExtensionContext) => {
      if (!session) {
        ctx.ui.notify("turn-fold: no active session", "warning");
        return;
      }

      const requested = String(args ?? "").trim().toLowerCase();
      let next: FoldMode;
      if (requested === "smart" || requested === "compact" || requested === "off") {
        next = requested;
      } else if (requested === "") {
        next = state.mode === "off" ? "smart" : "off";
      } else {
        ctx.ui.notify("Usage: /turnfold [smart|compact|off]", "warning");
        return;
      }

      state.mode = next;
      session.setMode(next);
      applyModeUi(next, ctx);
      saveMode(next);
      ctx.ui.notify(`turn-fold: ${next} mode`, "info");
    },
  });
}
