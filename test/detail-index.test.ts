import { describe, expect, test } from "bun:test";
import { foldEntry } from "../src/index.ts";
import { formatActionRows, type Call, type RichDetail, type SegmentView, type Style } from "../src/format.ts";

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
type TestRenderer = {
  render(rich: RichDetail, width: number): string[] | undefined;
  expand(): boolean;
  reset(): void;
};

function mount(v: SegmentView, rich?: TestRenderer) {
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
    renderRich: rich,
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
    expect(formatActionRows(v, style).map((row) => row.key)).toEqual(["thought:0", "call:a", "call:b", "call:c"]);

    v.calls.splice(1, 0, call("m", "m.ts", "middle"));
    expect(formatActionRows(v, style).map((row) => row.key)).toEqual([
      "thought:0", "call:a", "call:m", "call:b", "call:c",
    ]);
  });

  test("the third row keeps its detail when a new call lands in the middle", () => {
    const v = view([call("a", "a.ts", "alpha output"), call("b", "b.ts", "beta output"), call("c", "c.ts", "gamma output")]);
    const ui = mount(v);
    // Chronological: alpha, beta, gamma. Open the first action row (alpha).
    ui.click("a.ts");
    ui.openWith("a.ts", "alpha output");

    // A call arriving in the middle shifts every newer row down.
    v.calls.splice(1, 0, call("m", "m.ts", "middle output"));
    expect(ui.row("m.ts")).toBeGreaterThan(ui.row("a.ts"));
    ui.openWith("a.ts", "alpha output");
    ui.closed("m.ts");
    ui.closed("b.ts");
    ui.closed("c.ts");
    // Exactly one detail stays open: the row the click belongs to.
    // The header owns its own caret; exactly one action row stays open.
    expect(ui.lines().slice(1).filter((line) => line.includes("▾"))).toHaveLength(1);
  });

  test("an open detail survives a newer call appended below it", () => {
    const v = view([call("a", "a.ts", "alpha output"), call("b", "b.ts", "beta output"), call("c", "c.ts", "gamma output")]);
    const ui = mount(v);
    ui.click("b.ts");
    ui.openWith("b.ts", "beta output");

    // Live turns append: the new call renders below the open row.
    v.calls.push(call("d", "d.ts", "delta output"));
    expect(ui.row("d.ts")).toBeGreaterThan(ui.row("b.ts"));
    ui.openWith("b.ts", "beta output");
    ui.closed("d.ts");
    ui.closed("c.ts");
  });

  test("an open detail survives an older call inserted below it", () => {
    const v = view([call("a", "a.ts", "alpha output"), call("b", "b.ts", "beta output"), call("c", "c.ts", "gamma output")]);
    const ui = mount(v);
    ui.click("b.ts");
    ui.openWith("b.ts", "beta output");

    // An older call prepended renders above the open one.
    v.calls.unshift(call("z", "z.ts", "oldest output"));
    expect(ui.row("z.ts")).toBeLessThan(ui.row("b.ts"));
    ui.openWith("b.ts", "beta output");
    ui.closed("z.ts");
    ui.closed("a.ts");
  });

  test("an open thought detail follows its thought when a call lands after it", () => {
    const v = view([call("a", "a.ts", "alpha output")], ["head\ntail"]);
    const ui = mount(v);
    ui.click("head");
    ui.openWith("head", "tail");

    v.calls.push(call("b", "b.ts", "beta output"));
    expect(ui.row("b.ts")).toBeGreaterThan(ui.row("head"));
    ui.openWith("head", "tail");
    ui.closed("b.ts");
  });

  test("the header keeps its caret next to the status text", () => {
    const v = view([call("a", "a.ts", "alpha")]);
    const component = foldEntry({
      id: "t1",
      key: "summary:t1",
      expanded: false,
      theme: style,
      togglable: true,
      cwd: () => "/repo",
      resolve: () => v,
      expandedIds: new Set<string>(),
      head: () => "✻ Baked for 20s ▾ · done 2:10 PM",
    })!;
    const line = [...component.render(40)][0]!;
    expect(line.trimEnd().startsWith("✻ Baked for 20s ▾")).toBe(true);
    expect(line.trimEnd()).not.toMatch(/\s{2,}▾$/);
  });

  test("a newly arriving thought does not inherit the open thought's detail", () => {
    const v = view([call("r", "r.ts", "result")], ["head\ntail"]);
    v.events = [{ type: "thought", index: 0 }, { type: "call", id: "r" }];
    const ui = mount(v);
    ui.click("head");
    ui.openWith("head", "tail");

    v.thoughts.push("fresh\nlines");
    v.events.push({ type: "thought", index: 1 });
    ui.openWith("head", "tail");
    ui.closed("fresh");
  });

  test("expanded output renders rich markdown directly", () => {
    const seen: RichDetail[] = [];
    const ui = mount(view([call("a", "a.ts", "alpha output")]), {
      render: (rich, width) => {
        seen.push(rich);
        return [`RICH(${width}):${rich.markdown.split("\n")[0]}`];
      },
      expand: () => false,
      reset: () => {},
    });
    expect(ui.lines().join("\n")).not.toContain("↵");
    expect(seen).toEqual([]);
    ui.click("a.ts");
    expect(ui.lines().join("\n")).toContain("RICH(80):````typescript");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.markdown).toContain("alpha output");
  });

  test("a rendered detail spans rows without breaking click targets", () => {
    const ui = mount(view([call("a", "a.ts", "alpha output"), call("b", "b.ts", "beta output")]), {
      render: () => ["rich line 1", "rich line 2", "rich line 3"],
      expand: () => false,
      reset: () => {},
    });
    ui.click("b.ts");
    expect(ui.lines()).toContain("rich line 3");
    ui.component.handleMouse!({ type: "click", button: "left", x: 5, y: ui.row("rich line 2") } as any);
    expect(ui.lines().join("\n")).not.toContain("rich line 2");
  });

  test("a capped detail expands on click and resets when closed", () => {
    const all = Array.from({ length: 30 }, (_, index) => `line ${index}`);
    let expanded = false;
    const ui = mount(view([call("a", "a.ts", "alpha output")]), {
      render: () => (expanded ? all : [...all.slice(0, 24), `… +6 lines · click for all`]),
      expand: () => { if (expanded) return false; expanded = true; return true; },
      reset: () => { expanded = false; },
    });
    ui.click("a.ts");
    expect(ui.lines()).toHaveLength(27);
    expect(ui.lines()[26]).toContain("+6 lines");
    ui.component.handleMouse!({ type: "click", button: "left", x: 5, y: 3 } as any);
    expect(ui.lines()).toHaveLength(32);
    ui.click("a.ts");
    expect(ui.lines()).toHaveLength(2);
  });
});
