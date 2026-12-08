# tui-turn-fold

A [pi](https://pi.dev) extension that keeps the transcript quiet: progress lives in one line at the bottom, and each turn leaves one settled line in the scrollback. Details are one click (or `ctrl+o`) away.

```text
… tool rows, unchanged …
✻ Worked for 2m 14s · 3 commands · 1 failed · 12 files read (ctrl+o to expand)

✻ Reading src/session.ts · 12s · esc to interrupt     ← pinned above the editor
> _
```

Expanded ledger line:

```text
✻ Worked for 2m 14s · 3 commands · 1 failed · 12 files read
  ⏺ Read (src/session.ts)
    ⎿  Read 587 lines in 0.3s
  ⏺ Grep (turn-fold-summary)
    ⎿  Found 4 matches in 2 files
```

## What it does

- **Two lines total** — one live line above the editor (`Reading src/session.ts · 12s · esc`) and one settled line per turn in the scrollback. No live fold line at the top of a turn to scroll out of sight.
- **Settled ledger** — the final line shows at most three counts (`3 commands · 1 failed · 12 files read`), with failures in red. The detail is hidden until `ctrl+o` or a click.
- **Thinking folded** — thinking blocks are hidden; while the model thinks, the bottom line shows its phase (`Thinking more… · 24s · esc`).
- **Compact tool rows** — known tools render as a single `⏺ Update(src/auth.ts)` row with a one-line result preview instead of a bordered panel.
- **Persisted folds** — the settled line is a custom session entry, so reopening the session keeps it and its expandable detail. Nothing enters the LLM context.

## Behavior

Exploration tools (`read`, `grep`, `find`, `ls`) hide their own rows and are counted in the settled line; action tools (`edit`, `bash`, …) stay as compact rows; unknown tools keep their own renderer. Folding is always on — the extension registers no slash command. Sessions that recorded a `compact` config still render compact; old `off` configs fall back to `smart`.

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
| `src/format.ts` | Tool catalog and pure memoized formatting: fold lines, tool rows, durations, ledger stats. |

It hooks `message_start` / `message_update` / `message_end`, `tool_execution_start` / `tool_execution_end` and `agent_settled`. The bottom line is driven by `setWorkingMessage`; on settle the extension writes `turn-fold-final` (detail) and `turn-fold-duration` (the one-line ledger) custom entries. Old `turn-fold-summary` entries still render for existing sessions, but no new ones are written. Thinking is hidden with a `assistant-thinking` markdown transformer; tool rows are replaced with `registerToolRenderer`.

## Development

```bash
bun test        # unit tests: no pi host needed
bun run typecheck
bun bench/hot-path.ts
```

Requires Bun for tests; the extension itself runs inside pi.

## License

MIT
