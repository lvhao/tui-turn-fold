/**
 * Tool catalog and pure memoized formatters for tui-turn-fold.
 */
export type FoldMode = "smart" | "compact" | "off";
export type Kind = "edit" | "search" | "read" | "list" | "mcp" | "agent" | "other" | "bash";
export type RunningTool = { name: string; label: string; folded?: boolean };
export type Call = RunningTool & { ms?: number; error?: boolean; preview?: string };
export type TurnStats = { updated: number; commands: number; read: number; searches: number; listed: number; failed: number };
export type SegmentView = {
  calls: Call[]; thoughts: string[]; thinkingMs: number; durationMs: number;
  live: boolean; thinkingActive: boolean; thinkingSegmentMs: number; running: RunningTool[]; summary?: string;
};
export interface Style { fg(color: string, text: string): string; bold(text: string): string; italic(text: string): string }
export type SummaryOptions = { live: boolean; expanded: boolean; style: Style; hint?: string };
export type ToolResultView = {
  name: string; result: any; args: any; isError: boolean; isPartial: boolean;
  expanded: boolean; durationMs?: number; style: Style; cwd: string;
};

export const BULLET = process.platform === "darwin" ? "⏺" : "●";

const PATH_KEYS = ["path", "file_path"];
const AGENT_KEYS = ["description", "task", "agent"];
const MCP_KEYS = ["query", "prompt", "url", "path", "id"];
// [kind, displayName, labelArgKeys, maxLabelChars?]
const TOOLS: Record<string, [Kind, string, string[], number?]> = {
  read: ["read", "Read", PATH_KEYS], ls: ["list", "LS", ["path"]],
  grep: ["search", "Grep", ["pattern"], 120], find: ["search", "Find", ["pattern"], 120],
  edit: ["edit", "Update", PATH_KEYS], write: ["edit", "Write", PATH_KEYS], apply_patch: ["edit", "Patch", PATH_KEYS],
  bash: ["bash", "Bash", ["command"], 200], subagent: ["agent", "Agent", AGENT_KEYS], task: ["agent", "Agent", AGENT_KEYS],
  web_search: ["other", "WebSearch", ["query"], 120], fetch_content: ["other", "WebFetch", ["url"], 200],
};
// [statusVerb, liveFoldVerb, pastFoldVerb, ledgerStatKey?]
const KIND_META: Record<Kind, [string, string, string, (keyof TurnStats)?]> = {
  edit: ["Updating", "editing", "edited", "updated"], search: ["Searching for", "searching for", "searched for", "searches"],
  read: ["Reading", "reading", "read", "read"], list: ["Listing", "listing", "listed", "listed"],
  bash: ["Running", "running", "ran", "commands"], agent: ["Running agent", "running", "ran"],
  mcp: ["Calling", "", ""], other: ["Calling", "calling", "called"],
};
const CAT_ORDER: [Kind, string, string?][] = [["edit", "file"], ["search", "pattern"], ["read", "file"], ["list", "directory", "directories"]];
const STAT_SPECS: [keyof TurnStats, (n: number) => string, string][] = [
  ["updated", (n) => `${qty(n, "file")} updated`, "dim"], ["commands", (n) => qty(n, "command"), "dim"],
  ["failed", (n) => `${n} failed`, "error"], ["read", (n) => `${qty(n, "file")} read`, "dim"],
  ["searches", (n) => qty(n, "search", "searches"), "dim"],
];
const ANSI = new RegExp("\\x1b\\[[0-9;?]*[ -/]*[@-~]", "g");
const PAD = "     ";
const qty = (n: number, one: string, many = `${one}s`, fmt: (s: string) => string = (s) => s): string =>
  `${fmt(String(n))} ${n === 1 ? one : many}`;

export const kindOf = (name: string): Kind => TOOLS[name]?.[0] ?? (name.startsWith("mcp__") ? "mcp" : "other");
export const isReadOnlyTool = (name: string): boolean => { const k = kindOf(name); return k === "read" || k === "search" || k === "list"; };
export const isKnownTool = (name: string): boolean => name in TOOLS || name.startsWith("mcp__");
export const shouldSummarize = (name: string, mode: FoldMode): boolean => mode === "compact" || (mode === "smart" && isReadOnlyTool(name));
export const presentVerb = (name: string): string => (name === "write" ? "Writing" : KIND_META[kindOf(name)][0]);
export const cleanLine = (text: string): string => text.replace(ANSI, "").replace(/[\r\n\t]+/g, " ").trim();
export const shortPath = (path: string, cwd: string): string => (path && cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);
export const shortLabel = (name: string, label: string, cwd: string): string => {
  const k = kindOf(name);
  return k === "read" || k === "edit" || k === "list" ? shortPath(label, cwd) : label;
};
export const mcpLabel = (name: string): string => {
  const p = name.split("__").filter(Boolean);
  return p.length >= 3 ? `${p[1]} · ${p.slice(2).join(" · ")}` : name;
};
export const displayName = (name: string): string =>
  name.startsWith("mcp__")
    ? mcpLabel(name)
    : TOOLS[name]?.[1] ?? name.replace(/_([a-z])/g, (_, c: string) => ` ${c.toUpperCase()}`).replace(/^./, (c) => c.toUpperCase());

