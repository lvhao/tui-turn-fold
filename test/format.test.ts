import { describe, expect, test } from "bun:test";
import {
  BULLET,
  formatDuration,
  formatDurationLine,
  formatExpandedLines,
  formatSummaryLine,
  formatThinking,
  formatToolCall,
  formatToolResult,
  summaryParts,
  thinkingPhase,
  type SegmentView,
  type Style,
} from "../src/format.ts";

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

describe("durations and thinking phases", () => {
  test("formats durations", () => {
    expect(formatDuration(400)).toBe("400ms");
    expect(formatDuration(4000)).toBe("4s");
    expect(formatDuration(60000)).toBe("1m");
    expect(formatDuration(65000)).toBe("1m 5s");
    expect(formatDuration(3_600_000)).toBe("1h");
  });

  test("uses Claude Code's long-thinking phases", () => {
    expect(thinkingPhase(5000)).toBe("Thinking");
    expect(thinkingPhase(12000)).toBe("Still thinking");
    expect(thinkingPhase(25000)).toBe("Thinking more");
    expect(thinkingPhase(35000)).toBe("Almost done thinking");
    expect(thinkingPhase(50000)).toBe("Deep in thought");
  });

  test("formats thinking labels", () => {
    expect(
      formatThinking(
        view({ thinkingMs: 4000, thoughts: ["look"], thinkingActive: false }),
        true,
        style,
      ),
    ).toBe("Thought for 4s");
    expect(
      formatThinking(
        view({ thinkingMs: 4000, thinkingActive: true, thinkingSegmentMs: 4000 }),
        true,
        style,
      ),
    ).toBe("Thinking for 4s");
    expect(
      formatThinking(
        view({ thinkingMs: 12000, thinkingActive: true, thinkingSegmentMs: 12000 }),
        true,
        style,
      ),
    ).toBe("still thinking");
    expect(formatThinking(view({ thoughts: ["x"] }), false, style)).toBe("Thought for 1s");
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
    expect(parts).toEqual(["read 1 file"]);
  });

  test("a bash-only view has no summary line", () => {
    const line = formatSummaryLine(
      view({ calls: [{ name: "bash", label: "npm test", folded: false }] }),
      { live: false, expanded: false, style, hint: "ctrl+o to expand" },
    );
    expect(line).toBeUndefined();
  });

  test("renders the bullet, thinking, counts, and hint", () => {
    const line = formatSummaryLine(
      view({
        calls: [{ name: "read", label: "a.ts", folded: true }],
        thoughts: ["look"],
        thinkingMs: 4000,
      }),
      { live: false, expanded: false, style, hint: "ctrl+o to expand" },
    );
    expect(line).toBe(`${BULLET} Thought for 4s, read 1 file (ctrl+o to expand)`);
  });

  test("omits the hint while expanded and adds a live ellipsis", () => {
    const line = formatSummaryLine(
      view({
        calls: [{ name: "read", label: "a.ts", folded: true }],
        live: true,
        thinkingActive: true,
        thinkingMs: 4000,
        thinkingSegmentMs: 4000,
      }),
      { live: true, expanded: true, style, hint: "ctrl+o to expand" },
    );
    expect(line).toContain("Thinking for 4s, reading 1 file…");
    expect(line).not.toContain("ctrl+o to expand");
  });

  test("counts only folded failures", () => {
    const line = formatSummaryLine(
      view({
        calls: [
          { name: "read", label: "a.ts", folded: true, error: true },
          { name: "bash", label: "npm test", folded: false, error: true },
        ],
      }),
      { live: false, expanded: false, style },
    );
    expect(line).toContain("1 failed");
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

  test("renders thinking-only fold with ∴ marker", () => {
    const line = formatSummaryLine(
      view({
        thoughts: ["plan"],
        thinkingMs: 4000,
      }),
      { live: false, expanded: false, style, hint: "ctrl+o to expand" },
    );
    expect(line).toBe("∴ Thought for 4s (ctrl+o to expand)");
  });

  test("ignores unfolded running agents in smart mode", () => {
    const parts = summaryParts(
      view({
        running: [{ name: "subagent", label: "review auth", folded: false }],
        calls: [{ name: "read", label: "a.ts", folded: true }],
      }),
      true,
      style,
    );
    expect(parts).toEqual(["reading 1 file"]);
  });

  test("legacy summaries pass through", () => {
    const line = formatSummaryLine(view({ summary: "old one-liner" }), {
      live: false,
      expanded: false,
      style,
    });
    expect(line).toBe("old one-liner");
  });
});

describe("tool rows", () => {
  test("formats a compact call line", () => {
    expect(formatToolCall("edit", "/repo/src/a.ts", "/repo", style)).toBe(
      `${BULLET} Update(src/a.ts)`,
    );
  });

  test("summarizes an edit from its diff", () => {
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
    expect(lines).toEqual(["  ⎿  Updated src/a.ts (+1 -1)"]);
  });

  test("expands an edit diff", () => {
    const lines = formatToolResult({
      name: "edit",
      result: { details: { diff: "@@ -1 +1 @@\n-old\n+new" } },
      args: { path: "/repo/src/a.ts" },
      isError: false,
      isPartial: false,
      expanded: true,
      style,
      cwd: "/repo",
    });
    expect(lines[0]).toContain("Updated src/a.ts (+1 -1)");
    expect(lines.some((line) => line.includes("+new"))).toBe(true);
    expect(lines.some((line) => line.includes("-old"))).toBe(true);
  });

  test("summarizes a write", () => {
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
    expect(lines).toEqual(["  ⎿  Wrote 3 lines to src/a.ts"]);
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
    expect(lines).toEqual(["  ⎿  Read 2 lines"]);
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
    expect(lines).toEqual(["  ⎿  Listed 3 entries"]);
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
    expect(lines).toEqual(["  ⎿  PASS 12 tests (+1 more lines)"]);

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
    expect(timed).toEqual(["  ⎿  PASS 12 tests (400ms)"]);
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
    expect(partial).toEqual(["  ⎿  running…"]);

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
    expect(failed).toEqual(["  ⎿  boom"]);
  });

  test("formats the post-turn line", () => {
    expect(formatDurationLine(18000, false, style)).toBe("✻ Worked for 18s");
    expect(formatDurationLine(3000, true, style)).toBe("✻ Interrupted after 3s");
  });

  test("the ledger line shows up to three counts and keeps failures", () => {
    const stats = { updated: 0, commands: 3, read: 12, searches: 2, listed: 0, failed: 1 };
    expect(formatDurationLine(134000, false, style, stats, "ctrl+o to expand")).toBe(
      "✻ Worked for 2m 14s · 3 commands · 1 failed · 12 files read (ctrl+o to expand)",
    );
    expect(
      formatDurationLine(1000, false, style, {
        updated: 1,
        commands: 1,
        read: 0,
        searches: 0,
        listed: 0,
        failed: 0,
      }),
    ).toBe("✻ Worked for 1s · 1 file updated · 1 command");
  });
});
