import { describe, expect, test } from "bun:test";
import {
  callLabel,
  cleanLine,
  displayName,
  isKnownTool,
  isReadOnlyTool,
  kindOf,
  mcpLabel,
  presentVerbFor,
  pastVerbFor,
  PAST_VERBS,
  resultPreview,
  resultText,
  shortLabel,
  shortPath,
  shouldSummarize,
} from "../src/format.ts";

describe("tool catalog", () => {
  test("knows which tools are exploration", () => {
    expect(isReadOnlyTool("read")).toBe(true);
    expect(isReadOnlyTool("grep")).toBe(true);
    expect(isReadOnlyTool("find")).toBe(true);
    expect(isReadOnlyTool("ls")).toBe(true);
    expect(isReadOnlyTool("bash")).toBe(false);
    expect(isReadOnlyTool("edit")).toBe(false);
  });

  test("smart mode folds exploration and bash; compact folds everything", () => {
    expect(shouldSummarize("read", "smart")).toBe(true);
    expect(shouldSummarize("ls", "smart")).toBe(true);
    expect(shouldSummarize("bash", "smart")).toBe(true);
    expect(shouldSummarize("edit", "smart")).toBe(false);
    expect(shouldSummarize("bash", "compact")).toBe(true);
    expect(shouldSummarize("read", "off")).toBe(false);
  });

  test("known tools cover the catalog and MCP", () => {
    expect(isKnownTool("read")).toBe(true);
    expect(isKnownTool("apply_patch")).toBe(true);
    expect(isKnownTool("mcp__github__search")).toBe(true);
    expect(isKnownTool("todo")).toBe(false);
  });

  test("classifies kinds", () => {
    expect(kindOf("edit")).toBe("edit");
    expect(kindOf("write")).toBe("edit");
    expect(kindOf("apply_patch")).toBe("edit");
    expect(kindOf("grep")).toBe("search");
    expect(kindOf("find")).toBe("search");
    expect(kindOf("read")).toBe("read");
    expect(kindOf("ls")).toBe("list");
    expect(kindOf("bash")).toBe("bash");
    expect(kindOf("subagent")).toBe("agent");
    expect(kindOf("task")).toBe("agent");
    expect(kindOf("mcp__fs__read")).toBe("mcp");
    expect(kindOf("todo")).toBe("other");
  });

  test("display names and MCP labels", () => {
    expect(displayName("edit")).toBe("Update");
    expect(displayName("grep")).toBe("Search");
    expect(displayName("find")).toBe("Search");
    expect(displayName("web_search")).toBe("Web Search");
    expect(displayName("fetch_content")).toBe("Fetch");
    expect(displayName("apply_patch")).toBe("Patch");
    expect(displayName("todo")).toBe("Todo");
    expect(mcpLabel("mcp__github__search_repos")).toBe("github · search_repos");
    expect(mcpLabel("mcp__fs__read")).toBe("fs · read");
    expect(mcpLabel("plain")).toBe("plain");
  });

  test("picks stable turn verbs from Claude Code's lists", () => {
    expect(PAST_VERBS).toEqual(["Baked", "Brewed", "Churned", "Cogitated", "Cooked", "Crunched", "Sautéed", "Worked"]);
    expect(PAST_VERBS).toContain(pastVerbFor("turn-1"));
    expect(pastVerbFor("turn-1")).toBe(pastVerbFor("turn-1"));
    expect(presentVerbFor("turn-1").endsWith("…")).toBe(false);
    expect(presentVerbFor("turn-1")).toBe(presentVerbFor("turn-1"));
  });

  test("call labels pick the useful argument", () => {
    expect(callLabel("read", { path: "/repo/src/a.ts" })).toBe("/repo/src/a.ts");
    expect(callLabel("read", { file_path: "src/b.ts" })).toBe("src/b.ts");
    expect(callLabel("edit", { path: "/repo/src/a.ts" })).toBe("/repo/src/a.ts");
    expect(callLabel("bash", { command: "npm test\nmore" })).toBe("npm test more");
    expect(callLabel("grep", { pattern: "TODO" })).toBe("TODO");
    expect(callLabel("find", { pattern: "*.ts" })).toBe("*.ts");
    expect(callLabel("ls", { path: "/repo/src" })).toBe("/repo/src");
    expect(callLabel("subagent", { description: "review auth" })).toBe("review auth");
    expect(callLabel("web_search", { query: "pi tui" })).toBe("pi tui");
    expect(callLabel("fetch_content", { url: "https://example.com" })).toBe(
      "https://example.com",
    );
    expect(callLabel("mcp__github__search", { query: "repo" })).toBe("repo");
  });

  test("cleanLine removes ANSI and collapses whitespace", () => {
    expect(cleanLine("\x1b[31mred\x1b[0m\nnext\tline")).toBe("red next line");
  });

  test("result text handles strings and content blocks", () => {
    expect(resultText("raw")).toBe("raw");
    expect(
      resultText({
        content: [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ],
      }),
    ).toBe("a\nb");
    expect(resultPreview({ content: [{ type: "text", text: "\n  first  \nsecond" }] })).toBe(
      "first",
    );
  });

  test("shortens paths but leaves commands intact", () => {
    expect(shortPath("/repo/src/a.ts", "/repo")).toBe("src/a.ts");
    expect(shortPath("/other/a.ts", "/repo")).toBe("/other/a.ts");
    expect(shortLabel("read", "/repo/src/a.ts", "/repo")).toBe("src/a.ts");
    expect(shortLabel("bash", "/repo/src/a.ts", "/repo")).toBe("/repo/src/a.ts");
    expect(shortLabel("bash", "cd /repo && npm test", "/repo")).toBe("npm test");
    expect(shortLabel("bash", "cd /other && npm test", "/repo")).toBe("cd /other && npm test");
  });
});
