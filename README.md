# tui-turn-fold

A [pi](https://pi.dev) extension that keeps the transcript quiet. Each turn folds into one line that runs as a stopwatch and settles into a summary; click it (or press `ctrl+o`) to see what happened.

![tui-turn-fold: the collapsed turn bar, and the expanded ledger with thinking and tools interleaved in time order, one glyph per row, and tool detail capped at five lines](docs/demo.png)

## What you get

- **One bar per turn.** While running: `✻ Working 2m 37s ▸ · 11 commands · 1 failed · 2:23 PM`. When done: `✻ Cogitated for 12s ▸ · Thought for 5s · Read session.ts · done 1:42 PM`. Aborted turns read `∷ Interrupted after 3s`.
- **One timeline when expanded.** Thinking and tool calls interleave in the order they happened. Consecutive thoughts merge into one `×N` row.
- **One glyph per row.** A tool's arrow doubles as its status: green `▸`/`▾` for success, red for failure, `○` while running. Thoughts are dim italic prose with a `✻`.
- **Detail capped at five lines.** Opening a tool shows `$ command` and its output, five lines in total, then `… N more lines`. Only error lines are red.
- **Nothing extra in the scrollback.** Folded tools and pi's `Thinking...` placeholder leave no rows. Edits, writes and unknown tools keep their own renderers.
- **Persisted and context-free.** Bars are custom session entries holding ids and short previews; expanding rehydrates real results from the session. Nothing enters the LLM context.

## Install

```bash
pi install npm:tui-turn-fold
```

Try it without installing: `pi -e npm:tui-turn-fold`. Turn it off with `pi -ne` or by uninstalling; there is no runtime toggle.

## Keys

| Input | Action |
| --- | --- |
| `ctrl+o` or click the bar | Open / close the turn's ledger. |
| Click a row | Open / close that action's detail. |

## Compatibility

- Requires pi `>= 1.8` (custom session entries, `registerToolRenderer`, `registerEntryRenderer`, `setHiddenThinkingLabel`).
- Built and tested on macOS; elsewhere the bullet is `●` instead of `⏺`.
- Entries written by earlier versions still render.

## How it works

| File | Role |
| --- | --- |
| `src/index.ts` | pi adapter: events, status line, entry and tool renderers. |
| `src/session.ts` | Turn state machine: streaming, tool routing, thinking clocks, persisted entries. |
| `src/format.ts` | Tool catalog and pure, memoized formatting: the bar, ledger rows, detail. |

## Development

```bash
bun test
bun run typecheck
```

`docs/demo.png` is rendered from the real formatter:

```bash
bun scripts/render-demo.ts > /tmp/demo.html
google-chrome --headless --hide-scrollbars --force-device-scale-factor=2 --window-size=1064,740 --screenshot=docs/demo.png file:///tmp/demo.html
```

## License

MIT
