import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import {
  BULLET,
  CARET_SLOT,
  formatActionRows,
  formatClock,
  formatDuration,
  formatThinking,
  formatToolCall,
  formatToolResult,
  formatTurnLine,
  pastVerbFor,
  presentVerbFor,
  richToolDetail,
  type Call,
  shortLabel,
  startsBlock,
  summaryParts,
  type SegmentView,
  type Style,
} from "../src/format.ts";

const R = "  ⎿ \u00a0";

const style: Style = {
  fg(_color: string, text: string) {
    return text;
  },
  bold(text: string) {
    return text;
  },
  italic(text: string) {
    return text;
  },
};

function view(overrides: Partial<SegmentView> = {}): SegmentView {
  return {
    calls: [],
    thoughts: [],
    thinkingMs: 0,
    durationMs: 0,
    live: false,
    thinkingActive: false,
    thinkingSegmentMs: 0,
    running: [],
    ...overrides,
  };
}

describe("durations and thinking", () => {
  test("formats durations", () => {
    expect(formatDuration(0)).toBe("1ms");
    expect(formatDuration(120)).toBe("120ms");
    expect(formatDuration(999)).toBe("999ms");
    expect(formatDuration(1000)).toBe("1s");
    expect(formatDuration(1099)).toBe("1s");
    expect(formatDuration(1100)).toBe("1s");
    expect(formatDuration(4000)).toBe("4s");
    expect(formatDuration(59999)).toBe("1m");
    expect(formatDuration(60000)).toBe("1m");
    expect(formatDuration(61000)).toBe("1m 1s");
    expect(formatDuration(65000)).toBe("1m 5s");
    expect(formatDuration(3_600_000)).toBe("1h");
  });

  test("formats ten thousand durations without a failure", () => {
    let last = "";
    for (let i = 0; i < 10_000; i++) last = formatDuration(i * 37);
    expect(last).toBe("6m 10s");
  });

  test("formats the settled thinking label only", () => {
    expect(formatThinking(view({ thinkingMs: 4000, thoughts: ["look"] }), style)).toBe("Thought for 4s");
    // The live bar stays a stopwatch: the bar's clock already says it is working.
    expect(formatThinking(view({ thinkingMs: 4000, thinkingActive: true, thinkingSegmentMs: 4000 }), style)).toBe("Thought for 4s");
    expect(formatThinking(view({ thoughts: ["x"] }), style)).toBe("Thought for 1s");
    expect(formatThinking(view(), style)).toBeUndefined();
  });
});

