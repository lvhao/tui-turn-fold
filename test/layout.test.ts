import { describe, expect, test } from "bun:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { layoutRow } from "../src/format.ts";

const plain = (s: string): string => stripTerminalSequences(s);
const tone = (s: string): string => `\u001b[2m${s}\u001b[0m`;

describe("layout row", () => {
  test("holds the visible width at every tested terminal size", () => {
    for (const width of [1, 2, 3, 4, 10, 20, 40, 80]) {
      for (const meta of [undefined, "120ms", "failed", "running…", "interrupted"]) {
        for (const arrow of [undefined, "▸"]) {
          const line = layoutRow("Read a very long file name.ts", meta && tone(meta), arrow, width);
          expect(visibleWidth(line)).toBe(width);
        }
      }
    }
  });

  test("a one-column row shows neither the arrow nor the scan column", () => {
    const line = layoutRow("Read a.ts", tone("120ms"), "▸", 1);
    expect(plain(line)).toHaveLength(1);
    expect(line).not.toContain("▸");
    expect(line).not.toContain("120ms");
  });

  test("the full scan column keeps one space before the arrow", () => {
    const line = layoutRow("Read a.ts", tone("120ms"), "▸", 40);
    expect(plain(line)).toBe(`${"Read a.ts"}${" ".repeat(40 - 10 - 5 - 1 - 1)} 120ms ▸`);
  });

  test("shows the full meta exactly when the width budget allows it", () => {
    // "failed" is 6 cells, no arrow: the threshold is width > 6 + 4.
    expect(plain(layoutRow("Bash(x)", tone("failed"), undefined, 11))).toContain("failed");
    expect(plain(layoutRow("Bash(x)", tone("failed"), undefined, 10))).not.toContain("failed");
    expect(plain(layoutRow("Bash(x)", tone("failed"), undefined, 10))).toContain("✗");
  });

  test("degrades failed, running and interrupted to one-cell symbols when narrow", () => {
    const failed = layoutRow("Bash(npm test)", tone("failed"), "▸", 8);
    const running = layoutRow("Bash(npm test)", tone("running…"), "▸", 8);
    const interrupted = layoutRow("Bash(npm test)", tone("interrupted"), "▸", 8);
    expect(plain(failed)).toContain("✗");
    expect(plain(running)).toContain("…");
    expect(plain(interrupted)).toContain("∅");
    expect(plain(failed)).not.toContain("failed");
    expect(plain(running)).not.toContain("running");
    expect(plain(interrupted)).not.toContain("interrupted");
  });

  test("a narrow row keeps a label column and the arrow", () => {
    const line = layoutRow("Bash(npm test)", tone("failed"), "▸", 8);
    const text = plain(line);
    expect(text.startsWith("Bash")).toBe(true);
    expect(text.trimEnd().endsWith("✗ ▸")).toBe(true);
    expect(visibleWidth(line)).toBe(8);
  });

  test("drops the symbol rather than squeezing the label to zero columns", () => {
    const line = layoutRow("Bash(npm test)", tone("failed"), "▸", 3);
    expect(visibleWidth(line)).toBe(3);
    expect(plain(line)).not.toContain("✗");
    expect(plain(line)).toContain("▸");
  });

  test("truncates a long label but still pads to the full width", () => {
    const line = layoutRow("x".repeat(200), undefined, undefined, 10);
    expect(plain(line)).toBe(`${"x".repeat(9)}…`);
  });

  test("ordinary meta is dropped when the row is too narrow", () => {
    const line = layoutRow("Read a.ts", tone("120ms"), undefined, 9);
    expect(plain(line)).not.toContain("120ms");
    expect(visibleWidth(line)).toBe(9);
  });
});
