import {
  GITHUB_MCP_SERVER,
  type GITHUB_MCP_TOOLS,
  type GitHubMcpTool,
  type ReceiptOperation,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";

type WritingTool = {
  [T in GitHubMcpTool]: (typeof GITHUB_MCP_TOOLS)[T]["writesAtOnce"] extends true
    ? T
    : never;
}[GitHubMcpTool];

/**
 * The receipt each GitHub tool's own work ends with, whether it was done or
 * refused. One request writes others too, which say nothing of the work: a
 * token minted for it, whatever a later release adds. A `Record`, so a new
 * tool that writes does not typecheck until its receipt is named.
 */
export const GITHUB_TOOL_END_RECEIPTS: Record<WritingTool, ReceiptOperation> = {
  open_pull_request: "open_pull_request",
  update_pull_request: "update_pull_request",
  comment_pull_request: "comment_pull_request",
  answer_comment: "answer_comment",
  merge_pull_request: "merge_pull_request",
  close_other_pull_request: "close_pull_request",
  dispatch_workflow: "dispatch_workflow",
  rerun_workflow: "rerun_workflow",
  submit_review: "review_pull_request",
};

/**
 * SQL: whether receipt `s` tells the end of the MCP call `c`. One GitHub did
 * not answer does not: the write may have been done.
 */
export const tellsGitHubCallEnd = sql`(c.server_id = ${GITHUB_MCP_SERVER}
  AND s.result->'unanswered' IS DISTINCT FROM 'true'::jsonb
  AND (c.tool, s.operation) IN (${sql.join(
    Object.entries(GITHUB_TOOL_END_RECEIPTS).map(
      ([tool, operation]) => sql`(${tool}, ${operation})`,
    ),
    sql`, `,
  )}))`;
