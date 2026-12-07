/**
 * Tool catalog and pure text helpers.
 *
 * This module deliberately has no Pi imports: it is shared by the session state
 * machine, the formatters, and the TUI renderers, and it is the part that unit
 * tests exercise without a running Pi host.
 */

export type FoldMode = "smart" | "compact" | "off";

export type Kind =
  | "edit"
  | "search"
  | "read"
  | "list"
  | "mcp"
  | "agent"
  | "other"
  | "bash";

export type Call = {
  name: string;
  label: string;
  ms?: number;
  error?: boolean;
  preview?: string;
  /**
   * False when this call is rendered as its own compact row (a smart-mode
   * action tool) rather than folded into the summary line.
   */
  folded?: boolean;
};

export type RunningTool = {
  name: string;
  label: string;
  startedAt: number;
  /** False for tools that keep their native renderer (smart mode action tools). */
  summarized: boolean;
};

/** Tools that smart mode folds into the summary and hides natively. */
const READ_ONLY = new Set(["read", "grep", "find", "ls"]);

/**
 * Tools we know how to render compactly. Unknown tools in smart mode keep
 * their native (or other extension's) renderer; `todo`, for example, has a
 * richer renderer of its own.
 */
const CATALOG = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "edit",
  "write",
  "apply_patch",
  "bash",
  "subagent",
  "task",
  "web_search",
  "fetch_content",
]);

export function isReadOnlyTool(name: string): boolean {
  return READ_ONLY.has(name);
}

export function isKnownTool(name: string): boolean {
  return CATALOG.has(name) || name.startsWith("mcp__");
}

/**
 * Whether a tool belongs inside the fold. Smart mode folds exploration only;
 * compact mode folds everything; off folds nothing.
 */
export function shouldSummarize(name: string, mode: FoldMode): boolean {
  if (mode === "off") return false;
  if (mode === "compact") return true;
  return READ_ONLY.has(name);
}

export function kindOf(name: string): Kind {
  if (name === "edit" || name === "write" || name === "apply_patch") return "edit";
  if (name === "grep" || name === "find") return "search";
  if (name === "read") return "read";
  if (name === "ls") return "list";
  if (name === "bash") return "bash";
  if (name === "subagent" || name === "task") return "agent";
  if (name.startsWith("mcp__")) return "mcp";
  return "other";
}

export function mcpLabel(name: string): string {
  const parts = name.split("__").filter(Boolean);
  return parts.length >= 3 ? `${parts[1]} · ${parts.slice(2).join(" · ")}` : name;
}

/** pi tool ids in Claude Code's display casing. */
const TOOL_NAMES: Record<string, string> = {
  bash: "Bash",
  read: "Read",
  edit: "Update",
  write: "Write",
  apply_patch: "Patch",
  grep: "Grep",
  find: "Find",
  ls: "LS",
  subagent: "Agent",
  task: "Agent",
  web_search: "WebSearch",
  fetch_content: "WebFetch",
};

export function displayName(name: string): string {
  if (name.startsWith("mcp__")) return mcpLabel(name);
  if (TOOL_NAMES[name]) return TOOL_NAMES[name];
  return name
    .replace(/_([a-z])/g, (_, c: string) => ` ${c.toUpperCase()}`)
    .replace(/^./, (c) => c.toUpperCase());
}

/** Present-tense verb for the live status bar. */
export function presentVerb(name: string): string {
  switch (kindOf(name)) {
    case "read":
      return "Reading";
    case "search":
      return "Searching for";
    case "list":
      return "Listing";
    case "edit":
      return name === "write" ? "Writing" : "Updating";
    case "bash":
      return "Running";
    case "agent":
      return "Running agent";
    case "mcp":
      return "Calling";
    default:
      return "Calling";
  }
}

export function callLabel(name: string, args: any): string {
  if (!args || typeof args !== "object") return "";
  if (name === "read" || name === "edit" || name === "write" || name === "apply_patch") {
    return cleanLine(String(args.path ?? args.file_path ?? ""));
  }
  if (name === "bash") return cleanLine(String(args.command ?? "")).slice(0, 200);
  if (name === "grep" || name === "find") return cleanLine(String(args.pattern ?? "")).slice(0, 120);
  if (name === "ls") return cleanLine(String(args.path ?? ""));
  if (name === "subagent" || name === "task") {
    return cleanLine(String(args.description ?? args.task ?? args.agent ?? ""));
  }
  if (name === "web_search") return cleanLine(String(args.query ?? "")).slice(0, 120);
  if (name === "fetch_content") return cleanLine(String(args.url ?? "")).slice(0, 200);
  if (name.startsWith("mcp__")) {
    const preferred = args.query ?? args.prompt ?? args.url ?? args.path ?? args.id;
    if (preferred !== undefined) return cleanLine(String(preferred)).slice(0, 120);
  }
  return cleanLine(JSON.stringify(args)).slice(0, 200);
}

/** Keep one printable line: tool output can carry ANSI colors and control chars. */
const ANSI_PATTERN = new RegExp("\\x1b\\[[0-9;?]*[ -/]*[@-~]", "g");

export function cleanLine(text: string): string {
  return text.replace(ANSI_PATTERN, "").replace(/[\r\n\t]+/g, " ").trim();
}

/** Full text of a tool result, for expanded rows. */
export function resultText(result: any): string {
  let raw: any = "";
  if (typeof result === "string") raw = result;
  else if (Array.isArray(result?.content)) raw = result.content;
  else raw = result?.content ?? result?.output ?? result?.stdout ?? "";

  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw
      .map((block: any) =>
        typeof block === "string" ? block : (block?.text ?? block?.content ?? ""),
      )
      .filter(Boolean)
      .join("\n");
  }
  if (raw && typeof raw === "object") return String(raw.text ?? raw.content ?? "");
  return "";
}

/** First non-empty line of a tool result, for collapsed rows and the fold. */
export function resultPreview(result: any, maxChars = 200): string {
  const line = cleanLine(
    resultText(result)
      .split("\n")
      .find((l) => cleanLine(l)) ?? "",
  );
  return line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line;
}

/** Make absolute paths relative to the session cwd, like Pi's renderers do. */
export function shortPath(path: string, cwd: string): string {
  if (!path) return "";
  if (cwd && path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1);
  return path;
}

/** Shorten only labels that are paths; commands and patterns stay intact. */
export function shortLabel(name: string, label: string, cwd: string): string {
  const kind = kindOf(name);
  if (kind === "read" || kind === "edit" || kind === "list") {
    return shortPath(label, cwd);
  }
  return label;
}
