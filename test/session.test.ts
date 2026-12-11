import { describe, expect, test } from "bun:test";
import { formatActionRows, formatTurnLine, pastVerbFor, type Style, type ViewEvent } from "../src/format.ts";
import { TurnFoldSession } from "../src/session.ts";
import type { FoldMode } from "../src/format.ts";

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

function makeSession(mode: FoldMode = "smart") {
  let clock = 1_000_000;
  let seq = 0;
  const entries: any[] = [];
  const session = new TurnFoldSession({
    appendEntry: (customType, data) => {
      entries.push({ type: "custom", customType, data });
    },
    getEntries: () => entries,
    now: () => clock,
    nextId: () => `id${++seq}`,
    cwd: () => "/repo",
    mode,
  });
  return {
    session,
    entries,
    advance(ms: number) {
      clock += ms;
    },
    of(customType: string) {
      return entries.filter((entry) => entry.customType === customType);
    },
  };
}

describe("turn fold session", () => {
  test("keeps the whole thinking block, not a truncated tail", () => {
    const h = makeSession("smart");
    const text = Array.from({ length: 12 }, (_, i) => `line ${i + 1} ${"x".repeat(300)}`).join("\n");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: text }]);
    h.advance(2000);
    h.session.endAssistantMessage(10, [{ type: "thinking", thinking: text }]);
    h.entries.push({ type: "message", message: { role: "assistant", timestamp: 10, content: [{ type: "thinking", thinking: text }] } });
    h.session.settle(false);

    const final = h.of("turn-fold-final")[0].data;
    expect(final.thoughts).toBeUndefined();
    expect(final.msgs).toEqual([10]);

    const resumed = new TurnFoldSession({
      appendEntry: () => {},
      getEntries: () => h.entries,
      now: () => 2_000_000,
      nextId: () => "x",
      cwd: () => "/repo",
      mode: "smart",
    });
    expect(resumed.resolve(final.id)?.thoughts).toEqual([text]);
  });

  test("folds a smart read turn into a final and a duration ledger line", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: "look\ncloser" }]);
    h.advance(4000);
    h.session.endAssistantMessage(10, [
      { type: "thinking", thinking: "look\ncloser" },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/src/a.ts" } },
    ]);
    h.session.toolStart("t1", "read", { path: "/repo/src/a.ts" });
    h.advance(200);
    h.session.toolEnd(
      "t1",
      "read",
      { content: [{ type: "text", text: "line1\nline2" }] },
      false,
      200,
    );
    h.session.settle(false);

    // The summary entry is placed during the turn but stays invisible until it settles.
    expect(h.of("turn-fold-summary")).toHaveLength(1);
    const finals = h.of("turn-fold-final");
    const durations = h.of("turn-fold-duration");
    expect(finals).toHaveLength(1);
    expect(durations).toHaveLength(1);
    expect(durations[0].data.stats).toMatchObject({ read: 1, commands: 0, failed: 0 });

    const final = finals[0].data;
    expect(final.v).toBe(3);
    expect(final.calls).toHaveLength(1);
    expect(final.calls[0]).toMatchObject({
      name: "read",
      folded: true,
      ms: 200,
      preview: "line1",
    });
    expect(final.thoughts).toBeUndefined();
    expect(final.msgs).toEqual([10]);
    expect(final.thinkingMs).toBe(4000);
    // Tool payloads stay in the session messages, not in the fold entry.
    expect(final.calls[0].result).toBeUndefined();
    expect(final.calls[0].args).toBeUndefined();

    const view = h.session.resolve(final.id);
    expect(view?.live).toBe(false);
    expect(view?.calls[0].preview).toBe("line1");

    const line = formatTurnLine(view!, style)!;
    expect(line).toStartWith(`✻ ${pastVerbFor("id1")} for 4s · Thought for 4s · Read `);
    expect(line).toContain("done ");
  });

  test("smart mode folds a bash-only turn like Claude Code", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "b1", name: "bash", arguments: { command: "npm test" } },
    ]);
    h.session.toolStart("b1", "bash", { command: "npm test" });
    expect(h.session.status()).toMatchObject({ id: "id1", elapsedMs: 0, thinkingMs: 0 });

    h.advance(100);
    h.session.toolEnd("b1", "bash", { content: [{ type: "text", text: "PASS" }] }, false, 100);
    h.session.settle(false);

    expect(h.of("turn-fold-summary")).toHaveLength(1);
    const final = h.of("turn-fold-final")[0].data;
    expect(final.calls[0]).toMatchObject({ name: "bash", folded: true });
    const duration = h.of("turn-fold-duration")[0].data;
    expect(duration.stats).toMatchObject({ commands: 1, failed: 0 });
    const view = h.session.resolve(duration.id)!;
    expect(h.session.hasSummary(duration.id)).toBe(true);
    expect(formatTurnLine(view, style)).toContain("Ran npm test");
  });

  test("an expanded fold renders the stored tool result", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/src/a.ts" } },
    ]);
    h.session.toolStart("t1", "read", { path: "/repo/src/a.ts" });
    h.session.toolEnd("t1", "read", { content: [{ type: "text", text: "line1\nline2" }] }, false, 20);
    h.session.settle(false);

    const view = h.session.resolve(h.of("turn-fold-final")[0].data.id)!;
    const lines = formatActionRows(view, style, "/repo").flatMap((row) => [row.label, ...row.detail]);
    expect(lines.some((line) => line.includes("Read 2 lines"))).toBe(true);
    expect(lines.some((line) => line.includes("line2"))).toBe(true);
  });

  test("reload rehydrates tool arguments and results from the session messages", () => {
    const entries: any[] = [
      {
        type: "message",
        message: {
          role: "assistant",
          timestamp: 10,
          content: [
            { type: "thinking", thinking: "look" },
            { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/src/a.ts" } },
          ],
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "t1",
          toolName: "read",
          content: [{ type: "text", text: "line1\nline2" }],
          isError: false,
        },
      },
      {
        type: "custom",
        customType: "turn-fold-final",
        data: {
          v: 3,
          id: "old",
          calls: [{ id: "t1", name: "read", label: "src/a.ts", folded: true, preview: "line1" }],
          thinkingMs: 2000,
          durationMs: 3000,
          msgs: [10],
        },
      },
    ];
    const resumed = new TurnFoldSession({
      appendEntry: () => {},
      getEntries: () => entries,
      now: () => 2_000_000,
      nextId: () => "x",
      cwd: () => "/repo",
      mode: "smart",
    });

    const view = resumed.resolve("old")!;
    expect(view.thoughts).toEqual(["look"]);
    expect(view.calls[0].args).toMatchObject({ path: "/repo/src/a.ts" });
    expect(view.calls[0].result).toMatchObject({ toolCallId: "t1" });
    expect(formatActionRows(view, style, "/repo").flatMap((row) => [row.label, ...row.detail]).some((line) => line.includes("line2"))).toBe(true);
  });

  test("a final indexed after its messages still rehydrates from them", () => {
    const entries: any[] = [
      {
        type: "message",
        message: {
          role: "assistant", timestamp: 10,
          content: [
            { type: "thinking", thinking: "look" },
            { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/src/a.ts" } },
          ],
        },
      },
      {
        type: "message",
        message: { role: "toolResult", toolCallId: "t1", toolName: "read", content: [{ type: "text", text: "line1\nline2" }] },
      },
    ];
    const session = new TurnFoldSession({
      appendEntry: () => {}, getEntries: () => entries, now: () => 0, nextId: () => "x", cwd: () => "/repo", mode: "smart",
    });
    // Indexes the messages first, while no final exists yet.
    expect(session.resolve("late")).toBeUndefined();
    entries.push({
      type: "custom", customType: "turn-fold-final",
      data: {
        v: 3, id: "late", msgs: [10], thinkingMs: 2000, durationMs: 3000,
        calls: [{ id: "t1", name: "read", label: "src/a.ts", folded: true, preview: "line1" }],
      },
    });

    const view = session.resolve("late")!;
    expect(view.thoughts).toEqual(["look"]);
    expect(view.calls[0].args).toMatchObject({ path: "/repo/src/a.ts" });
    expect(view.calls[0].result).toMatchObject({ toolCallId: "t1" });
  });

  test("a closed row-only turn never advertises an empty fold", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "e1", name: "edit", arguments: { path: "/repo/a.ts" } },
    ]);
    h.session.toolStart("e1", "edit", { path: "/repo/a.ts" });
    h.session.startUserMessage();
    h.advance(50);
    h.session.toolEnd("e1", "edit", { content: [{ type: "text", text: "ok" }] }, false, 50);

    const duration = h.of("turn-fold-duration")[0].data;
    expect(duration.stats).toMatchObject({ updated: 1, failed: 0 });
    expect(h.of("turn-fold-final")).toHaveLength(0);
    // The bar exists for every turn now, even when nothing folds into it.
    expect(h.session.hasSummary(duration.id)).toBe(true);
    const view = h.session.resolve(duration.id)!;
    expect(view.settled).toBe(true);
    expect(view.stats).toMatchObject({ updated: 1 });
    expect(formatTurnLine(view, style)).toContain("1 file updated");
  });

  test("compact mode folds a bash-only turn", () => {
    const h = makeSession("compact");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "b1", name: "bash", arguments: { command: "npm test" } },
    ]);
    h.session.toolStart("b1", "bash", { command: "npm test" });
    h.session.toolEnd("b1", "bash", { content: [{ type: "text", text: "PASS" }] }, false, 100);
    h.session.settle(false);

    expect(h.of("turn-fold-summary")).toHaveLength(1);
    const final = h.of("turn-fold-final")[0].data;
    expect(final.calls[0].folded).toBe(true);
    expect(h.of("turn-fold-duration")[0].data.stats).toMatchObject({ commands: 1 });

    const view = h.session.resolve(final.id)!;
    expect(formatTurnLine(view, style)).toContain("Ran npm test");
  });

  test("a settled turn carries its ledger stats in memory", () => {
    const h = makeSession("compact");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "e1", name: "edit", arguments: { path: "/repo/a.ts" } },
    ]);
    h.session.toolStart("e1", "edit", { path: "/repo/a.ts" });
    h.advance(50);
    h.session.toolEnd("e1", "edit", { content: [{ type: "text", text: "ok" }] }, false, 50);
    h.session.settle(false);

    // The in-memory final carries the same ledger facts as the duration entry.
    const final = h.of("turn-fold-final")[0].data;
    const view = h.session.resolve(final.id)!;
    expect(view.stats).toMatchObject({ updated: 1 });
    expect(h.of("turn-fold-duration")[0].data.stats).toMatchObject({ updated: 1 });
  });

  test("routes a tool completion from a superseded turn to its own turn", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/a.ts" } },
    ]);
    h.session.toolStart("t1", "read", { path: "/repo/a.ts" });

    h.session.startUserMessage();
    h.session.startAssistantMessage(20);
    h.session.endAssistantMessage(20, [{ type: "text", text: "done" }]);

    h.advance(50);
    h.session.toolEnd("t1", "read", { content: [{ type: "text", text: "a" }] }, false, 50);
    h.session.settle(false);

    const finals = h.of("turn-fold-final");
    expect(finals).toHaveLength(1);
    expect(finals[0].data.turnId).toBe("id1");
    expect(h.of("turn-fold-duration")).toHaveLength(2);
  });

  test("a declared-but-not-started tool keeps a superseded turn open until settle", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/a.ts" } },
    ]);
    h.session.startUserMessage();

    expect(h.of("turn-fold-duration")).toHaveLength(0);
    h.session.settle(false);
    expect(h.of("turn-fold-duration")).toHaveLength(1);
    expect(h.of("turn-fold-final")).toHaveLength(0);
  });

  test("status reports the thinking clock, then the running tool", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: "hmm" }]);

    h.advance(1200);
    expect(h.session.status()).toMatchObject({ id: "id1", elapsedMs: 1200, thinkingMs: 1200, thinkingActive: true });

    h.advance(11000);
    expect(h.session.status()).toMatchObject({ id: "id1", elapsedMs: 12200, thinkingMs: 12200, thinkingActive: true });

    h.session.toolStart("t1", "read", { path: "/repo/a.ts" });
    // The block closed with the tool call; its end time anchors the byline's 2s `thought for` tail
    // (the fake clock starts at 1_000_000).
    expect(h.session.status()).toMatchObject({ thinkingActive: false, thinkingEndedAt: 1_012_200 });
    h.advance(500);
    expect(h.session.status()).toMatchObject({ id: "id1", elapsedMs: 12700, thinkingMs: 12200 });

    h.session.toolEnd("t1", "read", { content: [{ type: "text", text: "x" }] }, false, 500);
    // The line stays up until the turn settles; it must not fall back to pi's default mid-turn.
    expect(h.session.status()).toMatchObject({ id: "id1", elapsedMs: 12700, thinkingMs: 12200 });

    h.session.settle(false);
    expect(h.session.status()).toBeUndefined();
  });

  test("resolves legacy v2 and v1 final entries", () => {
    const h = makeSession("smart");
    h.entries.push(
      {
        type: "custom",
        customType: "turn-fold-final",
        data: {
          v: 2,
          id: "old",
          calls: [{ name: "bash", label: "npm test", ms: 100, preview: "PASS" }],
          thoughts: ["x"],
          thinkingMs: 2000,
          duration: 3000,
        },
      },
      {
        type: "custom",
        customType: "turn-fold-final",
        data: {
          id: "old-live",
          calls: [],
          thoughts: ["y"],
          thinkingMs: 1000,
          runningCalls: [{ name: "read", label: "a.ts" }],
          thinkingActive: true,
        },
      },
    );

    const old = h.session.resolve("old")!;
    expect(old.live).toBe(false);
    expect(old.durationMs).toBe(3000);
    expect(old.calls[0].preview).toBe("PASS");

    const live = h.session.resolve("old-live")!;
    expect(live.live).toBe(true);
    expect(live.running).toEqual([{ name: "read", label: "a.ts", folded: true }]);
    expect(h.session.resolve("missing")).toBeUndefined();
  });

  test("resolves a persisted final after a new session starts", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: "look" }]);
    h.advance(2000);
    h.session.endAssistantMessage(10, [
      { type: "thinking", thinking: "look" },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/a.ts" } },
    ]);
    h.session.toolStart("t1", "read", { path: "/repo/a.ts" });
    h.session.toolEnd("t1", "read", { content: [{ type: "text", text: "a" }] }, false, 10);
    h.entries.push({ type: "message", message: { role: "assistant", timestamp: 10, content: [{ type: "thinking", thinking: "look" }] } });
    h.session.settle(false);

    const final = h.of("turn-fold-final")[0].data;
    const resumed = new TurnFoldSession({
      appendEntry: () => {},
      getEntries: () => h.entries,
      now: () => 2_000_000,
      nextId: () => "x",
      cwd: () => "/repo",
      mode: "smart",
    });
    const view = resumed.resolve(final.id)!;
    expect(view.live).toBe(false);
    expect(view.calls).toHaveLength(1);
    expect(view.thoughts).toEqual(["look"]);
  });

  test("persists the interleaved timeline across reloads", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: "first" }]);
    h.session.endAssistantMessage(10, [
      { type: "thinking", thinking: "first" },
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "/repo/a.ts" } },
    ]);
    h.session.toolStart("t1", "read", { path: "/repo/a.ts" });
    h.session.toolEnd("t1", "read", { content: [{ type: "text", text: "a" }] }, false, 10);
    h.session.startAssistantMessage(11);
    h.session.updateAssistantMessage(11, [{ type: "thinking", thinking: "second" }]);
    h.session.endAssistantMessage(11, [{ type: "thinking", thinking: "second" }]);
    h.entries.push(
      { type: "message", message: { role: "assistant", timestamp: 10, content: [{ type: "thinking", thinking: "first" }] } },
      { type: "message", message: { role: "assistant", timestamp: 11, content: [{ type: "thinking", thinking: "second" }] } },
    );
    h.session.settle(false);

    const expected: ViewEvent[] = [
      { type: "thought", index: 0 }, { type: "call", id: "t1" }, { type: "thought", index: 1 },
    ];
    const final = h.of("turn-fold-final")[0].data;
    expect(final.events).toEqual(expected);

    const resumed = new TurnFoldSession({
      appendEntry: () => {},
      getEntries: () => h.entries,
      now: () => 2_000_000,
      nextId: () => "x",
      cwd: () => "/repo",
      mode: "smart",
    });
    const view = resumed.resolve(final.id)!;
    expect(view.events).toEqual(expected);
    const labels = formatActionRows(view, style).map((row) => row.label);
    expect(labels).toHaveLength(3);
    expect(labels[0]).toContain("first");
    expect(labels[1]).toContain("Read");
    expect(labels[2]).toContain("second");
  });

  test("a turn with no assistant activity has no duration line", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.settle(false);
    expect(h.entries).toHaveLength(0);
  });

  test("an aborted turn marks its duration and interrupts running tools", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: "plan" }]);
    h.advance(1000);
    h.session.toolStart("t1", "bash", { command: "sleep 10" });
    h.session.settle(true);

    const final = h.of("turn-fold-final")[0].data;
    expect(final.calls[0]).toMatchObject({
      name: "bash",
      preview: "interrupted",
      folded: true,
    });
    expect(h.of("turn-fold-duration")[0].data.aborted).toBe(true);
  });

  test("mode changes apply to new turns only", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "e1", name: "edit", arguments: { path: "/repo/one.ts" } },
    ]);
    h.session.toolStart("e1", "edit", { path: "/repo/one.ts" });
    h.session.toolEnd("e1", "edit", { content: [{ type: "text", text: "ok" }] }, false, 10);

    h.session.setMode("compact");
    h.session.startUserMessage();
    h.session.startAssistantMessage(20);
    h.session.endAssistantMessage(20, [
      { type: "toolCall", id: "e2", name: "edit", arguments: { path: "/repo/two.ts" } },
    ]);
    h.session.toolStart("e2", "edit", { path: "/repo/two.ts" });
    h.session.toolEnd("e2", "edit", { content: [{ type: "text", text: "ok" }] }, false, 10);
    h.session.settle(false);

    expect(h.of("turn-fold-summary")).toHaveLength(2);
    const finals = h.of("turn-fold-final");
    expect(finals).toHaveLength(1);
    expect(finals[0].data.calls[0]).toMatchObject({ name: "edit", folded: true });

    h.session.setMode("off");
    h.session.startUserMessage();
    h.session.startAssistantMessage(30);
    h.session.endAssistantMessage(30, [
      { type: "toolCall", id: "r1", name: "read", arguments: { path: "/repo/a.ts" } },
    ]);
    h.session.toolStart("r1", "read", { path: "/repo/a.ts" });
    h.session.toolEnd("r1", "read", { content: [{ type: "text", text: "x" }] }, false, 10);
    h.session.settle(false);

    // Mode "off" turns never place a summary; the smart and compact lines remain.
    expect(h.of("turn-fold-summary")).toHaveLength(2);
    expect(h.of("turn-fold-final")).toHaveLength(1);
  });

  test("thinking-only turn places its fold line at the first assistant step", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    // The line exists and is live from the first assistant step on, not at settle.
    expect(h.of("turn-fold-summary")).toHaveLength(1);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: "plan" }]);
    expect(h.of("turn-fold-summary")).toHaveLength(1);

    h.advance(3000);
    h.session.updateAssistantMessage(10, [
      { type: "thinking", thinking: "plan" },
      { type: "text", text: "Here is the answer." },
    ]);
    expect(h.of("turn-fold-summary")).toHaveLength(1);

    h.session.endAssistantMessage(10, [
      { type: "thinking", thinking: "plan" },
      { type: "text", text: "Here is the answer." },
    ]);
    expect(h.of("turn-fold-summary")).toHaveLength(1);
    expect(h.session.resolve("id1")?.settled).toBe(false);

    h.session.settle(false);
    expect(h.session.resolve("id1")?.settled).toBe(true);
  });

  test("thinking updates the fold line but writes no tool rows", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: "plan" }]);
    h.advance(3000);
    h.session.updateAssistantMessage(10, [
      { type: "thinking", thinking: "plan" },
      { type: "toolCall", id: "r1", name: "read", arguments: { path: "/repo/src/a.ts" } },
    ]);
    expect(h.of("turn-fold-summary")).toHaveLength(1);
    expect(h.session.resolve("id1")?.thoughts).toEqual(["plan"]);
  });

  test("one user turn yields one final across all assistant steps", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "r1", name: "read", arguments: { path: "/repo/src/a.ts" } },
    ]);
    h.session.toolStart("r1", "read", { path: "/repo/src/a.ts" });
    h.session.toolEnd("r1", "read", { content: [{ type: "text", text: "ok" }] }, false, 20);

    // Step 2 belongs to the same user turn: the summary placeholder is placed above its
    // answer, but no final or duration line is written before the turn settles.
    h.session.startAssistantMessage(20);
    h.session.endAssistantMessage(20, [
      { type: "toolCall", id: "r2", name: "read", arguments: { path: "/repo/src/b.ts" } },
    ]);
    h.session.toolStart("r2", "read", { path: "/repo/src/b.ts" });
    h.session.toolEnd("r2", "read", { content: [{ type: "text", text: "ok" }] }, false, 20);

    // The placeholder is placed at the turn's first assistant step and stays live.
    expect(h.of("turn-fold-summary")).toHaveLength(1);
    expect(h.of("turn-fold-final")).toHaveLength(0);

    h.session.settle(false);
    expect(h.of("turn-fold-summary")).toHaveLength(1);
    const finals = h.of("turn-fold-final");
    expect(finals).toHaveLength(1);
    expect(finals[0].data.calls).toHaveLength(2);
    expect(finals[0].data.calls.map((call: any) => call.label)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  test("a running unfolded tool does not keep a finished read fold live", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "r1", name: "read", arguments: { path: "/repo/src/a.ts" } },
      { type: "toolCall", id: "e1", name: "edit", arguments: { path: "/repo/src/a.ts" } },
    ]);
    h.session.toolStart("r1", "read", { path: "/repo/src/a.ts" });
    const id = "id1"; // the turn created by startUserMessage
    expect(h.session.resolve(id)?.live).toBe(true);

    h.session.toolEnd("r1", "read", { content: [{ type: "text", text: "ok" }] }, false, 20);
    h.session.toolStart("e1", "edit", { path: "/repo/src/a.ts" });
    expect(h.session.resolve(id)?.live).toBe(false);
    expect(h.session.status()).toMatchObject({ id: "id1" });
  });
});
