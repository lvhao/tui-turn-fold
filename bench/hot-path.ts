/**
 * Hot-path benchmark. Run: bun bench/hot-path.ts
 *
 * Measures what the TUI actually pays while streaming and while redrawing:
 *   stream   - an assistant message re-processed on every token update
 *   resolve  - duration-line lookup when the turn has no detail entry
 *   frame    - one fold line + expanded lines, as the entry component builds it
 *   tool     - compact tool result rows for a large diff
 */
import { TurnFoldSession } from "../src/session.ts";
import { formatExpandedLines, formatSummaryLine, formatToolResult, type Style } from "../src/format.ts";

const style: Style = {
  fg: (_c, t) => t,
  bold: (t) => t,
  italic: (t) => t,
};

function bench(name: string, iterations: number, fn: () => void): void {
  for (let i = 0; i < Math.min(20, iterations); i++) fn();
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  const ms = performance.now() - start;
  console.log(
    `${name.padEnd(26)} ${ms.toFixed(1).padStart(9)} ms  (${((ms / iterations) * 1000).toFixed(1)} µs/op)`,
  );
}

const clock = { now: 1_000_000 };
let seq = 0;
function makeSession(entries: any[] = []) {
  return new TurnFoldSession({
    appendEntry: () => {},
    getEntries: () => entries,
    now: () => clock.now,
    nextId: () => `id${++seq}`,
    cwd: () => "/repo",
    mode: "smart",
  });
}

// --- stream: the host re-sends the whole content array on every update.
const thinkingText = "thinking line\n".repeat(120); // ~1.8 KB of reasoning
const blocks: any[] = [];
for (let i = 0; i < 200; i++) {
  blocks.push({ type: "thinking", thinking: thinkingText });
  blocks.push({ type: "toolCall", id: `t${i}`, name: "read", arguments: { path: `/repo/f${i}.ts` } });
}
const stream = makeSession();
stream.startUserMessage();
stream.startAssistantMessage(1);
bench("stream 200 blocks × 200", 1, () => {
  for (let i = 1; i <= 200; i++) {
    stream.updateAssistantMessage(1, blocks.slice(0, i * 2));
  }
});

// --- resolve: an action-only turn has no detail entry, so the line resolves
// against a long session log on every frame.
const log: any[] = [];
for (let i = 0; i < 20_000; i++) log.push({ type: "message", id: `m${i}` });
const resolved = makeSession(log);
bench("resolve 20k entries", 2000, () => resolved.resolve("missing"));
bench("resolve miss ×3 (frame)", 1000, () => {
  resolved.resolve("missing");
  resolved.resolve("missing");
  resolved.resolve("missing");
});

// --- frame: what durationEntryComponent builds for the expanded duration line
const view = {
  calls: Array.from({ length: 40 }, (_, i) => ({
    name: "read",
    label: `f${i}.ts`,
    ms: 10,
    preview: `preview ${i}`,
    folded: true,
  })),
  thoughts: Array.from({ length: 10 }, (_, i) => `thought ${i}`),
  thinkingMs: 4000,
  durationMs: 12000,
  live: false,
  thinkingActive: false,
  thinkingSegmentMs: 0,
  running: [],
};
bench("frame summary+expand ×3", 2000, () => {
  for (let i = 0; i < 3; i++) {
    formatSummaryLine(view as any, { live: false, expanded: false, style, hint: "ctrl+o" });
    formatExpandedLines(view as any, style);
  }
});

// --- tool: compact rows for a 400-line diff, collapsed then expanded
const diff = Array.from({ length: 400 }, (_, i) => (i % 2 ? `+line ${i}` : `-line ${i}`)).join("\n");
const toolView = {
  name: "edit",
  result: { details: { diff } },
  args: { path: "/repo/src/big.ts" },
  isError: false,
  isPartial: false,
  expanded: true,
  style,
  cwd: "/repo",
};
bench("tool row 400-line diff", 1000, () => formatToolResult(toolView as any));
