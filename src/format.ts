/**
 * Pure formatting for turn folds and compact tool rows.
 *
 * `Style` is the narrow slice of Pi's Theme we use, so these functions run in
 * unit tests with a plain stub and never import the TUI.
 */
import {
  cleanLine,
  displayName,
  kindOf,
  mcpLabel,
  resultText,
  shortLabel,
  type Call,
  type Kind,
} from "./tools.ts";

export interface Style {
  fg(color: string, text: string): string;
  bold(text: string): string;
  italic(text: string): string;
}

/** Claude Code's assistant bullet: ⏺ on macOS, ● elsewhere. */
export const BULLET = process.platform === "darwin" ? "⏺" : "●";

export type SegmentView = {
  calls: Call[];
  thoughts: string[];
  thinkingMs: number;
  durationMs: number;
  live: boolean;
  thinkingActive: boolean;
  thinkingSegmentMs: number;
  running: { name: string; label: string; folded?: boolean }[];
  /** Legacy v1/v2 entries stored a finished one-line summary. */
  summary?: string;
};

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rest = seconds % 60;
    return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

/** Claude Code's long-thinking phases, used by both the line and the status bar. */
export function thinkingPhase(ms: number): string {
  if (ms < 10_000) return "Thinking";
  if (ms < 20_000) return "Still thinking";
  if (ms < 30_000) return "Thinking more";
  if (ms < 45_000) return "Almost done thinking";
  return "Deep in thought";
}

/** Claude Code's thinking label: a duration, or an amber phase after 10s. */
export function formatThinking(view: SegmentView, live: boolean, style: Style): string | undefined {
  const thinkingMs = view.thinkingMs;
  if (!view.thinkingActive && thinkingMs <= 0 && view.thoughts.length === 0) return undefined;

  if (!live) {
    return style.fg("dim", `Thought for ${style.bold(formatDuration(Math.max(1000, thinkingMs)))}`);
  }

  if (!view.thinkingActive) {
    if (thinkingMs > 0 || view.thoughts.length > 0) {
      return style.fg("dim", `Thought for ${style.bold(formatDuration(Math.max(1000, thinkingMs)))}`);
    }
    return undefined;
  }

  const segment = view.thinkingSegmentMs ?? 0;
  if (segment < 10_000) {
    return style.fg("dim", `Thinking for ${style.bold(formatDuration(Math.max(1000, segment)))}`);
  }
  return style.fg("warning", thinkingPhase(segment).toLowerCase());
}

/** Claude Code's fixed category order, with live/past-tense verbs. */
export function summaryParts(view: SegmentView, live: boolean, style: Style): string[] {
  const parts: string[] = [];
  const noun = (n: number, one: string, many = `${one}s`) =>
    `${style.bold(String(n))} ${n === 1 ? one : many}`;

  const counts = new Map<Kind, number>();
  const mcp = new Map<string, number>();
  const calls = [
    ...view.calls.filter((call) => call.folded !== false),
    ...(live ? view.running.filter((call) => call.folded !== false) : []),
  ];
  for (const call of calls) {
    const kind = kindOf(call.name);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (kind === "mcp") {
      const label = mcpLabel(call.name);
      mcp.set(label, (mcp.get(label) ?? 0) + 1);
    }
  }

  const add = (kind: Kind, done: string, doing: string, one: string, many?: string) => {
    const n = counts.get(kind) ?? 0;
    if (n > 0) parts.push(`${live ? doing : done} ${noun(n, one, many)}`);
  };

  add("edit", "edited", "editing", "file");
  add("search", "searched for", "searching for", "pattern");
  add("read", "read", "reading", "file");
  add("list", "listed", "listing", "directory", "directories");

  if (mcp.size > 0) {
    const labels = [...mcp.keys()].slice(0, 3).join(", ");
    const total = [...mcp.values()].reduce((sum, n) => sum + n, 0);
    const times = total > 1 ? ` ${noun(total, "time")}` : "";
    parts.push(`${live ? "calling" : "called"} ${style.bold(labels)}${times}`);
  }

  const runningAgents = live
    ? view.running.filter((call) => call.folded !== false && kindOf(call.name) === "agent")
    : [];
  if (runningAgents.length === 1 && runningAgents[0].label) {
    const completedAgents = view.calls.filter(
      (call) => call.folded !== false && kindOf(call.name) === "agent",
    ).length;
    if (completedAgents > 0) parts.push(`ran ${noun(completedAgents, "agent")}`);
    parts.push(`running agent · ${runningAgents[0].label}`);
  } else {
    add("agent", "ran", "running", "agent");
  }
  add("other", "called", "calling", "tool");
  add("bash", "ran", "running", "shell command");

  return parts;
}

