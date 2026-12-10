import { describe, expect, test } from "bun:test";
import { foldEntry } from "../src/index.ts";
import { formatActionRows, type Call, type SegmentView, type Style } from "../src/format.ts";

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

function view(calls: Call[] = [], thoughts: string[] = []): SegmentView {
  return {
    id: "t1",
    calls,
    thoughts,
    thinkingMs: 0,
    durationMs: 0,
    live: false,
    thinkingActive: false,
    thinkingSegmentMs: 0,
    running: [],
    settled: true,
  };
}

function call(id: string, label: string, output: string): Call {
  return {
    id,
    name: "read",
    label,
    folded: true,
    ms: 10,
    result: { content: [{ type: "text", text: output }] },
  };
}

/** Mount the real ledger component over a mutable view, so calls can stream in between renders. */
function mount(v: SegmentView) {
  const component = foldEntry({
    id: "t1",
    key: "summary:t1",
    expanded: true,
    theme: style,
    togglable: true,
    cwd: () => "/repo",
    resolve: () => v,
    expandedIds: new Set<string>(),
    head: () => "turn bar",
  })!;
  const lines = (): string[] => [...component.render(80)];
  const row = (needle: string): number => {
    const y = lines().findIndex((line) => line.includes(needle));
    if (y < 0) throw new Error(`row not found: ${needle}`);
    return y;
  };
  const click = (needle: string): void => {
    component.handleMouse!({ type: "click", button: "left", y: row(needle) } as any);
  };
  /** The row is open exactly when its arrow is ▾ and its detail sits under it. */
  const openWith = (needle: string, detail: string): void => {
    const rendered = lines();
    const y = row(needle);
    expect(rendered[y]).toContain("▾");
    expect(rendered.slice(y + 1, y + 3).join("\n")).toContain(detail);
  };
  const closed = (needle: string): void => {
    expect(lines()[row(needle)]).toContain("▸");
  };
  return { component, lines, row, click, openWith, closed };
}

describe("detail state follows its action, not its row", () => {
  test("rows key by call id and thought index, never by position", () => {
    const v = view([call("a", "a.ts", "alpha"), call("b", "b.ts", "beta"), call("c", "c.ts", "gamma")], ["plan"]);
    expect(formatActionRows(v, style).map((row) => row.key)).toEqual(["call:c", "call:b", "call:a", "thought:0"]);

    v.calls.splice(1, 0, call("m", "m.ts", "middle"));
    expect(formatActionRows(v, style).map((row) => row.key)).toEqual([
      "call:c", "call:b", "call:m", "call:a", "thought:0",
    ]);
  });

  test("the third row keeps its detail when a new call lands in the middle", () => {
    const v = view([call("a", "a.ts", "alpha output"), call("b", "b.ts", "beta output"), call("c", "c.ts", "gamma output")]);
    const ui = mount(v);
    // Newest first: gamma, beta, alpha. Open the third action row (alpha).
    ui.click("Read(a.ts)");
    ui.openWith("Read(a.ts)", "alpha output");

    // A call arriving in the middle of the turn shifts every older row down.
    v.calls.splice(1, 0, call("m", "m.ts", "middle output"));
    expect(ui.row("Read(m.ts)")).toBeLessThan(ui.row("Read(a.ts)"));
    ui.openWith("Read(a.ts)", "alpha output");
    ui.closed("Read(m.ts)");
    ui.closed("Read(b.ts)");
    ui.closed("Read(c.ts)");
    // Exactly one detail stays open: the row the click belongs to.
    expect(ui.lines().filter((line) => line.includes("▾"))).toHaveLength(1);
  });

  test("an open detail survives a newer call inserted above it", () => {
    const v = view([call("a", "a.ts", "alpha output"), call("b", "b.ts", "beta output"), call("c", "c.ts", "gamma output")]);
    const ui = mount(v);
    ui.click("Read(b.ts)");
    ui.openWith("Read(b.ts)", "beta output");

    // Live turns append: the new call renders above the open row and pushes it down.
    v.calls.push(call("d", "d.ts", "delta output"));
    expect(ui.row("Read(d.ts)")).toBeLessThan(ui.row("Read(b.ts)"));
    ui.openWith("Read(b.ts)", "beta output");
    ui.closed("Read(d.ts)");
    ui.closed("Read(c.ts)");
  });

  test("an open detail survives an older call inserted below it", () => {
    const v = view([call("a", "a.ts", "alpha output"), call("b", "b.ts", "beta output"), call("c", "c.ts", "gamma output")]);
    const ui = mount(v);
    ui.click("Read(b.ts)");
    ui.openWith("Read(b.ts)", "beta output");

    // An older call renders at the bottom: the rows under the open one shift down.
    v.calls.unshift(call("z", "z.ts", "oldest output"));
    expect(ui.row("Read(z.ts)")).toBeGreaterThan(ui.row("Read(b.ts)"));
    ui.openWith("Read(b.ts)", "beta output");
    ui.closed("Read(z.ts)");
    ui.closed("Read(a.ts)");
  });

  test("an open thought detail follows its thought when a call lands above it", () => {
    const v = view([call("a", "a.ts", "alpha output")], ["head\ntail"]);
    const ui = mount(v);
    ui.click("head");
    ui.openWith("head", "tail");

    v.calls.push(call("b", "b.ts", "beta output"));
    expect(ui.row("Read(b.ts)")).toBeLessThan(ui.row("head"));
    ui.openWith("head", "tail");
    ui.closed("Read(b.ts)");
  });

  test("a newly arriving thought does not inherit the open thought's detail", () => {
    const v = view([], ["head\ntail"]);
    const ui = mount(v);
    ui.click("head");
    ui.openWith("head", "tail");

    v.thoughts.push("fresh\nlines");
    ui.openWith("head", "tail");
    ui.closed("fresh");
  });
});