describe("fold summary", () => {
  test("orders categories like Claude Code", () => {
    const parts = summaryParts(
      view({
        calls: [
          { name: "read", label: "a.ts" },
          { name: "grep", label: "TODO" },
          { name: "ls", label: "src" },
        ],
      }),
      false,
      style,
    );
    expect(parts).toEqual([
      "searched for 1 pattern",
      "read 1 file",
      "listed 1 directory",
    ]);
  });

  test("a single call is named, not counted", () => {
    const line = formatTurnLine(
      view({ id: "t1", settled: true, durationMs: 4000, calls: [{ name: "read", label: "a.ts", folded: true }] }),
      style,
    );
    expect(line).toBe(`✻ ${pastVerbFor("t1")} for 4s · Read a.ts`);
  });

  test("ignores calls that keep their own compact row", () => {
    const parts = summaryParts(
      view({
        calls: [
          { name: "read", label: "a.ts", folded: true },
          { name: "bash", label: "npm test", folded: false },
        ],
      }),
      false,
      style,
    );
    expect(parts).toEqual(["Read a.ts"]);
  });

  test("a bash-only turn still gets the bar", () => {
    const line = formatTurnLine(
      view({ settled: true, calls: [{ name: "bash", label: "npm test", folded: true }] }),
      style,
    );
    expect(line).toContain("Ran npm test");
  });

  test("puts thinking first and capitalizes the body", () => {
    const line = formatTurnLine(
      view({
        id: "t1", settled: true, durationMs: 4000,
        calls: [{ name: "read", label: "a.ts", folded: true }], thoughts: ["look"], thinkingMs: 4000,
      }),
      style,
    );
    expect(line).toBe(`✻ ${pastVerbFor("t1")} for 4s · Thought for 4s · Read a.ts`);
  });

  test("the live bar uses present tense and the running call", () => {
    const line = formatTurnLine(
      view({
        id: "t1", durationMs: 4000,
        running: [{ name: "read", label: "b.ts", folded: true }],
        thinkingActive: true, thinkingMs: 4000, thinkingSegmentMs: 4000,
      }),
      style,
    );
    expect(line).toMatch(/^✻ Working 4s · 1 command · \d{1,2}:\d{2} [AP]M$/);
  });

  test("the caret rides next to the status, before the ledger", () => {
    const line = formatTurnLine(
      view({ id: "t1", durationMs: 4000, running: [{ name: "read", label: "b.ts", folded: true }] }),
      style,
      "▸",
    );
    expect(line).toContain(`Working 4s ▸ · 1 command`);
  });

  test("a persisted summary still carries the caret", () => {
    const line = formatTurnLine(view({ summary: "✻ Baked for 20s · done 2:10 PM" }), style, "▾");
    expect(line).toBe("✻ Baked for 20s · done 2:10 PM ▾");
  });

  test("a failed single call says what was attempted", () => {
    const line = formatTurnLine(
      view({
        settled: true,
        calls: [
          { name: "read", label: "a.ts", folded: true, error: true },
          { name: "write", label: "b.ts", folded: false, error: true },
        ],
      }),
      style,
    );
    expect(line).toContain("Tried to read a.ts");
    expect(line).toContain("1 failed");
  });

  test("an aborted turn says so instead of a verb", () => {
    const line = formatTurnLine(view({ id: "t1", settled: true, aborted: true, durationMs: 3000 }), style);
    expect(line).toBe("∷ Interrupted after 3s");
  });

  test("the settled bar ends with the finish time", () => {
    const line = formatTurnLine(
      view({
        id: "t1", settled: true, durationMs: 134000,
        calls: [{ name: "read", label: "a.ts", folded: true }],
        endedAt: new Date(2026, 0, 2, 13, 42).getTime(),
      }),
      style,
    );
    expect(line).toBe(`✻ ${pastVerbFor("t1")} for 2m 14s · Read a.ts · done 1:42 PM`);
    expect(formatClock(new Date(2026, 0, 2, 9, 5).getTime())).toBe("9:05 AM");
  });

  test("falls back to ledger stats when no calls were persisted", () => {
    const line = formatTurnLine(
      view({
        id: "t1", settled: true, durationMs: 18000,
        stats: { updated: 2, commands: 3, read: 4, searches: 1, listed: 0, failed: 1 },
        endedAt: new Date(2026, 0, 2, 13, 42).getTime(),
      }),
      style,
    );
    expect(line).toBe(`✻ ${pastVerbFor("t1")} for 18s · 2 files updated · 3 commands · 1 failed · done 1:42 PM`);
  });

  test("action rows show thoughts and folded calls only", () => {
    const rows = formatActionRows(
      view({
        thoughts: ["look"],
        calls: [
          {
            name: "read",
            label: "a.ts",
            folded: true,
            ms: 120,
            preview: "line1",
          },
          { name: "bash", label: "npm test", folded: false, preview: "PASS" },
        ],
      }),
      style,
    );
    const lines = rows.flatMap((row) => [row.label, ...row.detail]);
    expect(lines.some((line) => line.includes("look"))).toBe(true);
    expect(lines.some((line) => line.includes("Read") && line.includes("a.ts"))).toBe(true);
    expect(lines.some((line) => line.includes("line1"))).toBe(true);
    expect(lines.some((line) => line.includes("Bash"))).toBe(false);
  });

  test("action rows align tool tags in one argument column", () => {
    const rows = formatActionRows(
      view({
        calls: [
          { name: "read", label: "src/a.ts", folded: true, ms: 120 },
          { name: "bash", label: "npm test", folded: true, ms: 26 },
        ],
      }),
      style,
    );
    // Chronological order, but both labels start their argument in the same column after the tag.
    expect(rows[0]!.label).toBe(`  ● ${CARET_SLOT} Read  src/a.ts`);
    expect(rows[1]!.label).toBe(`  ● ${CARET_SLOT} Bash  npm test`);
  });

  test("a chained command shows one clause on the row and the full line in detail", () => {
    const rows = formatActionRows(
      view({
        calls: [{
          name: "bash",
          label: "wc -l a.ts && grep TODO b.ts",
          folded: true,
          ms: 26,
          result: "606 a.ts",
        }],
      }),
      style,
    );
    expect(rows[0]!.label).toContain("wc -l a.ts …");
    expect(rows[0]!.label).not.toContain("grep");
    expect(rows[0]!.detail[0]).toBe("      │ $ wc -l a.ts && grep TODO b.ts");
    expect(rows[0]!.detail.join("\n")).toContain("606 a.ts");
  });

  test("detail hangs from a continuous spine, including tool output lines", () => {
    const rows = formatActionRows(
      view({ calls: [{ name: "read", label: "a.ts", result: "alpha\nbeta" }] }),
      style,
    );
    expect(rows[0]!.detail).toEqual(["      │ alpha", "      │ beta"]);
  });

  test("reason labels break with centered dots, not commas", () => {
    const line = formatTurnLine(view({
      id: "t1", settled: true, durationMs: 20000, endedAt: 0,
      calls: [
        { name: "read", label: "a.ts" },
        { name: "edit", label: "b.ts" },
        { name: "bash", label: "npm test" },
      ],
    }), style);
    expect(line).toContain(" · ");
    expect(line).not.toMatch(/,\s/);
  });

  test("action rows render a multi-line thought as separate rows", () => {
    const rows = formatActionRows(view({ thoughts: ["plan\n\nstep two"] }), style);
    const lines = [rows[0]!.label, ...rows[0]!.detail].filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("plan");
    expect(lines[1]).toContain("step two");
  });

  test("action rows follow the order steps happened", () => {
    const rows = formatActionRows(
      view({
        thoughts: ["older plan", "newer plan"],
        calls: [
          { id: "a", name: "read", label: "a.ts", folded: true, preview: "a" },
          { id: "b", name: "read", label: "b.ts", folded: true, preview: "b" },
        ],
        // Thinking and tools alternate on one timeline, as they did in the session.
        events: [{ type: "thought", index: 0 }, { type: "call", id: "a" }, { type: "thought", index: 1 }, { type: "call", id: "b" }],
      }),
      style,
    );
    const reads = rows.filter((row) => row.label.includes("Read"));
    expect(reads[0]!.label).toContain("a.ts");
    expect(reads[1]!.label).toContain("b.ts");
    const thoughts = rows.filter((row) => row.label.includes("plan"));
    expect(thoughts[0]!.label).toContain("older plan");
    expect(thoughts[1]!.label).toContain("newer plan");
  });

  test("adjacent thinking blocks collapse into one ×N row", () => {
    const rows = formatActionRows(view({ thoughts: ["first", "second", "third"] }), style);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe(`  ○ ${CARET_SLOT} Thinking ×3   third`);
  });

  test("action rows keep a running tool above finished calls", () => {
    const rows = formatActionRows(
      view({
        calls: [{ id: "a", name: "read", label: "a.ts", folded: true, preview: "a" }],
        running: [{ id: "r", name: "bash", label: "npm test", folded: true }],
        // The running tool happened first on the timeline.
        events: [{ type: "call", id: "r" }, { type: "call", id: "a" }],
      }),
      style,
    );
    const read = rows.findIndex((row) => row.label.includes("Read"));
    const head = rows.findIndex((row) => row.label.includes("Bash"));
    expect(head).toBeGreaterThanOrEqual(0);
    expect(read).toBeGreaterThanOrEqual(0);
    // The running tool's event comes first, so it leads the timeline.
    expect(head).toBeLessThan(read);
  });

  test("lists one row per action, with detail held back for the second click", () => {
    const v = view({ calls: [{ name: "read", label: "a.ts", result: "one\ntwo\nthree" }], thoughts: ["plan"] });
    const rows = formatActionRows(v, style);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.label).toContain("plan");
    expect(rows[0]!.detail).toEqual([]);
    expect(rows[1]!.label).toContain("Read");
    expect(rows[1]!.detail.length).toBeGreaterThan(0);
    expect(rows[1]!.detail.join("\n")).toContain("three");
  });

  test("the action ledger carries duration, failure and running state", () => {
    const rows = formatActionRows(view({
      calls: [
        { id: "a", name: "read", label: "a.ts", ms: 120 },
        { id: "b", name: "bash", label: "npm test", error: true, ms: 900 },
        { id: "c", name: "ls", label: "src" },
      ],
      running: [{ id: "r", name: "grep", label: "TODO" }],
      events: [
        { type: "call", id: "r" }, { type: "call", id: "a" },
        { type: "call", id: "b" }, { type: "call", id: "c" },
      ],
    }), style);
    expect(rows[0]!.meta).toBe("running…");
    expect(rows[1]!.meta).toBeUndefined();
    expect(rows[2]!.meta).toBe("failed");
    expect(rows[3]!.meta).toBeUndefined();
  });

  test("two running tools keep their own meta and ledger order", () => {
    const rows = formatActionRows(view({
      running: [{ name: "bash", label: "npm test" }, { name: "grep", label: "TODO" }],
    }), style);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.meta)).toEqual(["running…", "running…"]);
    expect(rows[0]!.label).toContain("npm test");
    expect(rows[1]!.label).toContain("TODO");
  });

  test("a running row has nothing to open", () => {
    const rows = formatActionRows(view({ running: [{ name: "bash", label: "npm test" }] }), style);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.meta).toBe("running…");
    expect(rows[0]!.detail).toEqual([]);
  });

  test("an interrupted call keeps its result and says interrupted", () => {
    const rows = formatActionRows(view({
      calls: [{
        name: "bash", label: "sleep 30", interrupted: true, ms: 29000,
        result: { content: [{ type: "text", text: "partial output" }] },
      }],
    }), style);
    expect(rows[0]!.meta).toBe("interrupted");
    expect(rows[0]!.detail.join("\n")).toContain("partial output");
    expect(rows[0]!.detail.join("\n")).not.toContain("failed");
  });

  test("an interrupted call does not count as failed on the bar", () => {
    const line = formatTurnLine(view({
      id: "t1", settled: true, durationMs: 30000,
      calls: [{ name: "bash", label: "sleep 30", interrupted: true, ms: 29000, folded: true }],
    }), style);
    expect(line).toContain("Ran sleep 30");
    expect(line).not.toContain("failed");
  });

  test("thinking keeps its own rail on every line", () => {
    const rows = formatActionRows(view({ thoughts: ["plan\nstep two\n\nstep four"] }), style);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe(`  ○ ${CARET_SLOT} Thinking      plan`);
    expect(rows[0]!.detail).toEqual(["      │ step two", "", "      │ step four"]);
  });

  test("a single-line thought has nothing to open", () => {
    const rows = formatActionRows(view({ thoughts: ["only line"] }), style);
    expect(rows[0]!.label).toBe(`  ○ ${CARET_SLOT} Thinking      only line`);
    expect(rows[0]!.detail).toEqual([]);
  });

  test("strips terminal escapes and hyperlinks from thinking", () => {
    const rows = formatActionRows(view({
      thoughts: ["\u001b[2Jplan \u001b[31mred\u001b[0m\nline\u001b]8;;https://evil.example\u001b\\click\u001b]8;;\u001b\\"],
    }), style);
    const output = rows.flatMap((row) => [row.label, ...row.detail]).join("\n");
    expect(output).not.toContain("\u001b");
    expect(output).not.toContain("evil.example");
    expect(output).toContain("plan red");
    expect(output).toContain("click");
  });

  test("forty failed calls keep independent rows and tones", () => {
    const calls = Array.from({ length: 40 }, (_, i) => ({
      name: "bash", label: `cmd ${i}`, error: true, ms: i,
    }));
    const rows = formatActionRows(view({ calls }), style);
    expect(rows).toHaveLength(40);
    expect(rows.every((row) => row.meta === "failed")).toBe(true);
    expect(new Set(rows.map((row) => row.label)).size).toBe(40);
  });

  test("the README ledger example stays reachable and spaced like the renderer", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(readme).not.toContain("1.1s");
    expect(readme).toContain("1s ▸");
    expect(readme).toContain("120ms ▸");
    expect(readme).toContain("bullet and the status");
  });

  test("a failed call flips the bullet tone", () => {
    const tone: string[] = [];
    const colored: Style = { ...style, fg: (color, text) => { tone.push(color); return text; } };
    formatActionRows(view({ calls: [{ name: "read", label: "a.ts", error: true }] }), colored);
    expect(tone).toContain("error");
  });

  test("an interrupted call flips the bullet tone", () => {
    const tone: string[] = [];
    const colored: Style = { ...style, fg: (color, text) => { tone.push(color); return text; } };
    formatActionRows(view({ calls: [{ name: "bash", label: "sleep 30", interrupted: true, ms: 29000 }] }), colored);
    expect(tone).toContain("error");
  });

  test("a failed call with a result keeps the error detail without the failed label", () => {
    const rows = formatActionRows(view({
      calls: [{
        name: "bash", label: "npm test", error: true, ms: 900,
        result: { content: [{ type: "text", text: "boom" }] },
      }],
    }), style);
    expect(rows[0]!.meta).toBe("failed");
    expect(rows[0]!.detail).toEqual(["      │ $ npm test", "      │ boom"]);
    expect(rows[0]!.detail.join("\n")).not.toContain("failed");
  });

  test("a failed call without a result does not repeat `failed in`", () => {
    const rows = formatActionRows(view({
      calls: [{ name: "bash", label: "npm test", error: true, ms: 900, preview: "boom" }],
    }), style);
    expect(rows[0]!.meta).toBe("failed");
    expect(rows[0]!.detail).toEqual(["      │ $ npm test", "      │ boom"]);
  });

  test("caps the thinking an expanded bar prints", () => {
    const long = Array.from({ length: 45 }, (_, i) => `line ${i}`).join("\n");
    const wide = "x".repeat(400);
    const rows = formatActionRows(
      view({ thoughts: [...Array.from({ length: 13 }, (_, i) => `thought ${i}`), long, wide] }),
      style,
    );
    const lines = rows.flatMap((row) => [row.label, ...row.detail]);
    expect(lines.some((l) => l.includes("×12"))).toBe(true);
    expect(lines.some((l) => l.includes("… 35 more lines"))).toBe(true);
    expect(lines.some((l) => l.includes("x".repeat(299)))).toBe(true);
    expect(lines.every((l) => l.startsWith("  ") && l.length < 400)).toBe(true);
  });

  test("strips only a leading cd into the session cwd", () => {
    expect(shortLabel("bash", "cd /repo && npm test", "/repo")).toBe("npm test");
    expect(shortLabel("bash", "cd /repo/ && npm test", "/repo")).toBe("npm test");
    expect(shortLabel("bash", "cd \"/repo\" && npm test", "/repo")).toBe("npm test");
    expect(shortLabel("bash", "cd '/repo' && npm test", "/repo")).toBe("npm test");
    // Anything that is not an exact cd into the cwd keeps its full command.
    expect(shortLabel("bash", "cd /repo/sub && npm test", "/repo")).toBe("cd /repo/sub && npm test");
    expect(shortLabel("bash", "cd .. && npm test", "/repo")).toBe("cd .. && npm test");
    expect(shortLabel("bash", "cd ~ && npm test", "/repo")).toBe("cd ~ && npm test");
    expect(shortLabel("bash", "cd ./sub && npm test", "/repo")).toBe("cd ./sub && npm test");
    expect(shortLabel("bash", "npm test && cd /repo", "/repo")).toBe("npm test && cd /repo");
    expect(shortLabel("bash", "cd /repo && npm test && cd sub", "/repo")).toBe("npm test && cd sub");
  });

  test("stripping the cwd cd is idempotent", () => {
    const once = shortLabel("bash", "cd /repo && npm test", "/repo");
    expect(shortLabel("bash", once, "/repo")).toBe(once);
  });

  test("knows which markdown blocks a bullet would break", () => {
    expect(startsBlock("Plain answer.")).toBe(false);
    expect(startsBlock("\n\n  Plain answer.")).toBe(false);
    expect(startsBlock("**Bold** answer")).toBe(false);
    for (const head of ["# Title", "- item", "* item", "1. item", "> quote", "```ts", "~~~", "| a | b |", "---", "<div>", "![img]", "    code"]) {
      expect(startsBlock(head)).toBe(true);
    }
  });

  test("renders a thinking-only turn as part of the bar", () => {
    const line = formatTurnLine(view({ id: "t1", settled: true, thoughts: ["plan"], thinkingMs: 4000 }), style);
    expect(line).toBe(`✻ ${pastVerbFor("t1")} for 1ms · Thought for 4s`);
  });

  test("ignores unfolded running agents in smart mode", () => {
    const parts = summaryParts(
      view({
        running: [{ name: "subagent", label: "review auth", folded: false }],
        calls: [
          { name: "read", label: "a.ts", folded: true },
          { name: "read", label: "b.ts", folded: true },
        ],
      }),
      true,
      style,
    );
    expect(parts).toEqual(["reading 2 files"]);
  });

  test("legacy summaries pass through", () => {
    const line = formatTurnLine(view({ summary: "old one-liner" }), style);
    expect(line).toBe("old one-liner");
  });
  test("the cached bar follows the theme", () => {
    const loud: Style = { fg: (color, text) => `<${color}>${text}</>`, bold: (text) => `*${text}*`, italic: (text) => `/${text}/` };
    const v = view({ id: "t1", settled: true, durationMs: 4200 });
    expect(formatTurnLine(v, style)).not.toBe(formatTurnLine(v, loud));
  });

  test("the cached bar refreshes when ledger stats replace the calls", () => {
    const v = view({ id: "t1", settled: true, durationMs: 9000 });
    v.stats = { updated: 0, commands: 0, failed: 0, read: 1, searches: 0, listed: 0 };
    expect(formatTurnLine(v, style)).toContain("1 file read");
    v.stats = { ...v.stats, read: 2 };
    expect(formatTurnLine(v, style)).toContain("2 files read");
  });

  test("action rows keep chronological order when thinking flips", () => {
    const v = view({
      thinkingActive: true,
      thoughts: ["plan"],
      calls: [{ id: "a", name: "read", label: "a.ts", preview: "a" }],
      events: [{ type: "thought", index: 0 }, { type: "call", id: "a" }],
    });
    const labels = (): string[] => formatActionRows(v, style).map((row) => row.label);
    expect(labels()[0]).toContain("plan");
    expect(labels()[1]).toContain("Read");
    v.thinkingActive = false;
    expect(labels()[0]).toContain("plan");
    expect(labels()[1]).toContain("Read");
  });

  test("a streaming thought becomes openable when it gains detail lines", () => {
    const v = view({ thoughts: ["Let me check the project structure"] });
    const before = formatActionRows(v, style);
    expect(before[0]!.hasDetail).toBe(false);
    v.thoughts[0] += "\nI will inspect the src files.";
    const after = formatActionRows(v, style);
    expect(after[0]!.hasDetail).toBe(true);
    expect(after[0]!.detail.join("\n")).toContain("I will inspect the src files.");
  });

  test("a terminal detail is `$ command` plus output, five lines in all", () => {
    const out = ["606 src/format.ts", "307 src/index.ts", "469 src/session.ts", "a", "b", "c", "d", "e", "f"].join("\n");
    const rows = formatActionRows(view({ calls: [{ name: "bash", label: "wc -l src/*.ts", result: out }] }), style);
    expect(rows[0]!.detail).toEqual([
      "      │ $ wc -l src/*.ts", "      │ 606 src/format.ts", "      │ 307 src/index.ts", "      │ 469 src/session.ts", "      │ a",
      "      │ … 5 more lines",
    ]);
  });

  test("expanded detail stops after five lines", () => {
    const rows = formatActionRows(
      view({ calls: [{ name: "read", label: "a.ts", result: Array.from({ length: 9 }, (_, i) => `line ${i}`).join("\n") }] }),
      style,
    );
    // `read` has no `$` line, so five output lines show and four are summarized.
    expect(rows[0]!.detail).toHaveLength(6);
    expect(rows[0]!.detail[4]).toContain("line 4");
    expect(rows[0]!.detail[5]).toContain("… 4 more lines");
  });

  test("a live thought detail re-reads the tail that arrived after the row was built", () => {
    const v = view({ thoughts: ["head\ntail"] });
    const rows = formatActionRows(v, style);
    expect(rows[0]!.hasDetail).toBe(true);
    expect(rows[0]!.detail.join("\n")).toContain("tail");
    v.thoughts[0] = "head\ntail\nlater";
    expect(rows[0]!.detail.join("\n")).toContain("later");
  });

  test("hasDetail matches whether a row has anything to open", () => {
    const rows = formatActionRows(
      view({
        thoughts: ["one line", "head\ntail"],
        calls: [
          { name: "read", label: "done.ts", preview: "x" },
          { name: "read", label: "error.ts", error: true },
        ],
        running: [{ name: "bash", label: "live", folded: true }],
      }),
      style,
    );
    for (const row of rows) expect(row.hasDetail).toBe(row.detail.length > 0);
  });
});