export type SummaryOptions = {
  live: boolean;
  expanded: boolean;
  style: Style;
  /** e.g. "ctrl+o to expand"; omitted while expanded. */
  hint?: string;
};

/** The first line of a fold, e.g. `⏺ Thought for 4s, read 2 files`. */
export function formatSummaryLine(view: SegmentView, options: SummaryOptions): string | undefined {
  if (view.summary) return view.summary;
  const { style } = options;
  const leading = formatThinking(view, options.live, style);
  const parts = summaryParts(view, options.live, style);
  if (!leading && parts.length === 0) return undefined;

  const dimmed = parts.map((part) => style.fg("dim", part));
  let body = leading ? [leading, ...dimmed].join(", ") : dimmed.join(", ");
  if (options.live) body += "…";

  const failed = view.calls.filter((call) => call.error && call.folded !== false).length;
  const failure = failed > 0 ? style.fg("error", `, ${failed} failed`) : "";
  const hint = options.expanded || !options.hint ? "" : ` (${options.hint})`;
  const marker = parts.length === 0 ? style.fg("dim", "∴") : style.fg("success", BULLET);

  return `${marker} ${body}${failure}${style.fg("dim", hint)}`;
}

/** Expanded fold: thinking previews, then one call + result preview per tool. */
export function formatExpandedLines(view: SegmentView, style: Style): string[] {
  const lines: string[] = [];

  for (const thought of view.thoughts) {
    lines.push(`  ${style.fg("dim", style.italic(thought))}`);
  }

  for (const call of view.calls.filter((item) => item.folded !== false)) {
    const label = call.label ? style.fg("muted", `(${call.label})`) : "";
    lines.push(`  ${style.fg("success", BULLET)} ${style.bold(displayName(call.name))}${label}`);
    const ms = typeof call.ms === "number" ? ` in ${formatDuration(call.ms)}` : "";
    const text = call.error ? `failed${ms}` : `${call.preview || "done"}${ms}`;
    lines.push(
      `    ${style.fg("dim", "⎿  ")}${call.error ? style.fg("error", text) : style.fg("dim", text)}`,
    );
  }

  for (const call of view.running.filter((item) => item.folded !== false)) {
    const label = call.label ? style.fg("muted", `(${call.label})`) : "";
    lines.push(`  ${style.fg("success", BULLET)} ${style.bold(displayName(call.name))}${label}`);
    lines.push(`    ${style.fg("dim", "⎿  ")}${style.fg("dim", "running…")}`);
  }

  return lines;
}

/** `⏺ Update(src/auth.ts)` */
export function formatToolCall(name: string, label: string, cwd: string, style: Style): string {
  const short = shortLabel(name, label, cwd);
  const suffix = short ? style.fg("muted", `(${short})`) : "";
  return `${style.fg("success", BULLET)} ${style.bold(displayName(name))}${suffix}`;
}

export type ToolResultView = {
  name: string;
  result: any;
  args: any;
  isError: boolean;
  isPartial: boolean;
  expanded: boolean;
  durationMs?: number;
  style: Style;
  cwd: string;
};

const CONTINUATION = "     ";

function colorDiffLine(line: string, style: Style): string {
  if (line.startsWith("+")) return style.fg("success", line);
  if (line.startsWith("-")) return style.fg("error", line);
  if (line.startsWith("@@")) return style.fg("accent", line);
  return style.fg("dim", line);
}

function previewLines(text: string, limit: number): string[] {
  return text
    .split("\n")
    .map((line) => cleanLine(line))
    .filter(Boolean)
    .slice(0, limit);
}