export function callLabel(name: string, args: any): string {
  if (!args || typeof args !== "object") return "";
  const spec = TOOLS[name], keys = spec?.[2] ?? (name.startsWith("mcp__") ? MCP_KEYS : undefined);
  const key = keys?.find((k) => args[k] != null);
  if (key !== undefined) {
    const label = cleanLine(String(args[key])), max = spec ? spec[3] : 120;
    return max ? label.slice(0, max) : label;
  }
  return spec ? "" : cleanLine(JSON.stringify(args)).slice(0, 200);
}

export function resultText(result: any): string {
  const raw = typeof result === "string" ? result : (result?.content ?? result?.output ?? result?.stdout ?? "");
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.map((b: any) => (typeof b === "string" ? b : (b?.text ?? b?.content ?? ""))).filter(Boolean).join("\n");
  return raw && typeof raw === "object" ? String(raw.text ?? raw.content ?? "") : "";
}

function linesOf(text: string, limit = Infinity): string[] {
  const out: string[] = [];
  for (let pos = 0; pos <= text.length && out.length < limit; ) {
    const nl = text.indexOf("\n", pos);
    const line = cleanLine(text.slice(pos, nl === -1 ? text.length : nl));
    if (line) out.push(line);
    if (nl === -1) break;
    pos = nl + 1;
  }
  return out;
}

function countLines(text: string): number {
  const s = text.includes("\x1b") ? text.replace(ANSI, "") : text;
  let n = 0, has = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 10) { if (has) n++; has = false; } else if (c > 32) has = true;
  }
  return has ? n + 1 : n;
}

export function resultPreview(result: any, maxChars = 200): string {
  const line = linesOf(resultText(result), 1)[0] ?? "";
  return line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), h = Math.floor(m / 60);
  return m < 60 ? (s % 60 ? `${m}m ${s % 60}s` : `${m}m`) : (m % 60 ? `${h}h ${m % 60}m` : `${h}h`);
}

export const thinkingPhase = (ms: number): string =>
  ms < 10_000 ? "Thinking" : ms < 20_000 ? "Still thinking" : ms < 30_000 ? "Thinking more"
    : ms < 45_000 ? "Almost done thinking" : "Deep in thought";

export function turnStats(calls: readonly Call[]): TurnStats {
  const stats: TurnStats = { updated: 0, commands: 0, read: 0, searches: 0, listed: 0, failed: 0 };
  for (const c of calls) {
    const key = KIND_META[kindOf(c.name)][3];
    if (key) stats[key]++;
    if (c.error) stats.failed++;
  }
  return stats;
}

export function formatThinking(view: SegmentView, live: boolean, style: Style): string | undefined {
  if (live && view.thinkingActive) {
    const seg = view.thinkingSegmentMs ?? 0;
    return seg < 10_000
      ? style.fg("dim", `Thinking for ${style.bold(formatDuration(Math.max(1000, seg)))}`)
      : style.fg("warning", thinkingPhase(seg).toLowerCase());
  }
  if (!view.thinkingActive && view.thinkingMs <= 0 && !view.thoughts.length) return undefined;
  return style.fg("dim", `Thought for ${style.bold(formatDuration(Math.max(1000, view.thinkingMs)))}`);
}

