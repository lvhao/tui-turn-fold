/**
 * End-to-end profile through the real extension: fake pi host, real handlers,
 * real entry components. Run: bun bench/profile-e2e.ts
 *
 * Measures the plugin's actual work per streaming update and per frame:
 *   update - message_update handler (parse + status string), no render
 *   frame  - component.render(120) after one update, collapsed / expanded
 *   stack  - several open folds rendered in the same frame
 */
import turnFold from "../src/index.ts";

const style = { fg: (_c: string, t: string) => t, bold: (t: string) => t, italic: (t: string) => t };
const theme: any = { ...style, bg: (_c: string, t: string) => t };

function bench(name: string, iterations: number, warmup: number, fn: () => void): number {
  for (let i = 0; i < warmup; i++) fn();
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  const ms = performance.now() - start;
  const us = (ms / iterations) * 1000;
  console.log(`${name.padEnd(34)} ${us.toFixed(2).padStart(9)} µs/op  ${ms.toFixed(0).padStart(7)} ms / ${iterations}`);
  return us;
}

const THOUGHTS = Number(process.env.THOUGHTS ?? 12);
const CALLS = Number(process.env.CALLS ?? 30);
const thought = (n: number) => Array.from({ length: 40 }, (_, i) => `thought ${n} line ${i} ${"x".repeat(120)}`).join("\n");
const readResult = Array.from({ length: 200 }, (_, i) => `  ${i}: export const value${i} = ${i};`).join("\n");

function setup() {
  const entries: any[] = [];
  const handlers = new Map<string, (e: any, ctx?: any) => void>();
  const entryRenderers = new Map<string, any>();
  const appended: { type: string; data: any }[] = [];
  const ctx: any = {
    cwd: "/repo",
    sessionManager: { getEntries: () => entries, getCwd: () => "/repo" },
    ui: { theme, setWorkingIndicator() {}, setHiddenThinkingLabel() {}, setWorkingMessage() {} },
  };
  const pi: any = {
    on: (name: string, fn: any) => handlers.set(name, fn),
    appendEntry: (type: string, data: any) => { appended.push({ type, data }); entries.push({ type: "custom", customType: type, data }); },
    registerEntryRenderer: (type: string, fn: any) => entryRenderers.set(type, fn),
    registerToolRenderer: () => {},
    registerMarkdownTransformer: () => {},
  };
  turnFold(pi);
  handlers.get("session_start")!({}, ctx);
  const fire = (name: string, e: any) => handlers.get(name)?.(e);

  // one live turn: 12 thoughts + 35 folded calls (30 read, 5 bash)
  fire("message_start", { message: { role: "user" } });
  const ts = 1000;
  fire("message_start", { message: { role: "assistant", timestamp: ts } });
  const turnId = appended.find((a) => a.type === "turn-fold-summary")!.data.id;
  const content: any[] = [];
  for (let i = 0; i < THOUGHTS; i++) content.push({ type: "thinking", thinking: thought(i) });
  for (let i = 0; i < CALLS; i++) content.push({ type: "toolCall", id: `r${i}`, name: "read", arguments: { path: `/repo/f${i}.ts` } });
  for (let i = 0; i < 5; i++) content.push({ type: "toolCall", id: `b${i}`, name: "bash", arguments: { command: `bun test ${i}` } });
  fire("message_update", { message: { role: "assistant", timestamp: ts, content } });
  for (let i = 0; i < CALLS; i++) {
    fire("tool_execution_start", { toolCallId: `r${i}`, toolName: "read", args: { path: `/repo/f${i}.ts` } });
    fire("tool_execution_end", { toolCallId: `r${i}`, toolName: "read", result: readResult, isError: false, durationMs: 12 });
  }
  for (let i = 0; i < 5; i++) {
    fire("tool_execution_start", { toolCallId: `b${i}`, toolName: "bash", args: { command: `bun test ${i}` } });
    fire("tool_execution_end", { toolCallId: `b${i}`, toolName: "bash", result: "ok", isError: false, durationMs: 80 });
  }
  return { entries, handlers, entryRenderers, fire, ctx, turnId, ts, content };
}

const env = setup();
const mk = (expanded: boolean) =>
  env.entryRenderers.get("turn-fold-summary")({ data: { id: env.turnId } }, { expanded }, theme);
const collapsed = mk(false);
const expanded = mk(true);

let tick = 0;
const step = () => {
  const last = env.content.length - 1;
  env.content[last] = { type: "thinking", thinking: `${thought(THOUGHTS - 1)} ${"y".repeat(1 + (++tick % 8))}` };
  env.fire("message_update", { message: { role: "assistant", timestamp: env.ts, content: env.content } });
};

const update = bench("event: message_update", 3000, 300, step);
collapsed.render(120); expanded.render(120); // warm
const frameCollapsed = bench("frame: collapsed render", 3000, 300, () => { step(); collapsed.render(120); });
expanded.render(120);
const frameExpanded = bench("frame: expanded render", 300, 30, () => { step(); expanded.render(120); });

// Several open folds in one frame: each has its own live view and memo.
const extra = Array.from({ length: 4 }, (_, k) => {
  const e = setup();
  return mkFor(e);
});
function mkFor(e: ReturnType<typeof setup>) {
  const id = e.turnId;
  return {
    e,
    comp: e.entryRenderers.get("turn-fold-summary")({ data: { id } }, { expanded: true }, theme),
    tick: 0,
    step() {
      const last = this.e.content.length - 1;
      this.e.content[last] = { type: "thinking", thinking: `${thought(THOUGHTS - 1)} ${"z".repeat(1 + (++this.tick % 8))}` };
      this.e.fire("message_update", { message: { role: "assistant", timestamp: this.e.ts, content: this.e.content } });
    },
  };
}
bench("frame: 5 expanded folds", 200, 20, () => {
  step(); expanded.render(120);
  for (const x of extra) { x.step(); x.comp.render(120); }
});

console.log(`\nbytes of one expanded frame: ${expanded.render(120).join("\n").length}`);

process.exit(0);
