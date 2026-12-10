/**
 * Stage-level profile for tui-turn-fold. Run: bun bench/profile-stages.ts
 *
 * Splits the plugin's work into the four phases the report uses:
 *   parse  - assistant content array -> Turn state (per streaming token update)
 *   fold   - Turn state -> SegmentView (per frame, while the turn is live)
 *   render - SegmentView -> ANSI strings (bar / action rows / tool detail)
 *   output - truncate each row to width + join + write syscall
 *
 * Each number is per op, measured after a warmup, with the same view inputs the
 * extension receives. `freshView()` rebuilds a view object per iteration so the
 * formatter WeakMap memos miss exactly like they do while thinking streams
 * (format.ts memoises on view identity plus calls/thoughts deps).
 */
import { writeSync } from "node:fs";
import { TurnFoldSession } from "../src/session.ts";
import {
  formatActionRows, formatToolResult, formatTurnLine, type SegmentView, type Style,
} from "../src/format.ts";
import { truncateToWidth } from "@earendil-works/pi-tui";

const style: Style = { fg: (_c, t) => t, bold: (t) => t, italic: (t) => t };

function bench(name: string, iterations: number, warmup: number, fn: () => void): number {
  for (let i = 0; i < warmup; i++) fn();
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  const ms = performance.now() - start;
  const us = (ms / iterations) * 1000;
  console.log(`${name.padEnd(34)} ${us.toFixed(2).padStart(9)} µs/op  ${(ms).toFixed(0).padStart(7)} ms / ${iterations}`);
  return us;
}

const clock = { now: 1_700_000_000_000 };
let seq = 0;
const entries: any[] = [];
const session = new TurnFoldSession({
  appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  getEntries: () => entries,
  now: () => clock.now,
  nextId: () => `turn-${++seq}`,
  cwd: () => "/repo",
  mode: "smart",
});