/** One category line per count, in Claude Code's order, with live/past tense. */
export function summaryParts(view: SegmentView, live: boolean, style: Style): string[] {
  const counts: Partial<Record<Kind, number>> = {}, mcp = new Set<string>(), agents: RunningTool[] = [];
  let mcpTotal = 0;
  const scan = (list: readonly RunningTool[], active: boolean) => {
    for (const c of list) {
      if (c.folded === false) continue;
      const k = kindOf(c.name);
      counts[k] = (counts[k] ?? 0) + 1;
      if (k === "mcp") { mcp.add(mcpLabel(c.name)); mcpTotal++; }
      else if (active && k === "agent") agents.push(c);
    }
  };
  scan(view.calls, false);
  if (live) scan(view.running, true);
  const parts: string[] = [], bold = (s: string) => style.bold(s);
  const add = (k: Kind, one: string, many?: string) => {
    const n = counts[k] ?? 0;
    if (n > 0) parts.push(`${KIND_META[k][live ? 1 : 2]} ${qty(n, one, many, bold)}`);
  };
  for (const [k, one, many] of CAT_ORDER) add(k, one, many);
  if (mcpTotal > 0) {
    const names = bold([...mcp].slice(0, 3).join(", "));
    parts.push(`${live ? "calling" : "called"} ${names}${mcpTotal > 1 ? ` ${qty(mcpTotal, "time", undefined, bold)}` : ""}`);
  }
  if (live && agents.length === 1 && agents[0].label) {
    const done = (counts.agent ?? 0) - 1;
    if (done > 0) parts.push(`ran ${qty(done, "agent", undefined, bold)}`);
    parts.push(`running agent · ${agents[0].label}`);
  } else add("agent", "agent");
  add("other", "tool");
  add("bash", "shell command");
  return parts;
}

type Memo<R> = { d: unknown[]; out: R };
const summaryMemo = new WeakMap<SegmentView, Memo<string | undefined>>();
const expandedMemo = new WeakMap<SegmentView, Memo<string[]>>();
const resultMemo = new WeakMap<object, Memo<string[]>>();

function memo<K extends object, R>(cache: WeakMap<K, Memo<R>>, key: K, d: unknown[], fn: () => R): R {
  const hit = cache.get(key);
  if (hit) {
    let same = true;
    for (let i = 0; i < d.length; i++) if (d[i] !== hit.d[i]) { same = false; break; }
    if (same) return hit.out;
  }
  const out = fn();
  cache.set(key, { d, out });
  return out;
}

const viewDeps = (v: SegmentView, s: Style): unknown[] => [
  s, v.calls, v.calls.length, v.calls.at(-1), v.thoughts, v.thoughts.length, v.thoughts.at(-1),
  v.running, v.running.length, v.running.at(-1),
];

export const formatToolCall = (name: string, label: string, cwd: string, style: Style): string => {
  const short = shortLabel(name, label, cwd);
  return `${style.fg("success", BULLET)} ${style.bold(displayName(name))}${short ? style.fg("muted", `(${short})`) : ""}`;
};

export function formatSummaryLine(view: SegmentView, o: SummaryOptions): string | undefined {
  if (view.summary) return view.summary;
  const deps = [...viewDeps(view, o.style), view.thinkingMs, view.thinkingSegmentMs, view.live, view.thinkingActive, o.live, o.expanded, o.hint];
  return memo(summaryMemo, view, deps, () => {
    const leading = formatThinking(view, o.live, o.style), parts = summaryParts(view, o.live, o.style);
    if (!leading && !parts.length) return undefined;
    const body = [leading, ...parts.map((p) => o.style.fg("dim", p))].filter(Boolean).join(", ") + (o.live ? "…" : "");
    const failed = view.calls.filter((c) => c.error && c.folded !== false).length;
    const marker = parts.length ? o.style.fg("success", BULLET) : o.style.fg("dim", "∴");
    const hint = o.expanded || !o.hint ? "" : o.style.fg("dim", ` (${o.hint})`);
    return `${marker} ${body}${failed > 0 ? o.style.fg("error", `, ${failed} failed`) : ""}${hint}`;
  });
}

export function formatExpandedLines(view: SegmentView, style: Style): string[] {
  return memo(expandedMemo, view, viewDeps(view, style), () => {
    const out = view.thoughts.map((t) => `  ${style.fg("dim", style.italic(t))}`);
    for (const [list, done] of [[view.calls, true], [view.running, false]] as [readonly Call[], boolean][]) {
      for (const c of list) {
        if (c.folded === false) continue;
        out.push(`  ${formatToolCall(c.name, c.label, "", style)}`);
        const ms = done && typeof c.ms === "number" ? ` in ${formatDuration(c.ms)}` : "";
        const detail = !done ? "running…" : c.error ? `failed${ms}` : `${c.preview || "done"}${ms}`;
        out.push(`    ${style.fg("dim", "⎿  ")}${style.fg(done && c.error ? "error" : "dim", detail)}`);
      }
    }
    return out;
  });
}