describe("tool rows", () => {
  test("formats a compact call line", () => {
    expect(formatToolCall("edit", "/repo/src/a.ts", "/repo", style)).toBe(
      `${BULLET} Update(src/a.ts)`,
    );
  });

  test("summarizes an edit from its diff and numbers the patch", () => {
    const lines = formatToolResult({
      name: "edit",
      result: { details: { diff: "@@ -1 +1 @@\n-old\n+new\n context" } },
      args: { path: "/repo/src/a.ts" },
      isError: false,
      isPartial: false,
      expanded: false,
      style,
      cwd: "/repo",
    });
    expect(lines[0]).toBe(`${R}Added 1 line, removed 1 line`);
    expect(lines.some((line) => line.includes("+new"))).toBe(true);
    expect(lines.some((line) => line.includes("-old"))).toBe(true);
  });

  test("numbers only additions for a new file", () => {
    const lines = formatToolResult({
      name: "edit",
      result: { details: { diff: "@@ -0,0 +1,2 @@\n+one\n+two" } },
      args: { path: "/repo/src/a.ts" },
      isError: false,
      isPartial: false,
      expanded: false,
      style,
      cwd: "/repo",
    });
    expect(lines[0]).toBe(`${R}Added 2 lines`);
    expect(lines[1]).toMatch(/^ {6} +1 \+one$/);
    expect(lines[2]).toMatch(/^ {6} +2 \+two$/);
  });

  test("summarizes a write and shows the content", () => {
    const lines = formatToolResult({
      name: "write",
      result: { content: [{ type: "text", text: "Successfully wrote" }] },
      args: { path: "/repo/src/a.ts", content: "a\nb\nc" },
      isError: false,
      isPartial: false,
      expanded: false,
      style,
      cwd: "/repo",
    });
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(`${R}Wrote 3 lines to src/a.ts`);
    expect(lines[3]).toMatch(/^ {6} +3 c$/);
  });

  test("summarizes a read", () => {
    const lines = formatToolResult({
      name: "read",
      result: { content: [{ type: "text", text: "a\nb" }] },
      args: { path: "/repo/src/a.ts" },
      isError: false,
      isPartial: false,
      expanded: false,
      style,
      cwd: "/repo",
    });
    expect(lines).toEqual([`${R}Read 2 lines`]);
  });

  test("summarizes an ls", () => {
    const lines = formatToolResult({
      name: "ls",
      result: { content: [{ type: "text", text: "a\nb\nc" }] },
      args: {},
      isError: false,
      isPartial: false,
      expanded: false,
      style,
      cwd: "/repo",
    });
    expect(lines).toEqual([`${R}Listed 3 entries`]);
  });

  test("shows the first bash line, count, and optional duration when collapsed", () => {
    const lines = formatToolResult({
      name: "bash",
      result: { content: [{ type: "text", text: "PASS 12 tests\nsecond" }] },
      args: { command: "npm test" },
      isError: false,
      isPartial: false,
      expanded: false,
      style,
      cwd: "/repo",
    });
    expect(lines).toEqual([`${R}PASS 12 tests (+1 more lines)`]);

    const timed = formatToolResult({
      name: "bash",
      result: { content: [{ type: "text", text: "PASS 12 tests" }] },
      args: { command: "npm test" },
      isError: false,
      isPartial: false,
      expanded: false,
      durationMs: 400,
      style,
      cwd: "/repo",
    });
    expect(timed).toEqual([`${R}PASS 12 tests (400ms)`]);
  });

  test("marks a partial result and an error", () => {
    const partial = formatToolResult({
      name: "bash",
      result: "",
      args: {},
      isError: false,
      isPartial: true,
      expanded: false,
      style,
      cwd: "/repo",
    });
    expect(partial).toEqual([`${R}running…`]);

    const failed = formatToolResult({
      name: "bash",
      result: { content: [{ type: "text", text: "boom\nstack" }] },
      args: {},
      isError: true,
      isPartial: false,
      expanded: false,
      style,
      cwd: "/repo",
    });
    expect(failed).toEqual([`${R}boom`]);
  });

  test("formats the post-turn bar like Claude Code", () => {
    expect(formatTurnLine(view({ id: "t1", settled: true, durationMs: 18000 }), style)).toBe(
      `✻ ${pastVerbFor("t1")} for 18s`,
    );
    expect(formatTurnLine(view({ id: "t1", settled: true, durationMs: 134000 }), style)).toBe(
      `✻ ${pastVerbFor("t1")} for 2m 14s`,
    );
  });

  test("expanded rows show the stored result and the expand hint when collapsed", () => {
    const lines = formatToolResult({
      name: "write",
      result: { content: [{ type: "text", text: "ok" }] },
      args: { path: "/repo/src/a.ts", content: Array.from({ length: 25 }, (_, i) => `line ${i + 1}`).join("\n") },
      isError: false,
      isPartial: false,
      expanded: true,
      style,
      cwd: "/repo",
    });
    expect(lines[0]).toBe(`${R}Wrote 25 lines to src/a.ts`);
    expect(lines).toHaveLength(26);

    const collapsed = formatToolResult({
      name: "bash",
      result: { content: [{ type: "text", text: "one\ntwo" }] },
      args: { command: "ls" },
      isError: false,
      isPartial: false,
      expanded: false,
      style,
      cwd: "/repo",
      expandHint: "ctrl+o to expand",
    });
    expect(collapsed).toEqual([`${R}one (+1 more lines, ctrl+o to expand)`]);
  });

  test("an expanded error keeps its message", () => {
    const lines = formatToolResult({
      name: "bash",
      result: { content: [{ type: "text", text: "boom\nstack" }] },
      args: {},
      isError: true,
      isPartial: false,
      expanded: true,
      style,
      cwd: "/repo",
    });
    expect(lines[0]).toBe(`${R}boom`);
    expect(lines[1]).toBe(`     stack`);
  });
});

