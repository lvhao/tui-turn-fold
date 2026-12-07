/**
 * Pi TUI renderers. Everything here is a thin adapter over the pure formatters
 * in `format.ts`: compact tool rows, fold entry lines, and the hit area that
 * toggles a fold.
 */
import { Container, MouseRegion, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import {
  formatDurationLine,
  formatExpandedLines,
  formatSummaryLine,
  formatToolCall,
  formatToolResult,
  type SegmentView,
} from "./format.ts";
import { callLabel } from "./tools.ts";

/** A component whose lines are produced fresh on every render. */
export function linesComponent(getLines: () => string[]): Component {
  return {
    render(width: number): readonly string[] {
      return getLines().map((line) => truncateToWidth(line, width, "…"));
    },
    invalidate(): void {},
  };
}

/** Hide a tool completely: "self" with an empty container renders no lines. */
export function blankToolRenderers(): any {
  return {
    renderShell: "self",
    renderCall: () => new Container(),
    renderResult: () => new Container(),
  };
}

/** Claude Code-style compact row for an action tool in smart mode. */
export function compactToolRenderers(toolName: string): any {
  return {
    renderShell: "self",
    renderCall(args: any, theme: any, context: any): Component {
      return linesComponent(() => [
        formatToolCall(toolName, callLabel(toolName, args), context.cwd ?? "", theme),
      ]);
    },
    renderResult(result: any, options: any, theme: any, context: any): Component {
      return linesComponent(() =>
        formatToolResult({
          name: toolName,
          result,
          args: context.args,
          isError: !!context.isError,
          isPartial: !!options.isPartial,
          expanded: !!options.expanded,
          durationMs: context.durationMs,
          style: theme,
          cwd: context.cwd ?? "",
        }),
      );
    },
  };
}

export type SummaryEntryOptions = {
  id: string;
  resolve: (id: string) => SegmentView | undefined;
  theme: any;
  /** The host's ctrl+o state at entry-build time. */
  expanded: boolean;
  /** e.g. "ctrl+o to expand" */
  hint: string;
  /** Shared across rebuilds so a click survives a re-render. */
  expandedIds: Set<string>;
};

/** The fold line, with a click target that toggles the expanded call list. */
export function summaryEntryComponent(options: SummaryEntryOptions): Component | undefined {
  const { id, resolve, theme, hint, expandedIds } = options;
  const initial = resolve(id);
  if (!initial) return undefined;
  if (
    !initial.live &&
    initial.calls.length === 0 &&
    initial.thoughts.length === 0 &&
    initial.thinkingMs <= 0 &&
    initial.running.length === 0 &&
    !initial.summary
  ) {
    return undefined;
  }

  let expanded = options.expanded || expandedIds.has(id);

  const getLines = (): string[] => {
    const view = resolve(id);
    if (!view) return [];
    const first = formatSummaryLine(view, { live: view.live, expanded, style: theme, hint });
    if (!first) return [];
    if (!expanded) return [first];
    return [first, ...formatExpandedLines(view, theme)];
  };

  if (getLines().length === 0) return undefined;

  return new MouseRegion(linesComponent(getLines), (event: any) => {
    if (event.type !== "click" || event.button !== "left") return undefined;
    expanded = !expanded;
    if (expanded) expandedIds.add(id);
    else expandedIds.delete(id);
    return { handled: true, render: true };
  });
}

export type DurationEntryOptions = {
  duration: number;
  aborted?: boolean;
  theme: any;
};

/** Claude Code's post-turn line, `✻ Worked for 18s`. */
export function durationEntryComponent(options: DurationEntryOptions): Component | undefined {
  if (typeof options.duration !== "number" || !Number.isFinite(options.duration)) return undefined;
  return linesComponent(() => [
    formatDurationLine(options.duration, !!options.aborted, options.theme),
  ]);
}
