import { describe, expect, test } from "bun:test";
import { BULLET, formatSummaryLine, type Style } from "../src/format.ts";
import { TurnFoldSession } from "../src/session.ts";
import type { FoldMode } from "../src/tools.ts";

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
  test("folds a smart read turn into a summary, a final, and a duration", () => {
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

    const summaries = h.of("turn-fold-summary");
    const finals = h.of("turn-fold-final");
    const durations = h.of("turn-fold-duration");
    expect(summaries).toHaveLength(1);
    expect(finals).toHaveLength(1);
    expect(durations).toHaveLength(1);

    const final = finals[0].data;
    expect(final.v).toBe(3);
    expect(final.id).toBe(summaries[0].data.id);
    expect(final.calls).toHaveLength(1);
    expect(final.calls[0]).toMatchObject({
      name: "read",
      folded: true,
      ms: 200,
      preview: "line1",
    });
    expect(final.thoughts).toEqual(["look", "closer"]);
    expect(final.thinkingMs).toBe(4000);

    const view = h.session.resolve(final.id);
    expect(view?.live).toBe(false);
    expect(view?.calls[0].preview).toBe("line1");

    const line = formatSummaryLine(view!, {
      live: false,
      expanded: false,
      style,
      hint: "ctrl+o to expand",
    });
    expect(line).toBe(`${BULLET} Thought for 4s, read 1 file (ctrl+o to expand)`);
  });

  test("smart mode keeps a bash-only turn out of the fold", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "b1", name: "bash", arguments: { command: "npm test" } },
    ]);
    h.session.toolStart("b1", "bash", { command: "npm test" });
    expect(h.session.status()).toMatchObject({
      kind: "tool",
      name: "bash",
      label: "npm test",
    });

    h.advance(100);
    h.session.toolEnd("b1", "bash", { content: [{ type: "text", text: "PASS" }] }, false, 100);
    h.session.settle(false);

    expect(h.of("turn-fold-summary")).toHaveLength(0);
    expect(h.of("turn-fold-final")).toHaveLength(0);
    expect(h.of("turn-fold-duration")).toHaveLength(1);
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

    const view = h.session.resolve(final.id)!;
    const line = formatSummaryLine(view, {
      live: false,
      expanded: false,
      style,
      hint: "",
    });
    expect(line).toBe(`${BULLET} ran 1 shell command`);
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
    expect(h.session.status()).toMatchObject({
      kind: "thinking",
      label: "Thinking",
      elapsedMs: 1200,
    });

    h.advance(11000);
    expect(h.session.status()).toMatchObject({
      kind: "thinking",
      label: "Still thinking",
      elapsedMs: 12200,
    });

    h.session.toolStart("t1", "read", { path: "/repo/a.ts" });
    h.advance(500);
    expect(h.session.status()).toMatchObject({
      kind: "tool",
      name: "read",
      label: "a.ts",
      elapsedMs: 500,
    });

    h.session.toolEnd("t1", "read", { content: [{ type: "text", text: "x" }] }, false, 500);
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
    expect(view.thoughts.length).toBeGreaterThan(0);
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
      folded: false,
    });
    expect(h.of("turn-fold-duration")[0].data.aborted).toBe(true);
  });

  test("mode changes apply to new turns only", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "b1", name: "bash", arguments: { command: "one" } },
    ]);
    h.session.toolStart("b1", "bash", { command: "one" });
    h.session.toolEnd("b1", "bash", { content: [{ type: "text", text: "ok" }] }, false, 10);

    h.session.setMode("compact");
    h.session.startUserMessage();
    h.session.startAssistantMessage(20);
    h.session.endAssistantMessage(20, [
      { type: "toolCall", id: "b2", name: "bash", arguments: { command: "two" } },
    ]);
    h.session.toolStart("b2", "bash", { command: "two" });
    h.session.toolEnd("b2", "bash", { content: [{ type: "text", text: "ok" }] }, false, 10);
    h.session.settle(false);

    expect(h.of("turn-fold-summary")).toHaveLength(1);
    const finals = h.of("turn-fold-final");
    expect(finals).toHaveLength(1);
    expect(finals[0].data.calls[0]).toMatchObject({ name: "bash", folded: true });

    h.session.setMode("off");
    h.session.startUserMessage();
    h.session.startAssistantMessage(30);
    h.session.endAssistantMessage(30, [
      { type: "toolCall", id: "r1", name: "read", arguments: { path: "/repo/a.ts" } },
    ]);
    h.session.toolStart("r1", "read", { path: "/repo/a.ts" });
    h.session.toolEnd("r1", "read", { content: [{ type: "text", text: "x" }] }, false, 10);
    h.session.settle(false);

    expect(h.of("turn-fold-summary")).toHaveLength(1);
    expect(h.of("turn-fold-final")).toHaveLength(1);
  });

  test("thinking-only assistant message stays in status bar until the next step", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.updateAssistantMessage(10, [{ type: "thinking", thinking: "plan" }]);
    expect(h.of("turn-fold-summary")).toHaveLength(0);

    h.advance(3000);
    h.session.updateAssistantMessage(10, [
      { type: "thinking", thinking: "plan" },
      { type: "text", text: "Here is the answer." },
    ]);
    // Pure text replies do not need a fold placeholder beside the answer.
    expect(h.of("turn-fold-summary")).toHaveLength(0);
  });

  test("thinking fold lands once above the first tool of a step", () => {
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
  });

  test("finalizes an idle prior segment when the next assistant step starts", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "r1", name: "read", arguments: { path: "/repo/src/a.ts" } },
    ]);
    h.session.toolStart("r1", "read", { path: "/repo/src/a.ts" });
    h.session.toolEnd("r1", "read", { content: [{ type: "text", text: "ok" }] }, false, 20);

    // Step 2 starts in the same turn; step 1 is already idle so it finalizes.
    h.session.startAssistantMessage(20);
    expect(h.of("turn-fold-final")).toHaveLength(1);
    expect(h.of("turn-fold-final")[0].data.calls[0].label).toBe("src/a.ts");
  });

  test("a running unfolded tool does not keep a finished read fold live", () => {
    const h = makeSession("smart");
    h.session.startUserMessage();
    h.session.startAssistantMessage(10);
    h.session.endAssistantMessage(10, [
      { type: "toolCall", id: "r1", name: "read", arguments: { path: "/repo/src/a.ts" } },
      { type: "toolCall", id: "b1", name: "bash", arguments: { command: "npm test" } },
    ]);
    h.session.toolStart("r1", "read", { path: "/repo/src/a.ts" });
    const id = h.of("turn-fold-summary")[0].data.id;
    expect(h.session.resolve(id)?.live).toBe(true);

    h.session.toolEnd("r1", "read", { content: [{ type: "text", text: "ok" }] }, false, 20);
    h.session.toolStart("b1", "bash", { command: "npm test" });
    expect(h.session.resolve(id)?.live).toBe(false);
    expect(h.session.status()).toMatchObject({ kind: "tool", name: "bash", label: "npm test" });
  });
});