// --- one realistic live turn: 12 thoughts + 40 folded calls -----------------
const THOUGHT_LINES = 40;
const thought = (n: number) => Array.from({ length: THOUGHT_LINES }, (_, i) => `thought ${n} line ${i} ${"x".repeat(120)}`).join("\n");
const readResult = Array.from({ length: 200 }, (_, i) => `  ${i}: export const value${i} = ${i};`).join("\n");
const bashResult = { content: [{ type: "text", text: Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n") }] };
const diff = Array.from({ length: 400 }, (_, i) => (i % 2 ? `+added line ${i}` : `-removed line ${i}`)).join("\n");

const content: any[] = [];
for (let i = 0; i < 12; i++) content.push({ type: "thinking", thinking: thought(i) });
for (let i = 0; i < 30; i++) content.push({ type: "toolCall", id: `r${i}`, name: "read", arguments: { path: `/repo/src/file${i}.ts` } });
for (let i = 0; i < 5; i++) content.push({ type: "toolCall", id: `b${i}`, name: "bash", arguments: { command: `bun test test/file${i}.test.ts` } });
for (let i = 0; i < 5; i++) content.push({ type: "toolCall", id: `e${i}`, name: "edit", arguments: { path: `/repo/src/big${i}.ts` } });

session.startUserMessage();
const turn = session.startAssistantMessage(1000);
const turnId = turn.id;
session.updateAssistantMessage(1000, content);
for (let i = 0; i < 30; i++) {
  session.toolStart(`r${i}`, "read", { path: `/repo/src/file${i}.ts` });
  session.toolEnd(`r${i}`, "read", readResult, false, 12);
}
for (let i = 0; i < 5; i++) {
  session.toolStart(`b${i}`, "bash", { command: `bun test test/file${i}.test.ts` });
  session.toolEnd(`b${i}`, "bash", bashResult, false, 120);
}
for (let i = 0; i < 5; i++) {
  session.toolStart(`e${i}`, "edit", { path: `/repo/src/big${i}.ts`, diff: "x" });
  session.toolEnd(`e${i}`, "edit", { details: { diff } }, false, 30);
}

// The last thinking block grows by a few chars per streaming update.
let streamed = content[11].thinking as string;
const streamUpdate = (): void => {
  streamed += " more words";
  content[11] = { type: "thinking", thinking: streamed };
  session.updateAssistantMessage(1000, content);
};

const parsed = bench("parse: updateAssistantMessage", 3000, 300, streamUpdate);
const view = session.resolve(turnId)!;
const folded = bench("fold: resolve(live turn)", 5000, 500, () => session.resolve(turnId));
const bar = bench("render: formatTurnLine (live)", 5000, 500, () => formatTurnLine(view, style));

// Force the action-row memo to miss: a new view object per row build, like a
// streaming frame where thoughts.at(-1) changed since the previous render.
const freshView = (): SegmentView => ({ ...view, thoughts: [...view.thoughts] });
const rowsView = freshView();
bench("render: formatActionRows cold", 1000, 50, () => formatActionRows(freshView(), style));
bench("render: formatActionRows memo-hit", 5000, 500, () => formatActionRows(rowsView, style));
const labelCalls = view.calls.map((c) => ({ ...c, result: undefined, preview: "done" }));
const labelView = () => ({ ...view, calls: labelCalls, thoughts: [...view.thoughts] });
bench("render: formatActionRows labels-only", 2000, 200, () => formatActionRows(labelView(), style));

// Tool detail: first expand of a 400-line edit (result object never seen before).
let editSeq = 0;
const editResult = () => ({ details: { diff: `${diff}\n+tail ${++editSeq}` } });
const toolView = (result: any) => ({
  name: "edit", result, args: { path: "/repo/src/big.ts" }, isError: false, isPartial: false,
  expanded: true, durationMs: 30, style, cwd: "/repo",
});
bench("render: tool detail 400-line diff", 1000, 50, () => formatToolResult(toolView(editResult()) as any));
const readView = () => ({ name: "read", result: readResult, args: { path: "/repo/src/file.ts" }, isError: false, isPartial: false, expanded: true, durationMs: 12, style, cwd: "/repo" });
bench("render: tool detail read 200 lines", 1000, 50, () => formatToolResult(readView() as any));
const bashView = () => ({ name: "bash", result: bashResult, args: { command: "bun test" }, isError: false, isPartial: false, expanded: true, durationMs: 120, style, cwd: "/repo" });
bench("render: tool detail bash 50 lines", 1000, 50, () => formatToolResult(bashView() as any));

// Output: truncate every row to the terminal width, join, write to /dev/null.
const rows = formatActionRows(rowsView, style);
const rowTexts = rows.map((r) => r.label);
const out = bench("output: truncate+join 40 rows", 5000, 500, () => {
  const s = rowTexts.map((t) => truncateToWidth(t, 120, "…")).join("\n");
  if (s.length === 0) throw new Error("empty");
});
const joined = rowTexts.map((t) => truncateToWidth(t, 120, "…")).join("\n") + "\n";
const fd = (await import("node:fs")).openSync("/dev/null", "w");
const outputBytes = bench("output: writeSync /dev/null", 5000, 500, () => writeSync(fd, joined));

// --- settled frame: history of N turns, all rendered every frame ------------
function makeHistory(turns: number) {
  const log: any[] = [];
  const id = (i: number) => `h${i}`;
  for (let i = 0; i < turns; i++) {
    log.push({ type: "custom", customType: "turn-fold-summary", data: { id: id(i) } });
    log.push({
      type: "custom", customType: "turn-fold-final",
      data: {
        v: 3, id: id(i), calls: Array.from({ length: 40 }, (_, c) => ({ name: "read", label: `f${c}.ts`, ms: 10, id: `c${i}-${c}` })),
        thinkingMs: 4000, durationMs: 12000, msgs: [], endedAt: clock.now, aborted: false,
      },
    });
  }
  return log;
}

for (const turns of [50, 200, 500]) {
  const log = makeHistory(turns);
  const s = new TurnFoldSession({
    appendEntry: () => {}, getEntries: () => log, now: () => clock.now, nextId: () => "x", cwd: () => "/repo", mode: "smart",
  });
  s.resolve("h0"); // index once
  const views = log.filter((e) => e.customType === "turn-fold-final").map((e) => s.resolve(e.data.id)!);
  bench(`frame: ${turns} settled bars`, 200, 20, () => {
    let n = 0;
    for (const v of views) n += (formatTurnLine(v, style) ?? "").length;
    if (n === 0) throw new Error("empty");
  });
}

console.log("\nper-frame fixed cost at 50 fps → ms/s of wall clock: µs/op × 50 / 1000");
console.log(`  parsed ${parsed.toFixed(2)} µs/token-update; folded ${folded.toFixed(2)} µs/frame; bar ${bar.toFixed(2)} µs/frame`);
