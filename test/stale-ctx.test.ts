import { describe, expect, test } from "bun:test";
import turnFold from "../src/index.ts";
import type { Style } from "../src/format.ts";

const style: Style = {
  fg(_color: string, text: string) { return text; },
  bold(text: string) { return text; },
  italic(text: string) { return text; },
};

describe("stale session ctx", () => {
  test("an entry renderer can still draw after the session ctx is replaced", () => {
    const handlers = new Map<string, ((...args: any[]) => void)[]>();
    const renderers = new Map<string, (...args: any[]) => any>();
    const pi = {
      on: (name: string, fn: (...args: any[]) => void) => {
        const list = handlers.get(name) ?? [];
        list.push(fn);
        handlers.set(name, list);
      },
      registerEntryRenderer: (type: string, fn: (...args: any[]) => any) => { renderers.set(type, fn); },
      registerToolRenderer: () => {},
      registerMarkdownTransformer: () => {},
      appendEntry: () => {},
    } as any;

    turnFold(pi);

    const entries = [{
      type: "custom",
      customType: "turn-fold-final",
      data: { id: "t1", calls: [{ name: "read", label: "/repo/a.ts", ms: 10 }], durationMs: 1000 },
    }];
    const sessionManager = { getCwd: () => "/repo", getEntries: () => entries };
    let stale = false;
    const ctx: any = {};
    Object.defineProperty(ctx, "sessionManager", {
      get() {
        if (stale) throw new Error("This extension ctx is stale after session replacement");
        return sessionManager;
      },
    });
    ctx.ui = {
      theme: style,
      setWorkingIndicator() {},
      setHiddenThinkingLabel() {},
      setWorkingMessage() {},
    };

    handlers.get("session_start")![0]({ reason: "startup" }, ctx);
    const renderer = renderers.get("turn-fold-summary")!;
    // Rehydrate the final while the ctx is still fresh; after replacement resolve() can no
    // longer read entries, but a cached view must still be renderable.
    renderer({ data: { id: "t1" } }, { expanded: true }, style);
    stale = true;

    const component = renderer({ data: { id: "t1" } }, { expanded: true }, style);
    expect(component).toBeDefined();
    // `cwd` came from a plain string captured at session_start, so the stale getter is never touched.
    expect([...component.render(80)].join("\n")).toContain("a.ts");
  });
});
