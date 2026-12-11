/**
 * Tool catalog and pure memoized formatters for tui-turn-fold.
 */
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { getLanguageFromPath } from "@earendil-works/pi-coding-agent";
export type FoldMode = "smart" | "compact" | "off";
export type Kind = "edit" | "search" | "read" | "list" | "mcp" | "agent" | "other" | "bash";
/** One action on the turn's timeline: a thinking block or a tool call. */
export type ViewEvent = { type: "thought"; index: number } | { type: "call"; id: string };
export type RunningTool = { id?: string; name: string; label: string; folded?: boolean };
export type Call = RunningTool & { id?: string; ms?: number; error?: boolean; interrupted?: boolean; preview?: string; args?: any; result?: any };
export type TurnStats = { updated: number; commands: number; read: number; searches: number; listed: number; failed: number };
export type SegmentView = {
  /** Turn id: seeds the past/present verb and keeps the bar stable across reloads. */
  id?: string;
  calls: Call[]; thoughts: string[]; thinkingMs: number; durationMs: number;
  live: boolean; thinkingActive: boolean; thinkingSegmentMs: number; running: RunningTool[]; summary?: string;
  /** Chronological actions; absent on legacy views, which fall back to a grouped order. */
  events?: ViewEvent[];
  /** True once the turn has settled; the bar switches from present to past tense. */
  settled?: boolean;
  /** Settle wall-clock, for the `done 1:42 PM` tail. */
  endedAt?: number;
  aborted?: boolean;
  /** Ledger stats from a legacy duration entry, used when no calls were persisted. */
  stats?: TurnStats;
  /** Assistant message timestamps whose thinking blocks fill `thoughts` after a reload. */
  msgs?: number[];
};
export interface Style { fg(color: string, text: string): string; bold(text: string): string; italic(text: string): string }
/** Ledger stats, in Claude Code's order; the settled line carries at most three. */
const STAT_SPECS: [keyof TurnStats, (n: number) => string, string][] = [
  ["updated", (n) => `${qty(n, "file")} updated`, "dim"], ["commands", (n) => qty(n, "command"), "dim"],
  ["failed", (n) => `${n} failed`, "error"], ["read", (n) => `${qty(n, "file")} read`, "dim"],
  ["searches", (n) => qty(n, "search", "searches"), "dim"],
  ["listed", (n) => `${qty(n, "directory", "directories")} listed`, "dim"],
];
export type ToolResultView = {
  name: string; result: any; args: any; isError: boolean; isPartial: boolean;
  expanded: boolean; durationMs?: number; style: Style; cwd: string; expandHint?: string;
};

export const BULLET = process.platform === "darwin" ? "⏺" : "●";
/** Claude Code's turn-end verbs and its rotating live verbs. */
export const PAST_VERBS = ["Baked", "Brewed", "Churned", "Cogitated", "Cooked", "Crunched", "Sautéed", "Worked"];
export const PRESENT_VERBS = ["Accomplishing", "Actioning", "Actualizing", "Architecting", "Baking", "Beaming", "Beboppin'", "Befuddling", "Billowing", "Blanching", "Bloviating", "Boogieing", "Boondoggling", "Booping", "Bootstrapping", "Brewing", "Bunning", "Burrowing", "Calculating", "Canoodling", "Caramelizing", "Cascading", "Catapulting", "Cerebrating", "Channeling", "Channelling", "Choreographing", "Churning", "Clauding", "Coalescing", "Cogitating", "Combobulating", "Composing", "Computing", "Concocting", "Considering", "Contemplating", "Cooking", "Crafting", "Creating", "Crunching", "Crystallizing", "Cultivating", "Deciphering", "Deliberating", "Determining", "Dilly-dallying", "Discombobulating", "Doing", "Doodling", "Drizzling", "Ebbing", "Effecting", "Elucidating", "Embellishing", "Enchanting", "Envisioning", "Evaporating", "Fermenting", "Fiddle-faddling", "Finagling", "Flambéing", "Flibbertigibbeting", "Flowing", "Flummoxing", "Fluttering", "Forging", "Forming", "Frolicking", "Frosting", "Gallivanting", "Galloping", "Garnishing", "Generating", "Gesticulating", "Germinating", "Gitifying", "Grooving", "Gusting", "Harmonizing", "Hashing", "Hatching", "Herding", "Honking", "Hullaballooing", "Hyperspacing", "Ideating", "Imagining", "Improvising", "Incubating", "Inferring", "Infusing", "Ionizing", "Jitterbugging", "Julienning", "Kneading", "Leavening", "Levitating", "Lollygagging", "Manifesting", "Marinating", "Meandering", "Metamorphosing", "Misting", "Moonwalking", "Moseying", "Mulling", "Mustering", "Musing", "Nebulizing", "Nesting", "Newspapering", "Noodling", "Nucleating", "Orbiting", "Orchestrating", "Osmosing", "Perambulating", "Percolating", "Perusing", "Philosophising", "Photosynthesizing", "Pollinating", "Pondering", "Pontificating", "Pouncing", "Precipitating", "Prestidigitating", "Processing", "Proofing", "Propagating", "Puttering", "Puzzling", "Quantumizing", "Razzle-dazzling", "Razzmatazzing", "Recombobulating", "Reticulating", "Roosting", "Ruminating", "Sautéing", "Scampering", "Schlepping", "Scurrying", "Seasoning", "Shenaniganing", "Shimmying", "Simmering", "Skedaddling", "Sketching", "Slithering", "Smooshing", "Sock-hopping", "Spelunking", "Spinning", "Sprouting", "Stewing", "Sublimating", "Swirling", "Swooping", "Symbioting", "Synthesizing", "Tempering", "Thinking", "Thundering", "Tinkering", "Tomfoolering", "Topsy-turvy", "Transfiguring", "Transmuting", "Twisting", "Undulating", "Unfurling", "Unravelling", "Vibing", "Waddling", "Wandering", "Warping", "Whatchamacalliting", "Whirlpooling", "Whirring", "Whisking", "Wibbling", "Working", "Wrangling", "Zesting", "Zigzagging"];
const pickBySeed = (list: readonly string[], seed: string): string => {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return list[hash % list.length];
};
export const pastVerbFor = (seed: string): string => pickBySeed(PAST_VERBS, seed);
export const presentVerbFor = (seed: string): string => pickBySeed(PRESENT_VERBS, seed);

