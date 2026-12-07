# pi-turn-fold

A [pi](https://pi.dev) extension that makes the transcript read like Claude Code: each turn collapses into one line, thinking and tool calls fold into it, and the details are one click (or `ctrl+o`) away.

```text
⏺ Thought for 12s, read 3 files, searched for 2 patterns, edited 1 file, ran 1 shell command (ctrl+o to expand)
✻ Worked for 1m 24s
```

Expanded:

```text
⏺ Thought for 12s, read 3 files, searched for 2 patterns, edited 1 file, ran 1 shell command
  ⏺ Read (src/session.ts)
    ⎿  Read 587 lines in 0.3s
  ⏺ Grep (turn-fold-summary)
    ⎿  Found 4 matches in 2 files
  ⏺ Update (src/index.ts)
    ⎿  Updated src/index.ts (+12 -3)
```

## What it does

- **One line per turn** — tool calls and thinking are counted and summarized (`read 3 files, ran 1 shell command`), with failures called out in red.
- **Thinking folded** — thinking blocks are hidden by default; only a duration ("Thought for 12s") survives, plus a live status line while the model is thinking.
- **Compact tool rows** — known tools render as a single `⏺ Update(src/auth.ts)` row with a one-line result preview instead of a bordered panel.
- **Live status bar** — shows the current step with elapsed time (`Reading src/session.ts… (3s · esc to interrupt · ctrl+o to expand)`).
- **Mouse and keyboard** — click a fold line to toggle it; `ctrl+o` expands the same way.
- **Persisted folds** — summaries are stored as custom session entries, so reopening a session rebuilds the same lines. They never enter the LLM context.

## Modes

| Mode | Behavior |
| --- | --- |
| `smart` (default) | Exploration tools (`read`, `grep`, `find`, `ls`) fold into the summary line; action tools (`edit`, `bash`, …) stay as compact rows. Unknown tools keep their own renderer. |
| `compact` | Everything folds into the summary line; tool rows are blank. |
| `off` | Native pi rendering, thinking visible. |

Switch with `/turnfold [smart|compact|off]`, or `/turnfold` to toggle folding on and off. The mode is persisted per session.

## Install

```bash
pi install npm:pi-turn-fold
```

Or try it without installing:

```bash
pi -e npm:pi-turn-fold
```

Or from a checkout:

```bash
pi install ./turn-fold
```

## How it works

| File | Role |
| --- | --- |
| `src/index.ts` | Pi host adapter: events, status bar, renderer and command registration. |
| `src/session.ts` | Turn/segment state machine. No pi imports, so it runs under `bun test`. |
| `src/format.ts` | Pure formatting: summary line, expanded lines, tool rows, durations. |
| `src/render.ts` | Thin TUI adapters over `format.ts`, including the click target. |
| `src/tools.ts` | Tool catalog, kind classification, labels and previews. |

It hooks `message_start` / `message_update` / `message_end`, `tool_execution_start` / `tool_execution_end` and `agent_settled`, then writes `turn-fold-summary` and `turn-fold-duration` custom entries that dedicated entry renderers draw. Thinking is hidden with a `assistant-thinking` markdown transformer; tool rows are replaced with `registerToolRenderer`.

## Development

```bash
bun test
```

Requires Bun for tests; the extension itself runs inside pi.

## License

MIT