describe("rich tool detail", () => {
  const call = (name: string, label: string, result: unknown): Call => ({ name, label, result });

  test("uses a diff fence for patch results", () => {
    const detail = richToolDetail(call("apply_patch", "patch", {
      details: { diff: "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new" },
    }), "/repo");
    expect(detail.source).toBe("diff");
    expect(detail.markdown.startsWith("````diff\n")).toBe(true);
    expect(detail.markdown).toContain("+new");
  });

  test("fences bash stdout and infers language from the read path", () => {
    const bash = richToolDetail(call("bash", "wc -l", { stdout: "3 files" }), "/repo");
    expect(bash.source).toBe("code");
    expect(bash.markdown.startsWith("````bash\n")).toBe(true);
    const read = richToolDetail(call("read", "/repo/src/a.ts", { content: "export const a = 1;" }), "/repo");
    expect(read.markdown.startsWith("````typescript\n")).toBe(true);
  });

  test("reads Pi's content blocks as plain text", () => {
    const detail = richToolDetail(call("read", "/repo/a.ts", {
      content: [{ type: "text", text: "line 1\nline 2" }],
    }), "/repo");
    expect(detail.markdown).toContain("line 1\nline 2");
    expect(detail.markdown).not.toContain('"content"');
  });

  test("keeps written code fenced instead of interpreting it as Markdown", () => {
    const detail = richToolDetail(call("write", "/repo/a.py", "# comment\nprint(1)"), "/repo");
    expect(detail.source).toBe("code");
    expect(detail.markdown.startsWith("````python\n")).toBe(true);
  });

  test("strips terminal escapes before rendering tool text", () => {
    const detail = richToolDetail(call("bash", "echo", { stdout: "\u001b[31mred\u001b[0m\n\u001b]8;;https://example.test\u0007link\u001b]8;;\u0007" }), "/repo");
    expect(detail.markdown).not.toContain("\u001b");
    expect(detail.markdown).toContain("red");
    expect(detail.markdown).toContain("link");
  });

  test("renders the written content, not the success receipt", () => {
    const detail = richToolDetail({
      name: "write", label: "/repo/a.py", args: { path: "/repo/a.py", content: "print(1)" },
      result: { content: [{ type: "text", text: "Successfully wrote to /repo/a.py" }] },
    }, "/repo");
    expect(detail.markdown).toContain("print(1)");
    expect(detail.markdown).toContain("````python");
    expect(detail.markdown).not.toContain("Successfully wrote");
  });

  test("strips terminal escapes from diff fields", () => {
    const detail = richToolDetail(call("apply_patch", "patch", {
      details: { diff: "\u001b[31m--- a/x\u001b[0m\n+++ b/x\n@@ -1 +1 @@\n-old\n+new" },
    }), "/repo");
    expect(detail.markdown).not.toContain("\u001b");
    expect(detail.markdown).toContain("+new");
  });

  test("leads with the full command when the row clipped a chain", () => {
    const detail = richToolDetail(call("bash", "wc -l src/*.ts test/*.ts && echo done", { stdout: "3440 total" }), "/repo");
    expect(detail.markdown.startsWith("$ wc -l src/*.ts test/*.ts && echo done\n")).toBe(true);
    expect(detail.markdown).toContain("3440 total");
  });

  test("caps oversized results", () => {
    const detail = richToolDetail(call("bash", "cat big.log", { stdout: "x".repeat(40_100) }), "/repo");
    expect(detail.markdown).toContain("truncated (100 chars omitted)");
    expect(detail.markdown.length).toBeLessThan(40_200);
  });
  test("does not render rich detail for an empty result", () => {
    const view: SegmentView = {
      id: "t", calls: [{ id: "a", name: "bash", label: "cmd", folded: true, result: undefined }],
      thoughts: [], thinkingMs: 0, durationMs: 0, live: false, thinkingActive: false, thinkingSegmentMs: 0,
      running: [], settled: true,
    };
    expect(formatActionRows(view, style).map((row) => row.hasRich)).toEqual([false]);
    const image: SegmentView = { ...view, calls: [{ id: "i", name: "read", label: "a.png", folded: true, result: { content: [{ type: "image", data: "AAAA", mimeType: "image/png" }] } }] };
    expect(formatActionRows(image, style).map((row) => row.hasRich)).toEqual([false]);
    const empty: SegmentView = { ...view, calls: [{ id: "e", name: "read", label: "empty", folded: true, result: { details: {} } }] };
    expect(formatActionRows(empty, style).map((row) => row.hasRich)).toEqual([false]);
  });
});

describe("dead renderer", () => {
  test("src no longer references formatExpandedLines", () => {
    const dir = new URL("../src/", import.meta.url);
    const hits = readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) => readFileSync(new URL(file, dir), "utf8").includes("formatExpandedLines"));
    expect(hits).toEqual([]);
  });
});