const PATH_KEYS = ["path", "file_path"];
const AGENT_KEYS = ["description", "task", "agent"];
const MCP_KEYS = ["query", "prompt", "url", "path", "id"];
// [kind, displayName, labelArgKeys, maxLabelChars?]
const TOOLS: Record<string, [Kind, string, string[], number?]> = {
  read: ["read", "Read", PATH_KEYS], ls: ["list", "LS", ["path"]],
  // Claude Code's userFacingName: Grep and Glob both render as `Search`.
  grep: ["search", "Search", ["pattern"], 120], find: ["search", "Search", ["pattern"], 120],
  edit: ["edit", "Update", PATH_KEYS], write: ["edit", "Write", PATH_KEYS], apply_patch: ["edit", "Patch", PATH_KEYS],
  bash: ["bash", "Bash", ["command"], 200], subagent: ["agent", "Agent", AGENT_KEYS], task: ["agent", "Agent", AGENT_KEYS],
  web_search: ["other", "Web Search", ["query"], 120], fetch_content: ["other", "Fetch", ["url"], 200],
};
// [statusVerb, liveFoldVerb, pastFoldVerb, ledgerStatKey?]
const KIND_META: Record<Kind, [string, string, string, (keyof TurnStats)?]> = {
  edit: ["Updating", "editing", "edited", "updated"], search: ["Searching for", "searching for", "searched for", "searches"],
  read: ["Reading", "reading", "read", "read"], list: ["Listing", "listing", "listed", "listed"],
  bash: ["Running", "running", "ran", "commands"], agent: ["Running agent", "running", "ran"],
  mcp: ["Calling", "", ""], other: ["Calling", "calling", "called"],
};
const CAT_ORDER: [Kind, string, string?][] = [["edit", "file"], ["search", "pattern"], ["read", "file"], ["list", "directory", "directories"]];
// CSI colors/cursor moves plus OSC 8 hyperlinks, so model text cannot drive the terminal.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const PAD = "     ";
/** Claude Code's result marker, indented under a `⏺` row. */
const foldPrefix = (s: Style): string => `  ${s.fg("dim", "⎿ \u00a0")}`;
/** The expanded ledger's tool column: aligned names, a two-space gutter, then the argument. */
const TAG_MIN = 4, TAG_MAX = 10;
/** `Thinking ×12` is the widest thought tag. */
const THOUGHT_TAG = 12;
/** Where an action row's disclosure caret goes; the entry swaps it for ▸/▾ or a blank. */
export const CARET_SLOT = "\u0001";
/** Shell labels longer than this move their command into the row's detail. */
const BASH_PREVIEW = 64;
/** Details hang from the same column as the action bullet, so the eye can follow one step. */
const detailSpine = (s: Style): string => `  ${s.fg("dim", "│ ")}`;
const tagCell = (name: string, width: number, s: Style): string => {
  const label = displayName(name);
  const text = visibleWidth(label) > width ? truncateToWidth(label, width, "…") : label;
  return `${s.bold(text)}${" ".repeat(Math.max(0, width - visibleWidth(text)))}`;
};
/** Strip the compact row's `⎿` gutter so detail can hang from the ledger spine instead. */
const stripFoldGutter = (line: string): string => {
  const clean = cleanLine(line);
  return clean.startsWith("⎿") ? clean.slice(1).trimStart() : clean;
};
const ledgerDetail = (line: string, s: Style): string => `${detailSpine(s)}${stripFoldGutter(line)}`;
const qty = (n: number, one: string, many = `${one}s`, fmt: (s: string) => string = (s) => s): string =>
  `${fmt(String(n))} ${n === 1 ? one : many}`;

export const kindOf = (name: string): Kind => TOOLS[name]?.[0] ?? (name.startsWith("mcp__") ? "mcp" : "other");
export const isReadOnlyTool = (name: string): boolean => { const k = kindOf(name); return k === "read" || k === "search" || k === "list"; };
export const isKnownTool = (name: string): boolean => name in TOOLS || name.startsWith("mcp__");
/** True for calls the fold covers; `folded: false` keeps that row in the transcript. */
export const isFolded = (call: { folded?: boolean }): boolean => call.folded !== false;
/** Claude Code folds bash next to the read-only tools and keeps edits as rows. */
export const shouldSummarize = (name: string, mode: FoldMode): boolean =>
  mode === "compact" || (mode === "smart" && (isReadOnlyTool(name) || kindOf(name) === "bash"));