/** Compact result row under a tool call, e.g. `⎿ Updated src/auth.ts (+5 -2)`. */
export function formatToolResult(view: ToolResultView): string[] {
  const { style } = view;
  const prefix = `  ${style.fg("dim", "⎿  ")}`;

  if (view.isPartial) return [`${prefix}${style.fg("dim", "running…")}`];

  if (view.isError) {
    const text = previewLines(resultText(view.result), 1)[0] ?? "failed";
    return [`${prefix}${style.fg("error", text)}`];
  }

  const details = view.result?.details;

  if (view.name === "edit" && details?.diff) {
    const diffLines = String(details.diff).split("\n");
    const added = diffLines.filter(
      (line) => line.startsWith("+") && !line.startsWith("+++"),
    ).length;
    const removed = diffLines.filter(
      (line) => line.startsWith("-") && !line.startsWith("---"),
    ).length;
    const path = shortLabel("edit", String(view.args?.path ?? view.args?.file_path ?? ""), view.cwd);
    const summary = `Updated ${path || "file"} (+${added} -${removed})`;
    if (!view.expanded) return [`${prefix}${style.fg("dim", summary)}`];

    const shown = diffLines.slice(0, 40);
    const out = [
      `${prefix}${style.fg("dim", summary)}`,
      ...shown.map((line) => `${CONTINUATION}${colorDiffLine(line, style)}`),
    ];
    if (diffLines.length > shown.length) {
      out.push(`${CONTINUATION}${style.fg("dim", `… ${diffLines.length - shown.length} more lines`)}`);
    }
    return out;
  }

  if (view.name === "write") {
    const content = String(view.args?.content ?? "");
    const count = content ? content.split("\n").length : 0;
    const path = shortLabel("write", String(view.args?.path ?? view.args?.file_path ?? ""), view.cwd);
    const summary = `Wrote ${count} line${count === 1 ? "" : "s"} to ${path || "file"}`;
    if (!view.expanded) return [`${prefix}${style.fg("dim", summary)}`];

    const shown = content.split("\n").slice(0, 20);
    const out = [
      `${prefix}${style.fg("dim", summary)}`,
      ...shown.map((line) => `${CONTINUATION}${style.fg("dim", cleanLine(line))}`),
    ];
    if (content.split("\n").length > shown.length) {
      out.push(`${CONTINUATION}${style.fg("dim", "…")}`);
    }
    return out;
  }

  if (view.name === "read") {
    const text = resultText(view.result);
    const image = Array.isArray(view.result?.content)
      ? view.result.content.some((block: any) => block?.type === "image")
      : false;
    const count = text ? text.split("\n").filter((line) => line.trim()).length : 0;
    const summary = image
      ? "Read image"
      : count > 0
        ? `Read ${count} line${count === 1 ? "" : "s"}`
        : "Read";
    if (!view.expanded) return [`${prefix}${style.fg("dim", summary)}`];

    const shown = previewLines(text, 15);
    return [
      `${prefix}${style.fg("dim", summary)}`,
      ...shown.map((line) => `${CONTINUATION}${style.fg("dim", line)}`),
    ];
  }

  if (view.name === "ls") {
    const count = resultText(view.result)
      .split("\n")
      .filter((line) => line.trim()).length;
    const summary = `Listed ${count} entr${count === 1 ? "y" : "ies"}`;
    if (!view.expanded) return [`${prefix}${style.fg("dim", summary)}`];
    const shown = previewLines(resultText(view.result), 15);
    return [
      `${prefix}${style.fg("dim", summary)}`,
      ...shown.map((line) => `${CONTINUATION}${style.fg("dim", line)}`),
    ];
  }

  const duration =
    typeof view.durationMs === "number" && view.durationMs > 0
      ? ` (${formatDuration(view.durationMs)})`
      : "";

  const lines = previewLines(resultText(view.result), view.expanded ? 15 : 1);
  if (lines.length === 0) return [`${prefix}${style.fg("dim", `done${duration}`)}`];

  const out = lines.map((line, i) => {
    const clipped = line.length > 300 ? `${line.slice(0, 299)}…` : line;
    return i === 0
      ? `${prefix}${style.fg("dim", clipped)}`
      : `${CONTINUATION}${style.fg("dim", clipped)}`;
  });

  if (!view.expanded) {
    const total = resultText(view.result)
      .split("\n")
      .filter((line) => line.trim()).length;
    if (total > 1) out[0] += style.fg("dim", ` (+${total - 1} more lines)`);
    if (duration) out[0] += style.fg("dim", duration);
  }
  return out;
}

/** `✻ Worked for 18s` / `✻ Interrupted after 3s` */
export function formatDurationLine(durationMs: number, aborted: boolean, style: Style): string {
  const text = aborted
    ? `Interrupted after ${formatDuration(durationMs)}`
    : `Worked for ${formatDuration(durationMs)}`;
  return `${style.fg("accent", "✻")} ${style.fg("dim", text)}`;
}