const diffTone = (l: string) => (l[0] === "+" ? "success" : l[0] === "-" ? "error" : l.startsWith("@@") ? "accent" : "dim");
const row = (s: Style, text: string, tone = "dim") => `${PAD}${s.fg(tone, text)}`;
const capped = (head: string, items: string[], limit: number, render: (l: string) => string, tail: string) =>
  items.length > limit ? [head, ...items.slice(0, limit).map(render), tail] : [head, ...items.map(render)];

function editRows(v: ToolResultView, prefix: string, path: string): string[] {
  const diff = String(v.result.details.diff).split("\n");
  let adds = 0, dels = 0;
  for (const l of diff) if (l[0] === "+" && !l.startsWith("+++")) adds++; else if (l[0] === "-" && !l.startsWith("---")) dels++;
  const head = `${prefix}${v.style.fg("dim", `Updated ${path} (+${adds} -${dels})`)}`;
  return v.expanded ? capped(head, diff, 40, (l) => row(v.style, l, diffTone(l)), row(v.style, `… ${diff.length - 40} more lines`)) : [head];
}

function writeRows(v: ToolResultView, prefix: string, path: string): string[] {
  const content = String(v.args?.content ?? ""), count = content ? content.split("\n").length : 0;
  const head = `${prefix}${v.style.fg("dim", `Wrote ${qty(count, "line")} to ${path}`)}`;
  return v.expanded ? capped(head, content.split("\n"), 20, (l) => row(v.style, cleanLine(l)), row(v.style, "…")) : [head];
}

function readRows(v: ToolResultView, prefix: string): string[] {
  const text = resultText(v.result), count = countLines(text);
  const image = v.name === "read" && Array.isArray(v.result?.content) && v.result.content.some((b: any) => b?.type === "image");
  const label = v.name === "ls" ? `Listed ${qty(count, "entry", "entries")}` : image ? "Read image" : count > 0 ? `Read ${qty(count, "line")}` : "Read";
  const head = `${prefix}${v.style.fg("dim", label)}`;
  return v.expanded ? [head, ...linesOf(text, 15).map((l) => row(v.style, l))] : [head];
}
function genericRows(v: ToolResultView, prefix: string): string[] {
  const text = resultText(v.result), dur = v.durationMs && v.durationMs > 0 ? ` (${formatDuration(v.durationMs)})` : "";
  const shown = linesOf(text, v.expanded ? 15 : 1);
  if (!shown.length) return [`${prefix}${v.style.fg("dim", `done${dur}`)}`];
  const out = shown.map((l, i) => `${i ? PAD : prefix}${v.style.fg("dim", l.length > 300 ? `${l.slice(0, 299)}…` : l)}`);
  if (!v.expanded) {
    const total = countLines(text);
    if (total > 1) out[0] += v.style.fg("dim", ` (+${total - 1} more lines)`);
    if (dur) out[0] += v.style.fg("dim", dur);
  }
  return out;
}

export function formatToolResult(v: ToolResultView): string[] {
  const target: object = v.result && typeof v.result === "object" ? v.result : v;
  const pathArg = v.args?.path ?? v.args?.file_path;
  const deps = [v.name, v.isPartial, v.isError, v.expanded, v.durationMs, v.cwd, pathArg, v.args?.content, v.result?.content, v.result?.output, v.result?.stdout, v.result?.details?.diff, v.style];
  return memo(resultMemo, target, deps, () => {
    const prefix = `  ${v.style.fg("dim", "⎿  ")}`;
    if (v.isPartial) return [`${prefix}${v.style.fg("dim", "running…")}`];
    if (v.isError) return [`${prefix}${v.style.fg("error", linesOf(resultText(v.result), 1)[0] ?? "failed")}`];
    const path = shortLabel(v.name, String(pathArg ?? ""), v.cwd) || "file";
    if (v.name === "edit" && v.result?.details?.diff) return editRows(v, prefix, path);
    if (v.name === "write") return writeRows(v, prefix, path);
    if (v.name === "read" || v.name === "ls") return readRows(v, prefix);
    return genericRows(v, prefix);
  });
}

export function formatDurationLine(durationMs: number, aborted: boolean, style: Style, stats?: TurnStats, hint?: string): string {
  const head = `${style.fg("accent", "✻")} ${style.fg("dim", `${aborted ? "Interrupted after" : "Worked for"} ${formatDuration(durationMs)}`)}`;
  const parts: string[] = [];
  if (stats) for (const [k, fmt, color] of STAT_SPECS) if (stats[k] > 0 && parts.length < 3) parts.push(style.fg(color, fmt(stats[k])));
  const summary = parts.join(style.fg("dim", " · "));
  return `${head}${summary ? ` · ${summary}` : ""}${hint ? style.fg("dim", ` (${hint})`) : ""}`;
}