export const cleanLine = (text: string): string => text.replace(ANSI, "").replace(/[\r\n\t]+/g, " ").trim();
export const shortPath = (path: string, cwd: string): string => (path && cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);
const CD_PREFIX = /^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&\s*/;
/** A shell label leads with its command, not with the cwd the session already shows. */
const shellLabel = (label: string, cwd: string): string => {
  const cd = CD_PREFIX.exec(label);
  if (!cd) return label;
  const dir = cd[1] ?? cd[2] ?? cd[3];
  return dir === cwd || dir === `${cwd}/` ? label.slice(cd[0].length) : label;
};
/** First command of a chain, clipped at a word; the full line is kept for the row's detail. */
function bashPreview(label: string): { text: string; clipped: boolean } {
  const chain = label.indexOf("&&");
  const head = (chain >= 0 ? label.slice(0, chain) : label).trimEnd();
  const clipped = visibleWidth(head) > BASH_PREVIEW ? truncateToWidth(head, BASH_PREVIEW, "…") : head;
  const text = chain >= 0 && !clipped.endsWith("…") ? `${clipped} …` : clipped;
  return { text, clipped: chain >= 0 || text !== label };
}
export const shortLabel = (name: string, label: string, cwd: string): string => {
  const k = kindOf(name);
  if (k === "read" || k === "edit" || k === "list") return shortPath(label, cwd);
  return k === "bash" ? shellLabel(label, cwd) : label;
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


/** A leading `⏺` must not become part of the first Markdown block, or the block stops rendering. */
export function startsBlock(markdown: string): boolean {
  const first = markdown.split("\n").find((line) => line.trim() !== "") ?? "";
  if (/^( {4}|\t)/.test(first)) return true; // indented code
  const head = first.trimStart();
  return /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~|\||<|!\[|`|~|-{3,}|\*{3,}|_{3,})/.test(head);
}

export function turnStats(calls: readonly Call[]): TurnStats {
  const stats: TurnStats = { updated: 0, commands: 0, read: 0, searches: 0, listed: 0, failed: 0 };
  for (const c of calls) {
    const key = KIND_META[kindOf(c.name)][3];
    if (key) stats[key]++;
    if (c.error) stats.failed++;
  }
  return stats;
}

export function formatThinking(view: SegmentView, style: Style): string | undefined {
  if (view.thinkingMs <= 0 && !view.thoughts.length) return undefined;
  return `Thought for ${style.bold(formatDuration(Math.max(1000, view.thinkingMs)))}`;
}

/** A single call is named by what it touched, not by a count of one. */
const SINGLE_VERB: Record<Kind, [string, string]> = {
  read: ["Read", "Reading"], search: ["Searched", "Searching"], list: ["Listed", "Listing"],
  edit: ["Updated", "Updating"], bash: ["Ran", "Running"], agent: ["Ran agent", "Running agent"],
  mcp: ["Called", "Calling"], other: ["Called", "Calling"],
};

/** One category line per count, in Claude Code's order, with live/past tense. */
export function summaryParts(view: SegmentView, live: boolean, style: Style): string[] {
  const folded = [...view.calls, ...(live ? view.running : [])].filter(isFolded);
  if (folded.length === 1 && folded[0].label) {
    const call = folded[0] as Call;
    const verb = SINGLE_VERB[kindOf(call.name)][live ? 1 : 0];
    return [`${call.error && !live ? "tried to " : ""}${call.error && !live ? verb.toLowerCase() : verb} ${call.label}`];
  }
  const counts: Partial<Record<Kind, number>> = {}, mcp = new Set<string>(), agents: RunningTool[] = [];
  let mcpTotal = 0;
  const scan = (list: readonly RunningTool[]) => {
    for (const c of list) {
      if (!isFolded(c)) continue;
      const k = kindOf(c.name);
      counts[k] = (counts[k] ?? 0) + 1;
      if (k === "mcp") { mcp.add(mcpLabel(c.name)); mcpTotal++; }
      else if (live && k === "agent") agents.push(c);
    }
  };
  scan(view.calls);
  if (live) scan(view.running);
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

const clipThought = (text: string): string =>
  text.length > MAX_THOUGHT_CHARS ? `${text.slice(0, MAX_THOUGHT_CHARS - 1)}…` : text;

/** Only the first line feeds the row label; a streaming tail must not rebuild every row. */
const thoughtHead = (thought: string): string => clipThought(cleanLine(thought.split(/\r?\n/, 1)[0] ?? "")) || "Thought";
const thoughtKey = (thoughts: readonly string[]): string =>
  thoughts.slice(-MAX_THOUGHTS).map(thoughtHead).join("\u0000");
/** Streaming thoughts gain detail lines without changing their first line or count. */
const thoughtDetailKey = (thoughts: readonly string[]): number =>
  thoughts.filter((t) => t.includes("\n")).length;

/** `view()` rebuilds running rows every frame, so compare what the ledger actually shows. */
const runningKey = (running: readonly RunningTool[]): string =>
  running.filter(isFolded).map((t) => `${t.name}\u0000${t.label}\u0000${t.folded === false ? 0 : 1}`).join("\u0001");

const rowDeps = (v: SegmentView, s: Style, cwd: string): unknown[] => [
  s, cwd, v.thinkingActive, v.stats,
  v.calls, v.calls.length, v.calls.at(-1),
  v.thoughts.length, thoughtKey(v.thoughts), thoughtDetailKey(v.thoughts), runningKey(v.running), v.events,
];

export const formatToolCall = (name: string, label: string, cwd: string, style: Style, failed = false): string => {
  const short = shortLabel(name, label, cwd);
  return `${style.fg(failed ? "error" : "success", BULLET)} ${style.bold(displayName(name))}${short ? `(${short})` : ""}`;
};

const DOT = " · ";

/**
 * One bar per turn: present tense while it runs, past tense once it settles.
 * The same line carries the tool ledger, so there is no separate summary row.
 */
const barMemo = new WeakMap<object, Memo<string | undefined>>();

const barDeps = (v: SegmentView, s: Style, caret: string): unknown[] => {
  const live = v.settled !== true;
  return [
    s, v.id, v.summary, v.settled, v.aborted, v.endedAt, v.stats,
    // Settled bars never change again; live bars only need a rebuild when a whole second passes.
    live ? formatDuration(Math.max(1000, v.durationMs)) : v.durationMs,
    v.thinkingMs > 0 || v.thoughts.length > 0,
    live ? formatDuration(Math.max(1000, v.thinkingMs)) : v.thinkingMs,
    v.calls, v.calls.length, v.calls.at(-1), v.thoughts.length, runningKey(v.running), caret,
    live ? formatClock(Date.now()) : undefined,
  ];
};

export function formatTurnLine(view: SegmentView, style: Style, caret = ""): string | undefined {
  return memo(barMemo, view, barDeps(view, style, caret), () => buildTurnLine(view, style, caret));
}

function buildTurnLine(view: SegmentView, style: Style, caret: string): string | undefined {
  if (view.summary) return caret ? `${view.summary} ${caret}` : view.summary;
  const live = view.settled !== true;
  const id = view.id ?? String(view.durationMs);
  const dur = formatDuration(Math.max(live ? 1000 : 0, view.durationMs));
  const dim = (text: string) => style.fg("dim", text);
  const failed = view.calls.filter((c) => c.error && isFolded(c)).length;
  const parts: string[] = [];
  if (!live) {
    const thought = formatThinking(view, style);
    if (thought) parts.push(thought);
  }
  // A live turn is a stopwatch plus a command tally, like Orca's execution header.
  let counts = live
    ? (() => { const n = [...view.calls, ...view.running].filter(isFolded).length; return n ? [qty(n, "command", undefined, style.bold)] : []; })()
    : summaryParts(view, live, style);
  if (!counts.length && view.stats) {
    counts = STAT_SPECS.filter(([k]) => view.stats![k] > 0).slice(0, 3).map(([k, fmt]) => fmt(view.stats![k]));
  }
  if (!parts.length && counts.length) counts = [counts[0][0].toUpperCase() + counts[0].slice(1), ...counts.slice(1)];
  parts.push(...counts.slice(0, Math.max(0, 3 - parts.length)));
  const head = live
    ? `${style.fg("accent", "✻")} ${style.bold(style.fg("accent", `Working ${dur}`))}`
    : view.aborted
      ? `${dim("∷")} ${dim(`Interrupted after ${dur}`)}`
      : `${dim("✻")} ${dim(`${pastVerbFor(id)} for ${dur}`)}`;
  // The disclosure caret belongs to the status label, not to a distant right-hand column.
  let line = caret ? `${head} ${caret}` : head;
  const body = parts.join(" · ");
  if (body) line += DOT + dim(body);
  if (failed) line += DOT + style.fg("error", `${failed} failed`);
  if (live) line += DOT + dim(formatClock(Date.now()));
  else if (!view.aborted && view.endedAt !== undefined) line += DOT + dim(`done ${formatClock(view.endedAt)}`);
  return line;
}

function expandedCallRows(c: Call, done: boolean, style: Style, cwd: string): string[] {
  const out = [`  ${formatToolCall(c.name, c.label, cwd, style, Boolean(c.error || c.interrupted))}`];
  if (!done) {
    out.push(`  ${foldPrefix(style)}${style.fg("dim", "running…")}`);
  } else if (c.result !== undefined) {
    const rows = formatToolResult({
      name: c.name, result: c.result, args: c.args ?? { path: c.label }, isError: Boolean(c.error),
      isPartial: false, expanded: true, durationMs: c.ms, style, cwd,
    });
    for (const r of rows) out.push(`  ${r}`);
  } else {
    const ms = typeof c.ms === "number" ? ` in ${formatDuration(c.ms)}` : "";
    if (c.error) {
      // The meta column already says `failed`; detail only repeats the preview when there is one.
      if (c.preview) out.push(`  ${foldPrefix(style)}${style.fg("error", c.preview)}`);
    } else {
      out.push(`  ${foldPrefix(style)}${style.fg("dim", `${c.preview || "done"}${ms}`)}`);
    }
  }
  return out;
}

/**
 * Compose one ledger row: the label on the left, an optional scan column and arrow at the right.
 * The result is exactly `width` visible columns; narrow widths drop the arrow or degrade the
 * scan column to a one-cell state symbol instead of pushing the label out of the row.
 */
export function layoutRow(text: string, meta: string | undefined, arrow: string | undefined, width: number): string {
  const w = Math.max(1, width);
  const arrowText = w > 1 ? arrow ?? "" : "";
  const arrowW = visibleWidth(arrowText);
  let scan = meta;
  let scanW = meta ? visibleWidth(meta) : 0;
  // Keep the full scan column only when the label still gets a readable share of the row.
  let showScan = Boolean(meta && w > scanW + arrowW + 4);
  const state = meta ? stripTerminalSequences(meta) : "";
  const symbol = state === "failed" ? "✗" : state === "running…" ? "…" : state === "interrupted" ? "∅" : "";
  if (!showScan && symbol) {
    const sgr = meta!.match(/^(\u001b\[[0-9;]*m)/)?.[1] ?? "";
    scan = `${sgr}${symbol}${sgr ? "\u001b[0m" : ""}`;
    scanW = 1;
    // One cell for the symbol, one gap before the arrow, one column for the label.
    showScan = w - scanW - (arrowText ? 1 : 0) - arrowW >= 1;
  }
  if (!showScan) { scan = ""; scanW = 0; }
  // The scan column and the arrow are separated by exactly one cell, like the README example;
  // a row without a scan column still keeps one cell of air before its caret.
  const gap = arrowText ? 1 : 0;
  // Zero columns are allowed when the caret itself fills the row (width 2); `truncateToWidth`
  // then returns an empty string instead of an ellipsis that would overflow the line.
  const base = truncateToWidth(text, Math.max(0, w - scanW - gap - arrowW), "…");
  const pad = Math.max(0, w - visibleWidth(base) - scanW - gap - arrowW);
  return `${base}${" ".repeat(pad)}${scan}${" ".repeat(gap)}${arrowText}`;
}

export interface RichDetail {
  /** Markdown source, including fenced code or diff blocks. */
  markdown: string;
  /** How the source was rendered; useful for tests and future view options. */
  source: "diff" | "code" | "markdown";
}
export interface ActionRow {
  /**
   * Stable identity for the interaction state: a tool call id, or a thought's index in the
   * turn. Row positions move as calls stream in, so detail must never key off position.
   */
  key: string;
  /** One line per action; the right-hand arrow opens its detail. */
  label: string;
  /** Scan column: how long the action took, or why it could not finish. */
  meta?: string;
  /** Whether there is anything to open; lets the entry draw the arrow without building detail. */
  hasDetail: boolean;
  /** Detail lines, built on first read; empty when the row has nothing to open. */
  readonly detail: string[];
  /** Rich tool result, built on first read; absent for thoughts. */
  readonly richDetail?: RichDetail;
  /** Glyph for the caret slot when the row has nothing to open (a thought keeps its `✻`). */
  idle?: string;
  /** A thought keeps its `✻` while closed and only shows `▾` when open, so a long timeline is not a wall of carets. */
  idleOnly?: boolean;
  /** Colour of the caret when the row opens: green/red for tool status, dim for thoughts. */
  tone?: string;
  /** Whether a rich result exists, without building it. */
  hasRich: boolean;
}

const actionMemo = new WeakMap<object, Memo<ActionRow[]>>();
const callDetailMemo = new WeakMap<object, Memo<string[]>>();

/**
 * A row whose detail is built on first read. Keeping the getter means callers still see an
 * array, while a collapsed ledger never pays for tool output nobody asked to see.
 */
function actionRow(
  key: string, label: string, meta: string | undefined, build?: () => string[], cache = true,
  buildRich?: () => RichDetail | undefined,
): ActionRow {
  const row = { key, label, meta, hasDetail: build !== undefined, hasRich: buildRich !== undefined } as ActionRow;
  let cached: string[] | undefined;
  Object.defineProperty(row, "detail", {
    enumerable: true,
    get: () => {
      if (!build) return [];
      if (cache && cached) return cached;
      const out = build();
      if (cache) cached = out;
      return out;
    },
  });
  let rich: RichDetail | undefined;
  Object.defineProperty(row, "richDetail", {
    enumerable: true,
    get: () => (buildRich ? (rich ??= buildRich()) : undefined),
  });
  return row;
}

/** The detail panel hangs under the tag column, past the bullet and caret slots. */
const boxRail = (s: Style): string => `      ${s.fg("dim", "│ ")}`;
const MAX_DETAIL_LINES = 5;

/**
 * Tool detail is a fixed panel: a green `$ command` line, then the output, five lines in total.
 * Anything beyond that is summarized as `… N more lines`; errors colour only the error lines.
 * Tool output is immutable once a call settles, so identity-keyed reuse is safe.
 */
const callDetail = (c: Call, style: Style, cwd: string): string[] =>
  memo(callDetailMemo, c, [c.ms, c.error, c.interrupted, c.preview, c.args, c.result, c.label, style, cwd], () => {
    const rail = boxRail(style);
    const bash = kindOf(c.name) === "bash";
    const head = bash ? [`${rail}${style.fg("success", "$ ")}${style.fg("success", cleanLine(shortLabel(c.name, c.label, cwd)))}`] : [];
    const raw = c.name === "write" && typeof c.args?.content === "string"
      ? stripTerminalSequences(c.args.content)
      : c.result !== undefined ? richText(c.result) : c.preview ?? "";
    const body = raw.replace(/\s+$/, "").split(/\r?\n/).map((l) => (l.length > 300 ? `${l.slice(0, 299)}…` : l));
    const hasBody = raw.trim() !== "";
    const room = Math.max(0, MAX_DETAIL_LINES - head.length);
    const shown = hasBody ? body.slice(0, room) : [];
    const tone = (l: string): string => (c.error && /fatal|error|fail|denied|not found|cannot|can't|couldn't/i.test(l) ? style.fg("error", l) : l);
    const out = [...head, ...shown.map((l) => `${rail}${tone(l)}`)];
    if (hasBody && body.length > room) out.push(`${rail}${style.fg("warning", `… ${body.length - room} more lines`)}`);
    return out;
  });

/** A live thought keeps streaming, so its detail is rebuilt on each read and stays current. */
function thoughtDetail(thoughts: readonly string[], index: number, style: Style): string[] {
  const raw = (thoughts[index] ?? "").split(/\r?\n/);
  // The label already shows the first line; detail starts at the second and keeps the rail.
  const detail = raw.slice(1, MAX_THOUGHT_LINES).map((line) => {
    const text = cleanLine(line);
    return text ? `${boxRail(style)}${style.italic(clipThought(text))}` : "";
  });
  if (raw.length > MAX_THOUGHT_LINES) {
    detail.push(`${boxRail(style)}${style.fg("warning", `… ${raw.length - MAX_THOUGHT_LINES} more lines`)}`);
  }
  return detail;
}

/** Expanded details stop after five lines; the tail is summarized in place. */
const cappedDetail = (lines: string[], s: Style): string[] =>
  lines.length <= MAX_DETAIL_LINES
    ? lines
    : [...lines.slice(0, MAX_DETAIL_LINES), `${boxRail(s)}${s.fg("warning", `… ${lines.length - MAX_DETAIL_LINES} more lines`)}`];

const MAX_RICH_CHARS = 40_000;
const FENCE = "````";

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Pull the human-readable part out of Pi's many tool result shapes. */
function richText(value: unknown, depth = 0): string {
  if (value == null) return "";
  if (typeof value === "string") return stripTerminalSequences(value);
  if (depth > 3) return "";
  if (Array.isArray(value)) return value.map((part) => richText(part, depth + 1)).filter(Boolean).join("\n");
  const obj = asRecord(value);
  if (obj) {
    if (obj.type === "image" || obj.type === "image_url") return "";
    for (const key of ["content", "output", "stdout", "text", "message", "result"]) {
      const found = richText(obj[key], depth + 1);
      if (found) return found;
    }
  }
  const json = JSON.stringify(value, null, 2) ?? "";
  return json.length > MAX_RICH_CHARS ? `${json.slice(0, MAX_RICH_CHARS)}\n… truncated` : json;
}

/** Cheap check for a rich result; never stringify a result just to draw a row. */
function hasResultContent(value: unknown, depth = 0): boolean {
  if (value == null || depth > 3) return false;
  if (typeof value === "string") return Boolean(value.trim());
  if (Array.isArray(value)) return value.some((part) => hasResultContent(part, depth + 1));
  const obj = asRecord(value);
  if (!obj) return false;
  if (obj.type === "image" || obj.type === "image_url") return false;
  for (const key of ["content", "output", "stdout", "text", "message", "result", "diff", "patch"]) {
    if (hasResultContent(obj[key], depth + 1)) return true;
  }
  return false;
}

/** A diff can be a dedicated field or simply the whole text of a patch tool. */
function resultDiff(result: unknown, text: string): string | undefined {
  const obj = asRecord(result);
  for (const key of ["diff", "patch"]) {
    const candidate = obj?.[key] ?? asRecord(obj?.details)?.[key];
    if (typeof candidate === "string" && candidate.trim()) return stripTerminalSequences(candidate);
  }
  return /^(?:diff --git|@@ |--- |\+\+\+ )/m.test(text) ? text : undefined;
}

const MARKDOWN_HINT = /(?:^|\n)\s{0,3}(?:#{1,6}\s|[-*+]\s|>\s|\|.*\||```)/;

function fenced(lang: string, text: string): string {
  const clean = text.trimEnd();
  return `${FENCE}${lang}\n${clean}\n${FENCE}`;
}

/** Build the markdown rendered inline when a result is expanded, lazily on first open. */
export function richToolDetail(c: Call, cwd: string): RichDetail {
  // A write's result only says it succeeded; the payload is still on the call arguments.
  const raw = c.name === "write" && typeof c.args?.content === "string"
    ? stripTerminalSequences(c.args.content)
    : richText(c.result);
  const truncated = raw.length > MAX_RICH_CHARS;
  const text = truncated ? `${raw.slice(0, MAX_RICH_CHARS)}\n\n… truncated (${raw.length - MAX_RICH_CHARS} chars omitted)` : raw;
  const diff = resultDiff(c.result, text);
  const k = kindOf(c.name);
  // A chained shell command is clipped in the row; the rendered detail must lead with the full line.
  const command = k === "bash" && bashPreview(shortLabel(c.name, c.label, cwd)).clipped
    ? `$ ${stripTerminalSequences(shortLabel(c.name, c.label, cwd))}\n`
    : "";
  if (diff) return { markdown: `${command}${fenced("diff", diff)}`, source: "diff" };
  const lang = k === "bash" ? "bash"
    : k === "read" || k === "edit"
      ? getLanguageFromPath(String(c.args?.path ?? c.args?.file_path ?? c.label)) ?? "text"
      : "text";
  if ((k === "mcp" || k === "other") && MARKDOWN_HINT.test(text)) return { markdown: `${command}${text}`, source: "markdown" };
  return { markdown: `${command}${fenced(lang, text)}`, source: "code" };
}

/** Legacy views have no timeline; put reasoning before actions instead of after them. */
const fallbackEvents = (v: SegmentView): ViewEvent[] => [
  ...v.thoughts.map((_, index): ViewEvent => ({ type: "thought", index })),
  ...v.running.filter(isFolded).flatMap((t): ViewEvent[] => t.id ? [{ type: "call", id: t.id }] : []),
  ...v.calls.filter(isFolded).flatMap((c): ViewEvent[] => c.id ? [{ type: "call", id: c.id }] : []),
];

/** The expanded bar has two levels: one row per action, then that action's output on demand. */
export function formatActionRows(view: SegmentView, style: Style, cwd = ""): ActionRow[] {
  return memo(actionMemo, view, rowDeps(view, style, cwd), () => {
    const thoughts = view.thoughts;
    const start = Math.max(0, thoughts.length - MAX_THOUGHTS);
    const settled = view.settled === true;
    const shownCalls = view.calls.filter(isFolded);
    const shownRunning = view.running.filter(isFolded);
    // One aligned tag column for the whole ledger; long MCP names truncate to it.
    const tagWidth = Math.max(
      thoughts.length ? THOUGHT_TAG : 0,
      Math.min(TAG_MAX, Math.max(TAG_MIN, ...[...shownCalls, ...shownRunning].map((c) => visibleWidth(displayName(c.name))))),
    );
    const callRow = (c: Call, done: boolean, fallback: string): ActionRow => {
      const arg = shortLabel(c.name, c.label, cwd);
      const preview = kindOf(c.name) === "bash" ? bashPreview(arg) : { text: arg, clipped: false };
      const bad = Boolean(c.error || c.interrupted);
      // Bullet, caret slot (filled by the entry from the row's open state), tag, then the argument.
      const label = `  ${CARET_SLOT} ${tagCell(c.name, tagWidth, style)}${preview.text ? `  ${preview.text}` : ""}`;
      // Durations stay out of the row; only states that need attention reach the right-hand column.
      const meta = !done
        ? style.fg("dim", "running…")
        : c.interrupted
          ? style.fg("error", "interrupted")
          : c.error
            ? style.fg("error", "failed")
            : undefined;
      // A running row has nothing to open.
      const openable = done && (c.result !== undefined || !c.error || Boolean(c.preview) || preview.clipped);
      // Every live and persisted call carries its tool call id; only hand-built or pre-v3
      // calls fall back to their position, which is safe because those views are immutable.
      const key = c.id ? `call:${c.id}` : fallback;
      // One glyph per row: the caret doubles as the status mark, so no separate bullet.
      const row = actionRow(key, label, meta, openable ? () => callDetail(c, style, cwd) : undefined);
      row.tone = bad ? "error" : "success";
      row.idle = style.fg(row.tone, done ? "●" : "○");
      return row;
    };

    const rows: ActionRow[] = [];
    // Adjacent thinking blocks collapse into one timeline row; tools stay between them.
    let thinkingRun: number[] | undefined;
    const flushThinking = (): void => {
      if (!thinkingRun) return;
      const indices = thinkingRun;
      thinkingRun = undefined;
      const latest = thoughts[indices.at(-1)!] ?? "";
      // Thinking shares the tag column with tools, so its text starts where a command starts;
      // `×N` hangs off the tag. The tag is dim: thoughts recede, tool names carry the weight.
      const tag = `${style.fg("dim", "Thinking")}${indices.length > 1 ? ` ${style.fg("dim", `×${indices.length}`)}` : ""}`;
      const pad = " ".repeat(Math.max(0, tagWidth - visibleWidth(tag)));
      const label = `  ${CARET_SLOT} ${tag}${pad}  ${style.fg("dim", style.italic(thoughtHead(latest)))}`;
      const hasDetail = indices.some((i) => (thoughts[i] ?? "").includes("\n"));
      const thought = actionRow(
        `thought:${indices[0]}`,
        label,
        undefined,
        hasDetail ? () => cappedDetail(indices.flatMap((i) => thoughtDetail(thoughts, i, style)), style) : undefined,
        settled,
      );
      thought.tone = "dim";
      thought.idle = style.fg("dim", "✻");
      thought.idleOnly = true;
      rows.push(thought);
    };

    const callsById = new Map(shownCalls.filter((c) => c.id).map((c) => [c.id!, c]));
    const runningById = new Map(shownRunning.filter((c) => c.id).map((c) => [c.id!, c as Call]));
    const seen = new Set<string>();
    for (const event of view.events ?? fallbackEvents(view)) {
      if (event.type === "thought") {
        if (event.index < start || event.index >= thoughts.length) continue;
        if (thinkingRun) thinkingRun.push(event.index); else thinkingRun = [event.index];
        continue;
      }
      flushThinking();
      const call = callsById.get(event.id);
      if (call) { rows.push(callRow(call, true, `call:${event.id}`)); seen.add(event.id); continue; }
      const running = runningById.get(event.id);
      if (running) { rows.push(callRow(running, false, `running:${event.id}`)); seen.add(event.id); }
    }
    flushThinking();
    // Untracked calls (hand-built or pre-v3 views) still appear, after the known timeline.
    shownCalls.forEach((c, i) => { if (!c.id || !seen.has(c.id)) rows.push(callRow(c, true, `call#${i}`)); });
    shownRunning.forEach((c, i) => { if (!c.id || !seen.has(c.id)) rows.push(callRow(c as Call, false, `running#${i}`)); });
    if (thoughts.length > MAX_THOUGHTS) {
      rows.unshift(actionRow("thought:earlier", `  ${style.fg("dim", `✻ … +${thoughts.length - MAX_THOUGHTS} earlier thoughts`)}`, undefined));
    }
    return rows;
  });
}

/** Thinking is shown in full detail, up to a terminal-safe cap (newest blocks win). */
const MAX_THOUGHTS = 12, MAX_THOUGHT_LINES = 40, MAX_THOUGHT_CHARS = 300;
const diffTone = (l: string) => (l[0] === "+" ? "success" : l[0] === "-" ? "error" : "dim");
const row = (s: Style, text: string, tone = "dim") => `${PAD}${s.fg(tone, text)}`;
const GUTTER = "      ";
const numbered = (s: Style, n: number, text: string, tone = "dim") => `${GUTTER}${s.fg("dim", `${String(n).padStart(3)} `)}${s.fg(tone, text)}`;
const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const isDiffRow = (l: string) => Boolean(l) && !l.startsWith("+++") && !l.startsWith("---") && !l.startsWith("\\") && !HUNK_RE.test(l);
const capText = (l: string) => (l.length > 300 ? `${l.slice(0, 299)}…` : l);
/** Collapsed rows show a taste; an explicit expand shows the real output, up to a terminal-safe cap. */
const MAX_ROWS = 200;
const rowLimit = (expanded: boolean, collapsed: number): number => (expanded ? MAX_ROWS : collapsed);

function editRows(v: ToolResultView, prefix: string): string[] {
  const diff = String(v.result.details.diff).split("\n");
  let adds = 0, dels = 0;
  for (const l of diff) if (l[0] === "+" && !l.startsWith("+++")) adds++; else if (l[0] === "-" && !l.startsWith("---")) dels++;
  const label = [
    adds > 0 ? `Added ${qty(adds, "line")}` : "",
    dels > 0 ? `${adds > 0 ? "removed" : "Removed"} ${qty(dels, "line")}` : "",
  ].filter(Boolean).join(", ") || "Updated";
  const out = [`${prefix}${v.style.fg("dim", label)}`];
  let oldNo = 0, newNo = 0, shown = 0;
  const total = diff.filter(isDiffRow).length, limit = rowLimit(v.expanded, 40);
  for (const line of diff) {
    const hunk = HUNK_RE.exec(line);
    if (hunk) { oldNo = Number(hunk[1]); newNo = Number(hunk[2]); continue; }
    if (!line || line.startsWith("+++") || line.startsWith("---") || line.startsWith("\\")) continue;
    if (shown >= limit) {
      out.push(row(v.style, `… +${total - limit} lines${v.expandHint ? ` (${v.expandHint})` : ""}`));
      break;
    }
    const kind = line[0], body = `${kind}${line.slice(1)}`;
    const no = kind === "-" ? oldNo++ : newNo++;
    if (kind === " ") oldNo++;
    out.push(numbered(v.style, no, body, diffTone(kind)));
    shown++;
  }
  return out;
}

function writeRows(v: ToolResultView, prefix: string, path: string): string[] {
  const content = String(v.args?.content ?? "");
  const lines = content ? content.split("\n") : [];
  const head = `${prefix}${v.style.fg("dim", `Wrote ${qty(lines.length, "line")} to ${path}`)}`;
  const limit = rowLimit(v.expanded, 20);
  const out = [head, ...lines.slice(0, limit).map((l, i) => numbered(v.style, i + 1, cleanLine(l)))];
  if (lines.length > limit) {
    out.push(row(v.style, `… +${lines.length - limit} lines${v.expandHint ? ` (${v.expandHint})` : ""}`));
  }
  return out;
}

function readRows(v: ToolResultView, prefix: string): string[] {
  const text = resultText(v.result), count = countLines(text);
  const image = v.name === "read" && Array.isArray(v.result?.content) && v.result.content.some((b: any) => b?.type === "image");
  const label = v.name === "ls" ? `Listed ${qty(count, "entry", "entries")}` : image ? "Read image" : count > 0 ? `Read ${qty(count, "line")}` : "Read";
  const head = `${prefix}${v.style.fg("dim", label)}`;
  if (!v.expanded) return [head];
  const shown = linesOf(text, MAX_ROWS);
  const out = [head, ...shown.map((l) => row(v.style, capText(l)))];
  if (count > shown.length) out.push(row(v.style, `… +${count - shown.length} lines`));
  return out;
}

function errorRows(v: ToolResultView, prefix: string): string[] {
  const text = resultText(v.result);
  const shown = linesOf(text, rowLimit(v.expanded, 1));
  if (!shown.length) return [`${prefix}${v.style.fg("error", "failed")}`];
  const out = shown.map((l, i) => `${i ? PAD : prefix}${v.style.fg("error", capText(l))}`);
  if (v.expanded) {
    const total = countLines(text);
    if (total > shown.length) out.push(row(v.style, `… +${total - shown.length} lines`));
  }
  return out;
}

function genericRows(v: ToolResultView, prefix: string): string[] {
  const text = resultText(v.result), dur = v.durationMs && v.durationMs > 0 ? ` (${formatDuration(v.durationMs)})` : "";
  const shown = linesOf(text, rowLimit(v.expanded, 1));
  if (!shown.length) return [`${prefix}${v.style.fg("dim", `done${dur}`)}`];
  const out = shown.map((l, i) => `${i ? PAD : prefix}${v.style.fg("dim", capText(l))}`);
  const total = countLines(text);
  if (!v.expanded) {
    if (total > 1) out[0] += v.style.fg("dim", ` (+${total - 1} more lines${v.expandHint ? `, ${v.expandHint}` : ""})`);
    if (dur) out[0] += v.style.fg("dim", dur);
  } else if (total > shown.length) {
    out.push(row(v.style, `… +${total - shown.length} lines`));
  }
  return out;
}

export function formatToolResult(v: ToolResultView): string[] {
  const target: object = v.result && typeof v.result === "object" ? v.result : v;
  const pathArg = v.args?.path ?? v.args?.file_path;
  const deps = [v.name, v.isPartial, v.isError, v.expanded, v.durationMs, v.cwd, v.expandHint, pathArg, v.args?.content, v.result?.content, v.result?.output, v.result?.stdout, v.result?.details?.diff, v.style];
  return memo(resultMemo, target, deps, () => {
    const prefix = foldPrefix(v.style);
    if (v.isPartial) return [`${prefix}${v.style.fg("dim", "running…")}`];
    if (v.isError) return errorRows(v, prefix);
    const path = shortLabel(v.name, String(pathArg ?? ""), v.cwd) || "file";
    if (v.name === "edit" && v.result?.details?.diff) return editRows(v, prefix);
    if (v.name === "write" && v.args?.content !== undefined) return writeRows(v, prefix, path);
    if (v.name === "read" || v.name === "ls") return readRows(v, prefix);
    return genericRows(v, prefix);
  });
}

/** Claude Code's `1:42 PM` for the settled line. */
const CLOCK = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
export const formatClock = (timestamp: number): string => CLOCK.format(new Date(timestamp));


