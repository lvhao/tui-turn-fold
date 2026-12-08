# tui-turn-fold

A [pi](https://pi.dev) extension that keeps the transcript quiet: progress lives in one line at the bottom, and each turn collapses into one Claude Code-style turn bar that starts as a stopwatch and settles into a ledger line. Details are one click (or `ctrl+o`) away.

```text
… assistant text and edit rows …
✻ Deliberating… (5s) · Reading 1 file              ← the turn's one bar, live from its first step
⏺ 前两行是 alpha、beta。
✻ Cogitated for 12s · Thought for 5s, Read session.ts · done 1:42 PM  ← the same bar, settled

✻ Deliberating… (12s · ↓ 202 tokens · thinking)   ← pinned above the editor
> _
```

Expanded bar (`ctrl+o` opens the action list, one line per action; click an action's arrow for its detail):

```text
✻ Cogitated for 12s · Read session.ts · done 1:42 PM ▾
  ⏺ Search(turn-fold-summary)                       ▸
  ⏺ Read(src/session.ts)                            ▸
  Let me check how the session state machine picks…  ▸
```

With the read detail opened:

```text
  ⏺ Read(src/session.ts)                            ▾
    ⎿  Read 587 lines
       12: import { TurnFoldSession } from "./session.ts";
```

## What it does

- **One bar per turn, two tenses** — the bar above the answer appears at the turn's first assistant step and runs as a stopwatch (`✻ Deliberating… (5s)`); on settle the same line switches to the past (`✻ Cogitated for 12s · … · done 1:42 PM`). Nothing else is written to the scrollback.
- **Orca's turn bar** — past-tense verb, turn duration, up to three ledger facts and the wall-clock finish time. While running, the bar names the work in present tense (`Reading 1 file`) and appends the latest call's target, so the clock and the work share one line. Aborted turns read `∷ Interrupted after 3s`.
- **Name the call, not the count** — a lone call shows what it touched (`Read session.ts`, `Ran npm test`), and a failed one flips the verb (`Tried to read session.ts · 1 failed`). Several calls collapse into category counts (`searched for 1 pattern, read 1 file, listed 1 directory`).
- **Thinking folded away** — pi's `Thinking...` placeholder is suppressed; the thinking itself is one row in the expanded bar (`ctrl+o` or click), capped to the newest 12 blocks, 40 lines per block and 300 characters per line, and the settled bar says `Thought for 4s`.
- **Compact tool rows** — known tools render as a single `⏺ Update(src/auth.ts)` row; edits and writes show Claude Code's `Added 1 line` header plus the numbered diff/content.
- **Persisted bars** — the bar is a custom session entry, so reopening the session keeps it and its expandable detail. The entry stores ids and previews, not copies of thinking text or tool output; expanding rehydrates the real result from the session messages. Nothing enters the LLM context.

## Behavior

Exploration tools (`read`, `grep`, `find`, `ls`) and `bash` leave no rows of their own: the bar is their only trace during the turn, and it expands into a one-line-per-action list with the newest step first. Clicking the bar or `ctrl+o` opens that list; clicking an action row's `▸` opens that action's real result or thinking, and `▾` closes it. Edits and writes keep compact rows with their diff, and unknown tools keep their own renderer. Folding is always on — the extension registers no slash command. Sessions that recorded a `compact` config still render compact; old `off` configs fall back to `smart`.

## Install

```bash
pi install npm:tui-turn-fold
```

Or try it without installing:

```bash
pi -e npm:tui-turn-fold
```

Or from a checkout:

```bash
pi install ./tui-turn-fold
```

## How it works

| File | Role |
| --- | --- |
| `src/index.ts` | Pi host adapter: events, status line, entry and tool renderers. |
| `src/session.ts` | Turn state machine: streaming, tool routing, thinking clocks, cached views, persisted entries. |
| `src/format.ts` | Tool catalog and pure memoized formatting: the turn bar, tool rows, durations. |

It hooks `message_start` / `message_update` / `message_end`, `tool_execution_start` / `tool_execution_end` and `agent_settled`. The bottom line is driven by `setWorkingMessage`; the extension places `turn-fold-summary` at the turn's first assistant step (the bar, live from then on, showing the current work and then the settled ledger) and on settle writes `turn-fold-final` (detail, with `msgs` pointing at the assistant messages whose thinking it shows) and `turn-fold-duration` (the ledger facts, for bar-less legacy turns). Old entries from earlier versions still render. Thinking is kept out of the transcript by blanking pi's `assistant-thinking` markdown and clearing its `Thinking...` label with `setHiddenThinkingLabel("")`; the text itself is shown only in the expanded bar. Folded tool rows are replaced with empty `registerToolRenderer` components; edits, writes and unknown tools keep their renderers.

## Development

```bash
bun test        # unit tests: no pi host needed
bun run typecheck
bun bench/hot-path.ts
```

Requires Bun for tests; the extension itself runs inside pi.

## License

MIT
