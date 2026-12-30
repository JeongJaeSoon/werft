import type { GitHubMcpTool } from "../action/github-mcp.ts";
import { MCP_TOOL_PREFIX } from "../agents/agents.ts";
import { GITHUB_MCP_SERVER } from "../agents/builtin-mcp.ts";
import { spelledOut } from "./present-action.ts";
import { isRecord } from "./record.ts";

/** The engine's names of the built-in `github` server's tools start with this. */
export const GITHUB_TOOL_PREFIX = `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__`;

/**
 * `decides`: what the call acts on and what it does there. `text`: words that
 * go with it.
 */
type ApprovalFields = Readonly<Record<string, "decides" | "text">>;
type AskedTool =
  | `mcp__github__${GitHubMcpTool}`
  | "Write"
  | "Edit"
  | "MultiEdit"
  | "NotebookEdit";

/**
 * Every argument of the GitHub tools a person is asked about, and of the
 * engine's tools that write a file. An argument with no entry counts as
 * `decides`. A card lists what decides in this order, before the text.
 */
export const APPROVAL_FIELDS: Readonly<
  Partial<Record<AskedTool, ApprovalFields>>
> = {
  mcp__github__close_other_pull_request: {
    repository_id: "decides",
    number: "decides",
    title: "decides",
    opened_by: "decides",
  },
  mcp__github__merge_pull_request: {
    repository_id: "decides",
    number: "decides",
    title: "decides",
    opened_by: "decides",
    commit_sha: "decides",
    method: "decides",
  },
  mcp__github__submit_review: {
    number: "decides",
    event: "decides",
    commit_id: "decides",
    body: "text",
  },
  mcp__github__dispatch_workflow: {
    workflow: "decides",
    ref: "decides",
    inputs: "decides",
  },
  mcp__github__rerun_workflow: { run_id: "decides", failed_only: "decides" },
  Write: { file_path: "decides", content: "text" },
  Edit: {
    file_path: "decides",
    replace_all: "decides",
    old_string: "text",
    new_string: "text",
  },
  MultiEdit: { file_path: "decides", edits: "text" },
  NotebookEdit: {
    notebook_path: "decides",
    cell_id: "decides",
    cell_type: "decides",
    edit_mode: "decides",
    new_source: "text",
  },
};

/** The table's entry for a tool as the engine names it. */
export const approvalFieldsOf = (tool: string): ApprovalFields | undefined =>
  Object.hasOwn(APPROVAL_FIELDS, tool)
    ? APPROVAL_FIELDS[tool as AskedTool]
    : undefined;

/** A value on one line: a break in it must not draw a field of its own. */
function oneLine(value: unknown): string {
  const text =
    typeof value === "string" && value !== "" ? value : JSON.stringify(value);
  return spelledOut(text).replaceAll("\n", "\\n").replaceAll("\t", "\\t");
}

/**
 * A request's input as a card lays it out: what decides, each value whole on a
 * line of its own, then the rest, if there is any. What the line above says
 * whole already (`target`) is not said again. Null for a tool that is not in
 * the table, whose input is shown as it is.
 */
export function askedFields(
  tool: string,
  input: unknown,
  target: string | null,
): { decides: [name: string, value: string][]; rest?: object } | null {
  const kinds = approvalFieldsOf(tool);
  if (kinds === undefined || !isRecord(input)) return null;
  const names = [...new Set([...Object.keys(kinds), ...Object.keys(input)])]
    // A key such as `toString` is the model's, not the prototype's.
    .filter((name) => Object.hasOwn(input, name));
  const isText = (name: string) =>
    Object.hasOwn(kinds, name) && kinds[name] === "text";
  const said = (name: string, value: string) =>
    value === target || (name === "number" && target?.endsWith(`#${value}`));
  const rest = names.filter(isText).map((name) => [name, input[name]]);
  return {
    decides: names
      .filter((name) => !isText(name))
      .map((name): [string, string] => [name, oneLine(input[name])])
      .filter(([name, value]) => !said(name, value)),
    ...(rest.length === 0 ? {} : { rest: Object.fromEntries(rest) }),
  };
}
