import {
  builtinMcpToolOf,
  GITHUB_MCP_SERVER,
  type GitHubMcpTool,
  isRecord,
  MCP_TOOL_PREFIX,
} from "@werft-ai/contracts";
import { maskForReader, storable } from "@werft-ai/system";

/**
 * `decides`: what the call acts on and what it does there. `text`: words that
 * go with it.
 */
type ApprovalField = "decides" | "text";

/**
 * Every argument of the GitHub tools a person is asked about. An argument
 * with no entry counts as `decides`.
 */
export const APPROVAL_FIELDS: Readonly<
  Partial<Record<GitHubMcpTool, Readonly<Record<string, ApprovalField>>>>
> = {
  close_other_pull_request: {
    repository_id: "decides",
    number: "decides",
    title: "decides",
    opened_by: "decides",
  },
  merge_pull_request: {
    repository_id: "decides",
    number: "decides",
    title: "decides",
    opened_by: "decides",
    commit_sha: "decides",
    method: "decides",
  },
  submit_review: {
    number: "decides",
    event: "decides",
    commit_id: "decides",
    body: "text",
  },
  dispatch_workflow: {
    workflow: "decides",
    ref: "decides",
    inputs: "decides",
  },
  rerun_workflow: { run_id: "decides", failed_only: "decides" },
};

/** The engine's names of those tools start with this. */
export const GITHUB_TOOL_PREFIX = `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__`;

/**
 * The fields of `input` that decide what the tool `name` does, of those
 * `hidden` picks. None for a tool that is not in the table.
 */
export function hiddenFields(
  name: string,
  input: unknown,
  hidden: (field: string, value: unknown) => boolean,
): string[] {
  const tool = builtinMcpToolOf(GITHUB_MCP_SERVER, name);
  if (tool === null || !isRecord(input)) return [];
  const kinds = APPROVAL_FIELDS[tool as GitHubMcpTool];
  if (kinds === undefined) return [];
  return Object.keys(input).filter(
    (field) => kinds[field] !== "text" && hidden(field, input[field]),
  );
}

/**
 * Arguments as an approval card shows them: masked as the worker masks them,
 * with the characters storage keeps.
 */
export function shownInput(
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(maskForReader(args)), storable);
}

/**
 * What the agent is told when a card cannot show what a call does: the fields,
 * never their values, and what a person can do instead.
 */
export function maskedFieldsMessage(fields: readonly string[]): string {
  return `The call was not run: ${fields.join(", ")} holds a value that is masked on the approval card, so a person cannot see what they would approve. The same call is refused every time, so do not repeat it. Tell the person which field it is, without its value, and that they can do this on GitHub themselves.`;
}
