import { describe, expect, test } from "bun:test";
import {
  BULLET,
  formatActionRows,
  formatClock,
  formatDuration,
  formatExpandedLines,
  formatThinking,
  formatToolCall,
  formatToolResult,
  formatTurnLine,
  pastVerbFor,
  presentVerbFor,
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
    expect(formatDuration(400)).toBe("400ms");
    expect(formatDuration(4000)).toBe("4s");
    expect(formatDuration(60000)).toBe("1m");
    expect(formatDuration(65000)).toBe("1m 5s");
    expect(formatDuration(3_600_000)).toBe("1h");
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
    expect(line).toBe(`✻ ${pastVerbFor("t1")} for 4s · Thought for 4s, Read a.ts`);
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
    expect(line).toBe(`✻ ${presentVerbFor("t1")}… (4s) · Reading b.ts`);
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
    expect(line).toBe(`✻ ${pastVerbFor("t1")} for 18s · 2 files updated, 3 commands, 1 failed · done 1:42 PM`);
  });

  test("expanded lines show thoughts and folded calls only", () => {
    const lines = formatExpandedLines(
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
    expect(lines.some((line) => line.includes("look"))).toBe(true);
    expect(lines.some((line) => line.includes(`Read(a.ts)`))).toBe(true);
    expect(lines.some((line) => line.includes("line1"))).toBe(true);
    expect(lines.some((line) => line.includes("Bash"))).toBe(false);
  });

  test("expanded lines render a multi-line thought as separate rows", () => {
    const lines = formatExpandedLines(view({ thoughts: ["plan\n\nstep two"] }), style);
    const rows = lines.filter((line) => line.includes("plan") || line.includes("step two"));
    expect(rows).toHaveLength(2);
  });

  test("expanded lines put the newest step at the top", () => {
    const lines = formatExpandedLines(
      view({
        thoughts: ["older plan", "newer plan"],
        calls: [
          { name: "read", label: "a.ts", folded: true, preview: "a" },
          { name: "read", label: "b.ts", folded: true, preview: "b" },
        ],
      }),
      style,
    );
    const reads = lines.filter((line) => line.includes("Read("));
    expect(reads[0]).toContain("b.ts");
    expect(reads[1]).toContain("a.ts");
    const thoughts = lines.filter((line) => line.includes("plan"));
    expect(thoughts[0]).toContain("newer plan");
    expect(thoughts[1]).toContain("older plan");
  });

  test("expanded lines keep a running tool above finished calls", () => {
    const lines = formatExpandedLines(
      view({
        calls: [{ name: "read", label: "a.ts", folded: true, preview: "a" }],
        running: [{ name: "bash", label: "npm test", folded: true }],
      }),
      style,
    );
    const head = lines.findIndex((line) => line.includes("Bash("));
    const call = lines.findIndex((line) => line.includes("Read("));
    expect(head).toBeGreaterThanOrEqual(0);
    expect(head).toBeLessThan(call);
  });

  test("lists one row per action, with detail held back for the second click", () => {
    const v = view({ calls: [{ name: "read", label: "a.ts", result: "one\ntwo\nthree" }], thoughts: ["plan"] });
    const rows = formatActionRows(v, style);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.detail.length).toBeGreaterThan(0);
    expect(rows[0]!.detail.join("\n")).toContain("three");
    expect(rows[1]!.label).toContain("plan");
    expect(rows[1]!.detail).toEqual([]);
  });

  test("the action ledger carries duration, failure and running state", () => {
    const rows = formatActionRows(view({
      calls: [
        { name: "read", label: "a.ts", ms: 120 },
        { name: "bash", label: "npm test", error: true, ms: 900 },
        { name: "ls", label: "src" },
      ],
      running: [{ name: "grep", label: "TODO" }],
    }), style);
    expect(rows[0]!.meta).toBe("running…");
    expect(rows[1]!.meta).toBeUndefined();
    expect(rows[2]!.meta).toBe("failed");
    expect(rows[3]!.meta).toBe("120ms");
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
    expect(rows[0]!.label).toBe("  │ plan");
    expect(rows[0]!.detail).toEqual(["  │ step two", "", "  │ step four"]);
  });

  test("a single-line thought has nothing to open", () => {
    const rows = formatActionRows(view({ thoughts: ["only line"] }), style);
    expect(rows[0]!.label).toBe("  │ only line");
    expect(rows[0]!.detail).toEqual([]);
  });

  test("strips terminal escapes and hyperlinks from thinking", () => {
    const rows = formatActionRows(view({
      thoughts: ["\u001b[2Jplan \u001b[31mred\u001b[0m", "line\u001b]8;;https://evil.example\u001b\\click\u001b]8;;\u001b\\"],
    }), style);
    const output = rows.flatMap((row) => [row.label, ...row.detail]).join("\n");
    expect(output).not.toContain("\u001b");
    expect(output).not.toContain("evil.example");
    expect(output).toContain("plan red");
    expect(output).toContain("click");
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
    expect(rows[0]!.detail[0]).toBe(`  ${R}boom`);
    expect(rows[0]!.detail.join("\n")).not.toContain("failed");
  });

  test("a failed call without a result does not repeat `failed in`", () => {
    const rows = formatActionRows(view({
      calls: [{ name: "bash", label: "npm test", error: true, ms: 900, preview: "boom" }],
    }), style);
    expect(rows[0]!.meta).toBe("failed");
    expect(rows[0]!.detail).toEqual([`  ${R}boom`]);
  });

  test("caps the thinking an expanded bar prints", () => {
    const long = Array.from({ length: 45 }, (_, i) => `line ${i}`).join("\n");
    const wide = "x".repeat(400);
    const lines = formatExpandedLines(
      view({ thoughts: [...Array.from({ length: 13 }, (_, i) => `thought ${i}`), long, wide] }),
      style,
    );
    // The newest blocks are kept; the older ones collapse into one marker.
    expect(lines.some((l) => l.includes("… +3 earlier thoughts"))).toBe(true);
    expect(lines.some((l) => l.includes("… +5 lines"))).toBe(true);
    expect(lines.some((l) => l.includes("x".repeat(299)))).toBe(true);
    expect(lines.every((l) => l.length < 400)).toBe(true);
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
