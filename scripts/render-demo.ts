// Renders the README demo from the real formatter: `bun scripts/render-demo.ts > /tmp/demo.html`,
// then screenshot it (see README "Regenerating the demo").
import { foldEntry } from "../src/index.ts";
import { formatTurnLine, type Call, type SegmentView, type ViewEvent } from "../src/format.ts";

const C: Record<string, [number, number, number]> = {
  accent: [229, 162, 60], success: [127, 196, 127], error: [229, 100, 95], warning: [229, 162, 60], dim: [125, 133, 144],
};
// Real SGR output, so width maths in the layout code sees what a terminal would.
const theme = {
  fg: (c: string, t: string) => `\x1b[38;2;${(C[c] ?? [201, 209, 217]).join(";")}m${t}\x1b[39m`,
  bold: (t: string) => `\x1b[1m${t}\x1b[22m`,
  italic: (t: string) => `\x1b[3m${t}\x1b[23m`,
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** SGR to <span>: colour, bold and italic are all the theme emits. */
function html(line: string): string {
  let color = "", b = false, i = false, res = "";
  for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
    const m = /^\x1b\[([0-9;]*)m$/.exec(part);
    if (!m) { if (part) res += `<span style="${color ? `color:rgb(${color});` : ""}${b ? "font-weight:700;" : ""}${i ? "font-style:italic;" : ""}">${esc(part)}</span>`; continue; }
    const p = m[1]!.split(";");
    if (p[0] === "38") color = p.slice(2).join(",");
    else if (p[0] === "39") color = "";
    else if (p[0] === "1") b = true; else if (p[0] === "22") b = false;
    else if (p[0] === "3") i = true; else if (p[0] === "23") i = false;
  }
  return res;
}
const out = (text: string) => ({ content: [{ type: "text", text }] });
const wc = ["606 src/format.ts", "307 src/index.ts", "469 src/session.ts", "512 src/types.ts", "88 test/a.test.ts", "190 test/b.test.ts", "75 bench/run.ts", "3440 total"].join("\n");
const calls: Call[] = [
  { id: "c1", name: "bash", label: "cd /repo && wc -l src/*.ts test/*.ts bench/*.ts", folded: true, ms: 40, result: out(wc) },
  { id: "c2", name: "bash", label: "grep -n '^export' src/format.ts | head -40", folded: true, ms: 12, result: out("12:export type FoldMode") },
  { id: "c3", name: "bash", label: "git fetch origin main 2>&1 | tail -1", folded: true, ms: 900, error: true,
    result: out("From https://github.com/example/repo\n * branch main -> FETCH_HEAD\nfatal: couldn't find remote ref main\nerror: fetch failed\nhint: check the remote\nhint: and retry") },
  { id: "c4", name: "bash", label: "git log --oneline -4 origin/main", folded: true, ms: 30, result: out("6e969b4 style\n0fb43da style") },
];
const events: ViewEvent[] = [
  { type: "thought", index: 0 }, { type: "call", id: "c1" },
  { type: "thought", index: 1 }, { type: "call", id: "c2" },
  { type: "thought", index: 2 }, { type: "thought", index: 3 }, { type: "call", id: "c3" },
  { type: "thought", index: 4 }, { type: "call", id: "c4" }, { type: "thought", index: 5 },
];
const view: SegmentView = {
  id: "demo", calls, thoughts: [
    "Map the module boundaries first, then decide which layer to change.",
    "Clear now: format owns layout, session owns state.",
    "Adjacent thoughts merge into one row",
    "instead of fragmenting the timeline.",
    "No remote branch; read the local origin/main log instead.",
    "Baseline confirmed, starting on the layout.",
  ],
  thinkingMs: 0, durationMs: 157000, live: true, thinkingActive: false, thinkingSegmentMs: 0, running: [], events,
};

function mount(open: boolean, detail: string[]) {
  const c = foldEntry({
    id: "demo", key: `k${open}`, expanded: open, theme, togglable: true, cwd: () => "/repo",
    resolve: () => view, expandedIds: new Set(),
    head: (v, o, can) => (v ? formatTurnLine(v, theme, can ? theme.fg("warning", o ? "▾" : "▸") : "") : undefined),
  })!;
  const click = (needle: string) => {
    const y = c.render(100).findIndex((l: string) => l.includes(needle));
    (c as any).handleMouse({ type: "click", button: "left", y });
  };
  detail.forEach(click);
  return c.render(100) as string[];
}

const block = (title: string, lines: string[]) =>
  `<section><h2>${title}</h2><pre>${lines.map(html).join("\n")}</pre></section>`;
const css = `body{margin:0;background:#0d1117;color:#c9d1d9;font:15px/1.55 "DejaVu Sans Mono","Noto Sans Mono CJK SC",monospace;padding:28px 32px;width:1000px}
h2{font:600 12px/1 sans-serif;color:#7d8590;letter-spacing:.06em;text-transform:uppercase;margin:26px 0 10px}
pre{margin:0;white-space:pre;background:#161b22;border-radius:8px;padding:14px 16px}`;
console.log(`<!doctype html><meta charset=utf-8><style>${css}</style>
${block("Collapsed", mount(false, []))}
${block("Expanded · tool detail capped at five lines", mount(true, ["wc -l", "git fetch"]))}`);
