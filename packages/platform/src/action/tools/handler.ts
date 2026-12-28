import type {
  ActionRefusal,
  ActionResult,
  GITHUB_MCP_TOOL_ARGUMENTS,
  GitHubMcpTool,
  GitHubSwitchesResponse,
  ReceiptActor,
} from "@werft-ai/contracts";
import type { z } from "zod";
import type { RepositoryAttachmentService } from "../../sessions/index.ts";
import type { PullRequestService } from "../change-request/pull-request-service.ts";
import type { PushActor } from "../change-request/push-decision.ts";
import type { GitHubWorkService } from "../github/github-work-service.ts";

/** The session services a built-in tool calls, made with the call's authorization. */
export type GitHubMcpServices = {
  pullRequests: Pick<
    PullRequestService,
    "open" | "update" | "comment" | "closeOther" | "merge"
  >;
  githubWork: Pick<
    GitHubWorkService,
    "dispatch" | "hasBranch" | "mergeStatus" | "readCiLog" | "rerun" | "review"
  >;
  attachments: Pick<RepositoryAttachmentService, "list" | "attach">;
  /** Has the session go on with the reviews of a pull request it opened. */
  followReviews: (
    call: { sessionId: string; attemptId: string },
    pullRequest: { repositoryId: string; pullRequestNumber: number },
  ) => Promise<void>;
};

/** What a handler needs of one call; nothing in it is chosen by the model. */
export type ToolContext = {
  services: GitHubMcpServices;
  actor: PushActor;
  receiptActor: ReceiptActor;
  sessionId: string;
  attemptId: string;
  /** The agent's GitHub switches as this call was judged. */
  switches: GitHubSwitchesResponse;
  /** What is left of `seconds` counted from the start of the whole call. */
  waitLeft: (seconds: number | undefined) => { waitMs?: number };
};

export type ToolArguments<Tool extends GitHubMcpTool> = z.infer<
  (typeof GITHUB_MCP_TOOL_ARGUMENTS)[Tool]
>;

/** One tool's body: the parsed arguments in, the result envelope out. */
export type ToolHandler<Tool extends GitHubMcpTool> = (
  context: ToolContext,
  args: ToolArguments<Tool>,
) => Promise<ActionResult<unknown>>;

/** A table with one handler for every tool: a tool added to the contracts without a line here does not compile. */
export type ToolHandlers = { [Tool in GitHubMcpTool]: ToolHandler<Tool> };

export const done = (result: unknown): ActionResult<unknown> => ({
  ok: true,
  result,
});
export const refused = (refusal: ActionRefusal): ActionResult<unknown> => ({
  ok: false,
  refusal,
});
