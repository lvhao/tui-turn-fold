# tui-turn-fold

A [pi](https://pi.dev) extension that keeps the transcript quiet: progress lives in one line at the bottom, and each turn collapses into one Claude Code-style turn bar that starts as a stopwatch and settles into a ledger line. Details are one click (or `ctrl+o`) away.

![tui-turn-fold: the collapsed turn bar, and the expanded ledger with thinking and tools interleaved in time order, one glyph per row, and tool detail capped at five lines](docs/demo.png)

```text
… assistant text and edit rows …
✻ Deliberating… (5s) ▸ · 1 command              ← the turn's one bar, live from its first step
⏺ 前两行是 alpha、beta。
✻ Cogitated for 12s ▸ · Thought for 5s · Read session.ts · done 1:42 PM  ← the same bar, settled

✻ Deliberating… (12s · ↓ 202 tokens · thinking)   ← pinned above the editor
> _
```

Expanded bar (`ctrl+o` opens a ledger: one row per action in the order it happened, a stable tag column, duration or failure on the right, and the header caret next to its status):

```text
✻ Cogitated for 12s ▾ · Read session.ts · done 1:42 PM
  ✻ Let me check how the session state machine…                         ▸
  ⏺ Search  turn-fold-summary                                       1s ▸
  ⏺ Read    src/session.ts                                       120ms ▸
```

Thoughts are dim `✻` rows, never tool bullets. Consecutive thinking blocks collapse into one `×N` row, and thinking and tools share a single timeline in the order they occurred. Thought detail hangs from a continuous `│` spine, capped at five lines; tool results render inline as styled Markdown, language-aware code, or diff. Chained shell commands show only their first clause in the row and the full command in the detail. Failures flip the bullet and the status to the error tone (`failed`); interrupted calls read `interrupted`. With the read detail opened:

```text
  ⏺ Read    src/session.ts                                       120ms ▾
  │ import { TurnFoldSession } from "./session.ts";
```

## What it does

- **One bar per turn, two tenses** — the bar above the answer appears at the turn's first assistant step and runs as a stopwatch (`✻ Deliberating… (5s)`); on settle the same line switches to the past (`✻ Cogitated for 12s · … · done 1:42 PM`). Nothing else is written to the scrollback.
- **Orca's turn bar** — past-tense verb, turn duration, up to three ledger facts separated by centered dots, and the wall-clock finish time. While running, the bar counts folded actions (`✻ Deliberating… (5s) ▸ · 1 command`), so the clock, disclosure caret and work share one line. Aborted turns read `∷ Interrupted after 3s`.
- **Name the call, not the count** — a lone call shows what it touched (`Read session.ts`, `Ran npm test`), and a failed one flips the verb (`Tried to read session.ts · 1 failed`). Several calls collapse into category counts (`searched for 1 pattern, read 1 file, listed 1 directory`).
- **Thinking folded away** — pi's `Thinking...` placeholder is suppressed; adjacent thinking blocks collapse into one `✻ … ×N` row in the expanded bar's timeline (`ctrl+o` or click). Detail is capped at the newest 12 blocks, 40 lines per block, 300 characters per line and five expanded lines; the settled bar says `Thought for 4s`.
- **One timeline** — the expanded ledger keeps the order events happened: a tool between two thoughts stays between them, and consecutive thoughts become one row instead of a pile at the bottom.
- **Compact tool rows** — known tools render as a single `⏺ Update(src/auth.ts)` row; edits and writes show Claude Code's `Added 1 line` header plus the numbered diff/content.
- **Styled inline results** — expanding an action renders its output directly in the ledger: patches become diffs, code uses the source language, and other results use Markdown. The command is faint and wrapped, output sits on a dim rail aligned with the tool bullet, paths are not auto-linked, and long results show 24 lines with `… +N lines · click for all`. The row body toggles this detail; no extra hint or overlay.
- **Persisted bars** — the bar is a custom session entry, so reopening the session keeps it and its expandable detail. The entry stores ids and previews, not copies of thinking text or tool output; expanding rehydrates the real result from the session messages. Nothing enters the LLM context.

## Behavior

Exploration tools (`read`, `grep`, `find`, `ls`) and `bash` leave no rows of their own: the bar is their only trace during the turn, and it expands into a one-line-per-action ledger in the order the actions happened. Each row carries its duration (or `failed`/`interrupted`/`running…`), a bare tool tag and argument in aligned columns, and a caret in a fixed right-hand column. The header's disclosure caret sits next to the status instead. Clicking the bar or `ctrl+o` opens that list; clicking an action row toggles its detail, where tool output is rendered directly as styled Markdown, code, or diff. Edits and writes keep compact rows with their diff, and unknown tools keep their own renderer. Folding is always on — the extension registers no slash command. Sessions that recorded a `compact` config still render compact; old `off` configs fall back to `smart`.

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

### As a pi plugin

`tui-turn-fold` is a plain pi package: `package.json` declares `"pi": { "extensions": ["./src/index.ts"] }`, so installing the package is enough — no config file, no slash command, no settings to flip.

- **Load order** — it only touches presentation: no tools, no commands, no config. Tool rows go through `registerToolRenderer`, which chains in extension load order (`next()` falls through to the remaining resolvers), so it fills in renderers for known tools and leaves everything else untouched.
- **Scope** — folding applies to every session in this pi install. Nothing enters the LLM context: bars are custom session entries holding ids and short previews, and expanding rehydrates the real result from session messages.
- **Turn it off** — `pi -ne` (or uninstalling the package) restores pi's stock transcript; there is no runtime toggle by design.
- **Version pinning** — `pi install npm:tui-turn-fold@0.1.1` to hold a version. The only runtime peers are pi's own `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`.
- **Coexistence** — for the tools it knows, this package's renderer wins over the rest of the chain; unknown tools and everything it does not fold fall through to `next()`, so other extensions keep their rows.

## Keys

| Key | Action |
| --- | --- |
| `ctrl+o` | Open / close the current turn's action list (in the order it happened). |
| click the bar | Same as `ctrl+o`. |
| click an action's `▸` | Open that action's real result or thinking; `▾` closes it. |

## Compatibility

- Requires pi with custom session entries, `registerToolRenderer`, `registerEntryRenderer` and `setHiddenThinkingLabel` (pi `>= 1.8`).
- Built and tested on macOS; on non-macOS the bullet is `●` instead of `⏺`. The spinner frames pick `xterm-ghostty`-specific glyphs when that terminal is detected.
- Old entries written by earlier versions still render; sessions that recorded `compact` still render compact, and legacy `off` falls back to `smart`.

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

## Regenerating the demo

`docs/demo.png` is rendered from the real formatter, not drawn by hand:

```bash
bun scripts/render-demo.ts > /tmp/demo.html
google-chrome --headless --hide-scrollbars --force-device-scale-factor=2 --window-size=1064,740 --screenshot=docs/demo.png file:///tmp/demo.html
```
