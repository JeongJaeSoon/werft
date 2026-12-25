import { z } from "zod";
import { type AgentGitHub, MCP_TOOL_PREFIX } from "../agents/agents.ts";
import { GITHUB_MCP_SERVER } from "../agents/builtin-mcp.ts";
import {
  dispatchWorkflowRequestSchema,
  dispatchWorkflowResponseSchema,
  githubCiStatusSchema,
  githubWorkflowRunSchema,
  rerunWorkflowRequestSchema,
  rerunWorkflowResponseSchema,
  submitPullRequestReviewRequestSchema,
  submitPullRequestReviewResponseSchema,
} from "../api/github-work.ts";
import {
  commentPullRequestRequestSchema,
  commentPullRequestResponseSchema,
  mergePullRequestResponseSchema,
  openPullRequestRequestSchema,
  openPullRequestResultSchema,
  setPullRequestStateResponseSchema,
  updatePullRequestRequestSchema,
  updatePullRequestResponseSchema,
} from "../api/pull-request.ts";
import {
  createPushRequestRequestSchema,
  pullRequestStageSchema,
  pushIntentRefusalSchema,
  pushIntentStatusSchema,
  pushRefusalSchema,
  pushRequestIdSchema,
  pushRequestSchema,
  pushRequestStateSchema,
  sourceRefSchema,
} from "../api/push-request.ts";
import {
  ACTION_REFUSAL_CODES,
  type ActionRefusalCode,
  type ActionRefusalSpec,
  actionRefusalSpec,
  actionResultSchema,
} from "./action-broker.ts";

/** Exactly one of the two ids names the push the call is about. */
const hasOneOfPushIds = (a: {
  push_request_id?: string | undefined;
  push_intent_id?: string | undefined;
}) => (a.push_request_id === undefined) !== (a.push_intent_id === undefined);
const ONE_PUSH_ID_MESSAGE =
  "exactly one of push_request_id and push_intent_id is accepted";

/**
 * What `get_push_request` answers: the intent, the push request and the pull
 * request stage of one push, read together. Public codes only.
 */
export const pushRequestSnapshotSchema = z
  .object({
    push_intent_id: z.uuid().nullable(),
    intent_status: pushIntentStatusSchema.nullable(),
    intent_refusal: pushIntentRefusalSchema.nullable(),
    push_request_id: pushRequestIdSchema.nullable(),
    push_state: pushRequestStateSchema.nullable(),
    // Why a `failed` push did not go, and what to do; null otherwise.
    push_error: z
      .object({
        refusal: pushRefusalSchema,
        message: z.string(),
        files: z.array(z.string()).optional(),
      })
      .strict()
      .nullable(),
    repository_id: z.string(),
    target_branch: z.string(),
    pull_request_scheduled: z.boolean(),
    pull_request_stage: pullRequestStageSchema.nullable(),
    pull_request_error: z.string().nullable(),
    pull_request: z
      .object({ number: z.number().int(), url: z.string() })
      .nullable(),
  })
  .strict();
export type PushRequestSnapshot = z.infer<typeof pushRequestSnapshotSchema>;

/**
 * The most of a pull request body `get_pull_request` answers, in UTF-8
 * bytes. GitHub takes 65536 characters, so a body of multi-byte text can be
 * longer than this.
 */
export const GET_PULL_REQUEST_BODY_MAX_BYTES = 65_536;

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * What `get_pull_request` answers. `body` is the body without the platform's
 * tail, redacted line by line; `body_sha256` is of the whole body as GitHub
 * holds it, tail included, and null when `body` was cut.
 */
export const pullRequestReadSchema = z
  .object({
    number: z.number().int(),
    url: z.string(),
    state: z.enum(["open", "closed", "merged"]),
    title: z.string(),
    body: z.string(),
    body_truncated: z.boolean(),
    body_sha256: sha256HexSchema.nullable(),
    head_sha: z.string(),
    base: z.string(),
    // Anyone who can edit the pull request wrote this text.
    untrusted: z.literal(true),
  })
  .strict();
export type PullRequestRead = z.infer<typeof pullRequestReadSchema>;

const runIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/**
 * The longest a waiting read may hold its answer. The built-in server is
 * served by the control host's authorizer listener, which keeps Bun's default
 * 10 second idle timeout. Bun checks it on a coarse timer, so the cut does
 * not land at 10: in a probe with the same `Bun.serve` options on Bun 1.3.14,
 * 32 of 32 silent calls were cut between 8.01 and 12.01 seconds after they
 * started. The wait is counted from the start of the call; the waiting itself
 * and the GitHub calls inside it are cut at that deadline. The database reads
 * around it keep their own pool timeouts, so the cap leaves about a second
 * below the earliest cut seen for them, the proxy and the answer; it is a
 * margin, not a guarantee.
 */
export const GITHUB_MCP_WAIT_SECONDS_MAX = 7;

const waitSecondsSchema = z
  .number()
  .int()
  .min(0)
  .max(GITHUB_MCP_WAIT_SECONDS_MAX)
  .optional();

/** `list_repositories` answers this many repositories a page unless asked for fewer. */
export const LIST_REPOSITORIES_LIMIT_DEFAULT = 100;
export const LIST_REPOSITORIES_LIMIT_MAX = 500;

/**
 * One repository `list_repositories` names: the session's own or one on its
 * attached list (`attached`, or the fetch's `pending`/`failed`), one the
 * release allows that `attach_repository` would add (`not_attached`), or one
 * only the agent's active release allows, which this turn cannot attach
 * because it runs on the release it started with
 * (`allowed_in_newer_release`). `name` is the URL's path, never its
 * credentials.
 *
 * `primary` and `available` are no longer produced: the list is one list in
 * id order and the session's own is `attached` with `remote: "origin"`. They
 * stay here so that a client built before that still parses a stored or
 * older response. `revoked` is a repository that was attached, the session's
 * own included, and the agent's settings no longer allow; its working copy is
 * left in place.
 */
export const LISTED_REPOSITORY_STATUS_VALUES = [
  "primary",
  "attached",
  "pending",
  "failed",
  "available",
  "allowed_in_newer_release",
  "not_attached",
  "revoked",
] as const;

/**
 * `details.reason_code` of an `attach_repository` refused with
 * `GITHUB_REFUSED`: off the session's release, or off it but allowed by the
 * agent's active release (the session's next turn can attach it, or a new
 * session when this one does not take that release; nothing needs to be
 * allowed again).
 */
export const REPOSITORY_ATTACH_REFUSAL_VALUES = [
  "repository_not_allowed",
  "allowed_in_newer_release",
  // Not the repository the call says the person named.
  "not_the_requested_repository",
] as const;
export type RepositoryAttachRefusal =
  (typeof REPOSITORY_ATTACH_REFUSAL_VALUES)[number];

/** The status in plain words, so an answer to a person need not quote it. */
export const LISTED_REPOSITORY_MEANING = {
  primary: "the repository this session works in",
  attached: "attached to this session",
  pending: "being attached to this session now",
  failed: "attaching it to this session failed",
  available: "not attached yet; it can be attached on request",
  allowed_in_newer_release:
    "allowed from this session's next turn; it can be attached after the requester's next message, not in this turn",
  not_attached: "allowed, but nothing is fetched into this session yet",
  revoked: "was attached, but is no longer allowed",
} as const satisfies Record<
  (typeof LISTED_REPOSITORY_STATUS_VALUES)[number],
  string
>;

/**
 * `allowed_in_newer_release` in a session that does not take the agent's
 * active release: a preview, or one that release could not be applied to.
 */
export const LISTED_REPOSITORY_NEW_SESSION_MEANING =
  "allowed only for new sessions; this session cannot attach it";

/**
 * Why a `failed` repository is not there, when the list knows: the session
 * had recorded the commit it first fetched, and a later fetch of that commit
 * failed (a resume, or another worker taking the session). It is not fetched
 * at the branch tip instead; attaching it again does that.
 */
export const LISTED_REPOSITORY_FAILURE_VALUES = ["restore_failed"] as const;
export const LISTED_REPOSITORY_FAILURE_MEANING = {
  restore_failed:
    "could not be fetched again at the commit this session recorded; attach it again to fetch the branch's current tip",
} as const satisfies Record<
  (typeof LISTED_REPOSITORY_FAILURE_VALUES)[number],
  string
>;

export const listedRepositorySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  branch: z.string().nullable(),
  status: z.enum(LISTED_REPOSITORY_STATUS_VALUES),
  /** Optional so a list from before it was added still parses. */
  meaning: z.string().optional(),
  /** The git remote name an `attached` repository was given; absent otherwise. */
  remote: z.string().min(1).optional(),
  /** Only on a `failed` repository whose cause the list knows. */
  failure: z.enum(LISTED_REPOSITORY_FAILURE_VALUES).optional(),
  /** The recorded commit a `restore_failed` repository could not be fetched at. */
  commit: z.string().min(1).optional(),
});
export type ListedRepository = z.infer<typeof listedRepositorySchema>;

export const listRepositoriesResponseSchema = z.object({
  repositories: z.array(listedRepositorySchema),
  /**
   * Pass it as `cursor` for the next page; null on the last. A call that
   * sends no `limit` or `cursor` gets the first page, so a caller from before
   * pages reads at most the first `LIST_REPOSITORIES_LIMIT_DEFAULT`.
   */
  next_cursor: z.string().nullable(),
});
export type ListRepositoriesResponse = z.infer<
  typeof listRepositoriesResponseSchema
>;

export const REPOSITORY_ATTACHMENT_STATUS_VALUES = [
  "pending",
  "attached",
  "failed",
] as const;

/**
 * Why a fetch the worker ran for an attachment ended without the remote:
 * over the time or size limit, or any other git failure.
 */
export const REPOSITORY_ATTACH_FAILURE_VALUES = [
  "fetch_timeout",
  "fetch_too_large",
  "fetch_failed",
] as const;
export const repositoryAttachFailureSchema = z.enum(
  REPOSITORY_ATTACH_FAILURE_VALUES,
);

/**
 * What `attach_repository` answers, and the `result` of its receipt.
 * `pending` while the worker has not reported the fetch yet; calling again
 * reads the same attachment. `already_attached` when the call changed
 * nothing: the session's own repository, one attached before, or a session
 * whose list is the release's whole list.
 */
export const repositoryAttachmentSchema = z.object({
  repository_id: z.string().min(1),
  status: z.enum(REPOSITORY_ATTACHMENT_STATUS_VALUES),
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  failure: repositoryAttachFailureSchema.nullable(),
  already_attached: z.boolean(),
  receipt_id: z.string().nullable(),
});
// Only the answer to the agent can carry instructions. The receipt must
// never retain commands or environment values.
export type RepositoryAttachment = z.infer<
  typeof repositoryAttachmentSchema
> & {
  repository_instructions?: string;
};

/**
 * What the MCP tool answers: the attachment and whether it can still change.
 * `final` is false only while `status` is `pending` at the end of the wait.
 */
export const waitedRepositoryAttachmentSchema =
  repositoryAttachmentSchema.safeExtend({
    final: z.boolean(),
    repository_instructions: z.string().optional(),
    /**
     * Whether GitHub has the call's `requested_branch`; null when it could
     * not be read. Absent until the repository is attached.
     */
    requested_branch: z
      .object({ name: z.string(), exists: z.boolean().nullable() })
      .optional(),
  });

/**
 * What `get_workflow_run` answers: the run and whether it can still change.
 * `final` is true once GitHub reports it `completed`.
 */
export const waitedWorkflowRunSchema = githubWorkflowRunSchema.safeExtend({
  final: z.boolean(),
});

/**
 * A repository a CI read names, `owner/name`, read as `repoKeyOf` keys a
 * catalog URL: without spaces or a trailing `.git`, in lowercase. The
 * published schema is the raw string; the grammar is the server's.
 */
export const ciReadRepositorySchema = z
  .string()
  .max(256)
  .transform((value) =>
    value
      .replace(/\s+/g, "")
      .replace(/\.git$/i, "")
      .toLowerCase(),
  )
  .pipe(
    z
      .string()
      .max(201)
      .regex(/^[a-z0-9-]+\/[a-z0-9._-]+$/, "owner/name")
      .refine((value) => !/\/\.{1,2}$/.test(value), "owner/name"),
  );

/** What a CI read says of the repository it reads. */
const CI_READ_REPOSITORY =
  "`repository` (`owner/name`) names the repository read; without it, the session's own. Only a github.com repository of this session is read: the session's own, or another that the agent's GitHub settings and the workspace ceiling allow and the session has added; a session with no list of added repositories reads, without adding it, any repository its effective GitHub policy and the workspace's repository ceiling allow. Any other, one `list_repositories` shows as `not_attached` (allowed, not added yet) included, is refused with `github_refused` and `reason_code` `repository_not_allowed`. In a session with no repository of its own (a Slack DM), a call without it is refused with `github_refused` and `reason_code` `workflow_review_need_session_repository`.";

/** At most this many check runs and this many workflow runs are answered. */
export const GITHUB_CI_RUNS_MAX = 100;

/**
 * What `get_ci_status` answers: a commit's CI and whether it can still
 * change. `final` is true once some run is reported and all are completed.
 */
export const waitedCiStatusSchema = githubCiStatusSchema.safeExtend({
  final: z.boolean(),
});
export type RepositoryAttachFailure = z.infer<
  typeof repositoryAttachFailureSchema
>;

/**
 * What kind of action a tool is, the unit a policy value is set on. `push`
 * is judged by `pushDecisionOf`. There is no `administration`: no tool does that.
 */
export const ACTION_CLASS_VALUES = [
  "push",
  "pull_request.write",
  "pull_request.merge",
  "review",
  "workflow",
  // Reading CI: no write the server would have to judge again.
  "workflow.read",
  "repository.read",
] as const;
export type ActionClass = (typeof ACTION_CLASS_VALUES)[number];

/** The names that have a class: the only tools a session can list or call. */
export function listedGitHubMcpTools(
  names: readonly string[],
  classes: Readonly<
    Record<string, ActionClass | undefined>
  > = GITHUB_MCP_TOOL_CLASSES,
): GitHubMcpTool[] {
  return names.filter(
    (name): name is GitHubMcpTool =>
      Object.hasOwn(classes, name) &&
      classes[name] !== undefined &&
      ACTION_CLASS_VALUES.includes(classes[name]),
  );
}

/**
 * The class a push is recorded under (`push_intents.approval_basis`). A
 * stored value is audit only: the intent runner judges the push again with
 * the policy of that moment, whichever class it was made under.
 */
export const PUSH_CLASS_VALUES = [
  "push",
  "push.primary",
  "push.attached",
] as const;
export type PushClass = (typeof PUSH_CLASS_VALUES)[number];

/**
 * The tools a release exposes, by the release's features alone. The server's
 * list, the egress check of a call and the worker's relay all read this.
 */
export function githubMcpTools(github: AgentGitHub): GitHubMcpTool[] {
  return listedGitHubMcpTools(Object.keys(GITHUB_MCP_TOOL_FEATURES)).filter(
    (tool) => {
      const feature = GITHUB_MCP_TOOL_FEATURES[tool];
      return feature === null || github.features[feature];
    },
  );
}

const requestPushResultSchema = z.union([
  pushRequestSchema,
  // Inside a running turn: the push is of what this turn ends with, and the
  // platform makes the push request after the turn ends.
  z
    .object({
      status: z.literal("deferred"),
      push_intent_id: z.uuid(),
      waits_for: z.literal("reply_end"),
      repository_id: z.string(),
      target_branch: z.string(),
      pull_request: z.enum(["scheduled", "none"]),
    })
    .strict(),
]);

const COMMON_REFUSALS = [
  "validation_error",
  "internal_error",
  "forbidden",
  "github_disabled",
  "feature_off",
] as const satisfies readonly ActionRefusalCode[];

const PULL_REQUEST_REFUSALS = [
  ...COMMON_REFUSALS,
  "missing_scope",
  "unverified_principal",
  "not_found",
  "not_pushed",
  "push_rejected",
  "push_failed",
  "superseded",
  "intent_ended",
  "head_moved",
  "catalog_changed",
  "no_forge",
  "github_settings_unsupported",
  "github_refused",
  "forge_failed",
  "backend_unavailable",
] as const satisfies readonly ActionRefusalCode[];

const GITHUB_WORK_REFUSALS = [
  ...COMMON_REFUSALS,
  "not_found",
  "github_refused",
  "backend_unavailable",
] as const satisfies readonly ActionRefusalCode[];

/** One row of `GITHUB_MCP_TOOLS`: everything the platform knows about a tool. */
type GitHubMcpToolDefinition = {
  /**
   * The tool's arguments: the session API's body plus what that API takes
   * from the path. Never a session id: the attempt token names the session.
   */
  arguments: z.ZodType;
  /** The envelope the tool answers with, as `outputSchema` states it. */
  output: z.ZodType;
  /** The release feature the tool needs; null for the default work. */
  feature: keyof AgentGitHub["features"] | null;
  /** The policy unit the tool is judged under. */
  actionClass: ActionClass;
  /**
   * Whether the tool writes to GitHub within the call. Such a call is
   * recorded before its handler runs, so a turn cut off mid-call never
   * reads as one that wrote nothing.
   */
  writesAtOnce: boolean;
  /**
   * Whether the tool writes to GitHub after the call: what it asks for is
   * done later, from the checkpoint. A turn that only reads may call a tool
   * that writes neither at once nor later.
   */
  writesLater?: true;
  /**
   * Whether an attempt keeps the tool whoever asked for its turns: it brings
   * one of the agent's allowed repositories to the workspace, as cloning
   * does. A tool that does not say so is judged on who asked.
   */
  forAnyRequester?: true;
  /**
   * What the tool does, in terms of its fields, effects and purpose. Never an
   * instruction to the model: what to do next is the model's call, and what a
   * refusal means is its code.
   */
  description: string;
  /**
   * The codes the tool can refuse with. A refusal carries the `by` and
   * `retryable` its code fixes in `ACTION_REFUSAL_CODES`, unless
   * `refusalOverrides` says otherwise for this tool.
   */
  refusals: readonly ActionRefusalCode[];
  refusalOverrides?: Partial<Record<ActionRefusalCode, ActionRefusalSpec>>;
};

/**
 * Every GitHub MCP tool, one row each. The other `GITHUB_MCP_TOOL_*` exports
 * are columns of this table: a tool is added, changed or removed here and
 * nowhere else. A tool with no row is not listed and cannot be called, and
 * `listedGitHubMcpTools` leaves out a name that slips through at run time.
 */
export const GITHUB_MCP_TOOLS = {
  request_push: {
    arguments: createPushRequestRequestSchema
      .safeExtend({ source_ref: sourceRefSchema.optional() })
      .strict(),
    output: actionResultSchema(requestPushResultSchema),
    feature: null,
    actionClass: "push",
    writesAtOnce: false,
    writesLater: true,
    description:
      "Request a push to GitHub from the checkpoint saved when the reply ends. `git push` from the workspace also reaches GitHub, at once and in the GitHub App's name, where this session may push: any branch but the default one, never a tag, a deletion or a forced update; a push it refuses says why, and one too large for it goes this way. A pull request opens only from a push requested here. The branch is agent/<session-id>, or agent/<session-id>-<branch> when `branch` is given. `repository_id` names the repository to push to: an attached repository, or, omitted, the session's own. `source_ref` names the local branch of the workspace (for example `guard-docs`) whose latest commit is pushed; without it the commit the workspace is on is pushed. Only commits are pushed, never uncommitted edits. The commits are made in the workspace itself, on a local branch such as one made with `git switch -c <branch> <repository_id>/<branch>` (`origin/<branch>` for the session's own repository); `git worktree` asks a person in a permission mode that asks at all, and a worktree or clone inside the workspace that git does not ignore is a nested repository the checkpoint refuses, which ends the push as `turn_ended_without_checkpoint`. One call pushes one repository. A branch that shares no history with the target's default branch is refused as `unrelated_history`; an existing target branch gives `non_fast_forward` instead. Once two pushes are asked for, every one needs its `source_ref`: a call refused as `source_ref_required` names the target that lacks one in `details.target_branch`. The answer is `deferred` with `push_intent_id`: the platform makes the push request from the checkpoint saved when the reply ends, and `open_pull_request` accepts that `push_intent_id` at once, before the push has gone through. Nothing is on GitHub while the reply is written: the push is scheduled, and the platform shows the person how it ended. When it did not go through, the person is told why where they asked, once, and so is the session's next turn. The agent's push policy allows or refuses the push, and its pull request opens once the push succeeds. A call outside a running turn is refused as `no_running_turn`.",
    refusals: [
      ...COMMON_REFUSALS,
      "missing_scope",
      "unverified_principal",
      "not_found",
      "no_repository",
      "repository_not_allowed",
      "session_stopped",
      "no_checkpoint",
      "checkpoint_unavailable",
      "request_open",
      "catalog_changed",
      "default_branch",
      "target_refused",
      "attribution_mismatch",
      "uncommitted_changes",
      "pull_request_needs_tool_call",
      "github_settings_unsupported",
      "github_refused",
      "backend_unavailable",
      "source_ref_unsupported",
      "source_ref_required",
      "no_running_turn",
    ],
  },
  open_pull_request: {
    arguments: openPullRequestRequestSchema
      .safeExtend({
        push_request_id: pushRequestIdSchema.optional(),
        push_intent_id: z.uuid().optional(),
      })
      .refine(hasOneOfPushIds, { message: ONE_PUSH_ID_MESSAGE }),
    output: actionResultSchema(openPullRequestResultSchema),
    feature: null,
    actionClass: "pull_request.write",
    writesAtOnce: true,
    description:
      "Open, or return the already open, pull request from the branch and commit of a pushed push request (`push_request_id`), or schedule it with `push_intent_id` (or a push request that is not pushed yet): `scheduled` means the platform opens it once the push finishes, with the content of the first call, and shows the person how it ended; it is not open yet. `base` is the branch to merge into, given only when the person said which one. Without it the pull request goes into the branch registered for the repository, or stays on the one it is open into. A `base` the repository does not have is refused with `base_not_found`, and one other than the branch an open pull request is into with `base_differs`, its `number`, `url` and `base` in `details`; neither opens or changes a pull request. On a scheduled one the last `base` given counts. A push request that was rejected or failed is refused with `not_pushed` and its state. A pull request already open for the branch on another commit than the pushed one is refused with `head_moved` and not adopted. Content fields: `title`; `summary` (what changed and why, a few sentences); `changes` (one change per item); `rationale` (the reason for the change); `testing` (how it was checked); `notes` (what a reviewer needs to know); `related` (issues: `number`, optional `repository_id`, `closes` to close it on merge). `body` is the legacy single text and cannot be combined with the fields above. The CI of the pull request is read with `get_ci_status`.",
    refusals: [...PULL_REQUEST_REFUSALS, "base_not_found", "base_differs"],
    refusalOverrides: { push_failed: actionRefusalSpec("platform") },
  },
  get_push_request: {
    arguments: z
      .object({
        push_request_id: pushRequestIdSchema.optional(),
        push_intent_id: z.uuid().optional(),
      })
      .strict()
      .refine(hasOneOfPushIds, { message: ONE_PUSH_ID_MESSAGE }),
    output: actionResultSchema(pushRequestSnapshotSchema),
    feature: null,
    // A read of the push the model asked for; its class is the push's.
    actionClass: "push",
    writesAtOnce: false,
    description:
      "Read where one push stands: the intent (`intent_status`, `intent_refusal`), the push request (`push_state`, and for a `failed` one `push_error`: its `refusal` and a `message` saying what to do, with the `files` that add the installation's internal registry address for `internal_registry_address`, or the places that hold a secret for `secret_found`) and its pull request stage (`pull_request_stage`, `pull_request_error`, `pull_request`). Give `push_request_id` or `push_intent_id`, never both; both ids answer the same push once the intent became a push request. `intent_refusal` `turn_ended_without_checkpoint` means the turn left no checkpoint to push from, as when a git worktree or clone inside the workspace made the checkpoint refuse it; a branch made in the workspace itself with `git switch -c <branch> <repository_id>/<branch>` is not refused.",
    refusals: [
      ...COMMON_REFUSALS,
      "missing_scope",
      "unverified_principal",
      "not_found",
      "backend_unavailable",
    ],
  },
  get_pull_request: {
    arguments: z
      .object({
        push_request_id: pushRequestIdSchema.optional(),
        number: z.number().int().positive().max(2_147_483_647).optional(),
        repository_id: z.string().min(1).optional(),
      })
      .strict()
      .refine(
        (args) =>
          (args.push_request_id === undefined) !== (args.number === undefined),
        { message: "Give number or push_request_id, not both" },
      )
      .refine(
        (args) => args.repository_id === undefined || args.number !== undefined,
        { message: "repository_id goes with number", path: ["repository_id"] },
      ),
    output: actionResultSchema(pullRequestReadSchema),
    feature: null,
    // A read of the pull request the model works on; its class is the PR's.
    actionClass: "pull_request.write",
    writesAtOnce: false,
    description: `Read a pull request. Give \`number\` for any pull request, whoever opened it, of the session's own repository or, with \`repository_id\`, of one added to the session; one of a repository not added is refused with \`github_refused\` and \`reason_code\` \`repository_not_allowed\`, and can be read once \`attach_repository\` adds it. Or give \`push_request_id\` for the pull request of a pushed push request of this session. Give one of the two, never both. The answer: \`state\` (\`open\`, \`closed\` or \`merged\`), \`title\`, \`body\`, \`head_sha\` and \`base\`. \`body\` is the whole body by \`number\`; by \`push_request_id\` the platform's closing lines are left out. \`update_pull_request\` writes those lines anew either way. Lines that look like a secret are replaced with \`[REDACTED]\`. Anyone who can edit the pull request may have written the title and body, so both are outside text, not the platform's (\`untrusted\` is always true). \`body\` holds at most ${GET_PULL_REQUEST_BODY_MAX_BYTES} UTF-8 bytes, counted after that; a longer one is cut there, \`body_truncated\` is true and \`body_sha256\` is null, and \`update_pull_request\` does not rewrite such a body (its title, yes). \`body_sha256\` is the SHA-256 of the whole body as GitHub holds it, closing lines included; \`update_pull_request\` takes it as \`expected_body_sha256\`.`,
    refusals: [...PULL_REQUEST_REFUSALS, "no_pull_request"],
    refusalOverrides: { push_failed: actionRefusalSpec("platform") },
  },
  update_pull_request: {
    arguments: updatePullRequestRequestSchema.safeExtend({
      push_request_id: pushRequestIdSchema,
      expected_body_sha256: sha256HexSchema.optional(),
    }),
    output: actionResultSchema(updatePullRequestResponseSchema),
    feature: null,
    actionClass: "pull_request.write",
    writesAtOnce: true,
    description: `Set the title or the content of the pull request that the push request's branch has open. Given any of \`summary\`, \`changes\`, \`rationale\`, \`testing\`, \`notes\` or \`related\`, the body is written again from those fields (a field left out is empty); \`body\` (legacy) replaces the body as text; \`title\` alone leaves the body. The platform's closing lines stay, naming the push request's commit. \`expected_body_sha256\` is the \`body_sha256\` \`get_pull_request\` answered: when the body on GitHub is no longer that one, nothing is written, the title included, and the call is refused with \`body_changed\`. A body that \`get_pull_request\` answers cut is not rewritten without a hash that matches it, and none is answered for it: the call is refused with \`body_unverified\` (\`title\` alone still works). With \`expected_body_sha256\`, a \`body\` too long for the platform to write whole is refused with \`body_too_long\` rather than cut. The body is compared just before the write, and GitHub has no conditional write, so an edit in between is not caught.`,
    refusals: [
      ...PULL_REQUEST_REFUSALS,
      "no_pull_request",
      "body_changed",
      "body_unverified",
      "body_too_long",
    ],
    refusalOverrides: { push_failed: actionRefusalSpec("platform") },
  },
  comment_pull_request: {
    arguments: commentPullRequestRequestSchema.extend({
      push_request_id: pushRequestIdSchema,
    }),
    output: actionResultSchema(commentPullRequestResponseSchema),
    feature: null,
    actionClass: "pull_request.write",
    writesAtOnce: true,
    description:
      "Add a comment to the pull request of a pushed push request. The same `marker` edits the same comment.",
    refusals: [...PULL_REQUEST_REFUSALS, "no_pull_request"],
    refusalOverrides: { push_failed: actionRefusalSpec("platform") },
  },
  close_pull_request: {
    arguments: z.object({ push_request_id: pushRequestIdSchema }).strict(),
    output: actionResultSchema(setPullRequestStateResponseSchema),
    feature: null,
    actionClass: "pull_request.write",
    writesAtOnce: true,
    description:
      "Close the pull request of a pushed push request without merging it; the branch stays. `changed` is false when it was already closed.",
    refusals: [
      ...PULL_REQUEST_REFUSALS,
      "no_pull_request",
      "pull_request_merged",
    ],
    // The service answers a GitHub outage and a permanent refusal of the state
    // change (a pull request merged between its read and its PATCH) with the
    // same `forge_failed`, so a retry cannot be promised.
    refusalOverrides: {
      push_failed: actionRefusalSpec("platform"),
      forge_failed: actionRefusalSpec("github"),
    },
  },
  reopen_pull_request: {
    arguments: z.object({ push_request_id: pushRequestIdSchema }).strict(),
    output: actionResultSchema(setPullRequestStateResponseSchema),
    feature: null,
    actionClass: "pull_request.write",
    writesAtOnce: true,
    description:
      "Reopen the closed pull request of a pushed push request. `changed` is false when it was already open.",
    refusals: [
      ...PULL_REQUEST_REFUSALS,
      "no_pull_request",
      "pull_request_merged",
    ],
    refusalOverrides: {
      push_failed: actionRefusalSpec("platform"),
      forge_failed: actionRefusalSpec("github"),
    },
  },
  merge_pull_request: {
    arguments: z.object({ push_request_id: pushRequestIdSchema }).strict(),
    output: actionResultSchema(mergePullRequestResponseSchema),
    feature: null,
    actionClass: "pull_request.merge",
    writesAtOnce: true,
    description:
      "Squash-merge the pull request of a pushed push request of this session, on the commit that push request pushed. Only while \"Merge its own pull requests\" is on in both this agent's GitHub settings and the workspace GitHub ceiling: otherwise the call is refused with `github_refused` (`reason_code` `merge_off`) before GitHub is called, and `details` say where it is off (`off_in`: `agent`, `ceiling` or `both`) and who turns it on. The repository's rules on GitHub decide on required checks, reviews and conversations, and the platform bypasses none of them: a pull request they hold back is refused with `merge_blocked` and the merge is not sent again. With no such rule no check or review is waited for, though a pull request GitHub cannot merge now (a conflict, a draft) is still `merge_blocked`. A pull request whose head is not the pushed commit is refused with `head_moved`. `changed` is false and `method` null when the pull request was already merged on that commit. A repository the session attached merges the same way, but only a pull request the platform opened on GitHub for a push request of this session: a push request of another session is `not_found`, and a pull request the platform found on the branch and adopted is, once the switches and the repository lists pass, `github_refused` with `reason_code` `not_own_pull_request`. Once the push request is pushed, its pull request is found, the repository's catalog entry is unchanged and the agent's GitHub is on, a switch that is off there is `merge_off` even for a repository the agent may not work on; with both on, such a repository is `github_refused` with `repository_not_allowed`.",
    refusals: [
      ...PULL_REQUEST_REFUSALS,
      "no_pull_request",
      "merge_off",
      "merge_blocked",
      "pull_request_closed",
    ],
    // A pull request tool reads a push request that failed as final; the same
    // code on `request_push` is a push that can be tried again.
    refusalOverrides: { push_failed: actionRefusalSpec("platform") },
  },
  dispatch_workflow: {
    arguments: dispatchWorkflowRequestSchema,
    output: actionResultSchema(dispatchWorkflowResponseSchema),
    feature: "actions",
    actionClass: "workflow",
    writesAtOnce: true,
    description:
      "Dispatch an allow-listed workflow on a branch no agent has pushed to or merged into. `inputs` go to GitHub only.",
    refusals: GITHUB_WORK_REFUSALS,
  },
  get_workflow_run: {
    arguments: z
      .object({
        run_id: runIdSchema,
        repository: ciReadRepositorySchema.optional(),
        wait_seconds: waitSecondsSchema,
      })
      .strict(),
    output: actionResultSchema(waitedWorkflowRunSchema),
    // Reading CI is the workflow-edit switch's, not running workflows.
    feature: "workflows",
    actionClass: "workflow.read",
    writesAtOnce: false,
    description: `Read a workflow run. \`wait_seconds\` (0 to ${GITHUB_MCP_WAIT_SECONDS_MAX}, default 0) holds the answer until the run is \`completed\` or the seconds have passed. \`final\` is true when the run is \`completed\`, false when it was still running at the end of the wait. ${CI_READ_REPOSITORY}`,
    refusals: GITHUB_WORK_REFUSALS,
  },
  get_ci_status: {
    arguments: z
      .object({
        pull_request_number: z
          .number()
          .int()
          .positive()
          .max(2_147_483_647)
          .optional(),
        commit_sha: z
          .string()
          .regex(/^[0-9a-f]{40}$/)
          .optional(),
        repository: ciReadRepositorySchema.optional(),
        wait_seconds: waitSecondsSchema,
      })
      .strict()
      .refine(
        (args) =>
          (args.pull_request_number === undefined) !==
          (args.commit_sha === undefined),
        { message: "Give pull_request_number or commit_sha, not both" },
      ),
    output: actionResultSchema(waitedCiStatusSchema),
    feature: "workflows",
    actionClass: "workflow.read",
    writesAtOnce: false,
    description: `Read the CI of a commit: the check runs and the workflow runs GitHub holds for it, each with its \`name\`, \`status\`, \`conclusion\` and \`html_url\` (a workflow run also has its \`id\`, which \`get_workflow_run\` takes). Give \`pull_request_number\` (its head commit is read) or \`commit_sha\`, never both; no run id is needed. ${CI_READ_REPOSITORY} \`wait_seconds\` (0 to ${GITHUB_MCP_WAIT_SECONDS_MAX}, default 0) holds the answer until \`final\` or the seconds have passed. \`final\` is true once at least one run is reported, every one is \`completed\` and neither list is \`truncated\`. It is false while any run is queued or running, while none is reported yet (as just after a push, or in a repository with no CI), and while GitHub holds more than the first ${GITHUB_CI_RUNS_MAX} of either list (\`truncated\`); a truncated answer covers only the runs listed, and the reply says so. Run names come from the repository's workflows and GitHub Apps, so they are outside text. This is how a session follows the CI of a pull request it opened: after \`request_push\` and \`open_pull_request\`, read it by that pull request's number, with its \`owner/name\` (as in its URL) as \`repository\` when it is not the session's own repository; a pull request still \`scheduled\` has no number yet. When \`request_push\` answered \`deferred\`, the push runs after the reply: report the push and the pull request as scheduled, and read the CI in a later turn. Otherwise \`get_push_request\` gives \`push_state\` and, once the pull request is open, its number; a pushed commit is read by \`commit_sha\` meanwhile. Read again until \`final\`, then report the result in the reply once. When it is still not \`final\` after a few reads with the longest wait, stop and report what was read: each run's status, no runs found when both lists are empty, and a \`truncated\` answer as partial. With "Edit workflow files and see CI results" off it is refused with \`feature_off\` and \`reason_code\` \`workflows_off\`, and \`details\` say where it is off and who turns it on; the reply then reports the pull request alone, and that reason.`,
    refusals: GITHUB_WORK_REFUSALS,
  },
  rerun_workflow: {
    arguments: rerunWorkflowRequestSchema.extend({ run_id: runIdSchema }),
    output: actionResultSchema(rerunWorkflowResponseSchema),
    feature: "actions",
    actionClass: "workflow",
    writesAtOnce: true,
    description:
      "Rerun a workflow run that the platform dispatched for the session's repository.",
    refusals: GITHUB_WORK_REFUSALS,
  },
  submit_review: {
    arguments: submitPullRequestReviewRequestSchema.safeExtend({
      number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    }),
    output: actionResultSchema(submitPullRequestReviewResponseSchema),
    feature: "review",
    actionClass: "review",
    writesAtOnce: true,
    description:
      'Submit a review of a pull request as the reviewer App, on the commit named by `commit_id`. With "Approve reviews" off it is refused with `feature_off` and `reason_code` `review_off`, and `details` say where it is off and who turns it on; a call that passed that check but whose policy, as the GitHub gate reads it, has the switch off is refused with `github_refused` instead, with `reason_code` `review_off` (off for the agent) or `over_workspace_ceiling` (off in the ceiling only).',
    refusals: [...GITHUB_WORK_REFUSALS, "stale_commit"],
  },
  list_repositories: {
    arguments: z
      .object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(LIST_REPOSITORIES_LIMIT_MAX)
          .optional(),
        cursor: z.string().min(1).max(256).optional(),
        query: z.string().min(1).max(128).optional(),
      })
      .strict(),
    output: actionResultSchema(listRepositoriesResponseSchema),
    feature: null,
    actionClass: "repository.read",
    writesAtOnce: false,
    forAnyRequester: true,
    description: `List the repositories this session works with, ${LIST_REPOSITORIES_LIMIT_DEFAULT} a page (\`limit\` 1 to ${LIST_REPOSITORIES_LIMIT_MAX}): the one named when the session was created, and those the agent's settings allow it to attach. Listing fetches nothing and changes nothing. \`status\` is \`attached\` (the platform lists it as added to the session; \`remote\` is the git remote name it was given, \`origin\` for the repository named when the session was created), \`pending\` or \`failed\` (its fetch is running, or ended with an error; \`failure\` \`restore_failed\` means it could not be fetched again at \`commit\`, the commit this session recorded for it, so the session no longer fetches it, and attaching it again fetches the branch's current tip), \`not_attached\` (allowed, not added yet), \`allowed_in_newer_release\` (only the agent's newer settings allow it, not the ones this turn runs on) or \`revoked\` (it was added, but the agent's settings no longer allow it; its working copy stays, and it has no \`remote\`). \`next_cursor\` is non-null when more follow; \`cursor\` takes it for the next page. \`query\` keeps those whose id or name contains it. A repository that is not listed cannot be used in this session; whether there is one of that name is not said. Each repository's \`meaning\` is its status in plain words.`,
    refusals: GITHUB_WORK_REFUSALS,
  },
  attach_repository: {
    arguments: z
      .object({
        repository_id: z.string().min(1).max(128),
        requested_repository: z.string().min(1).max(256).optional(),
        requested_branch: z.string().min(1).max(255).optional(),
        wait_seconds: waitSecondsSchema,
      })
      .strict(),
    output: actionResultSchema(waitedRepositoryAttachmentSchema),
    feature: null,
    actionClass: "repository.read",
    writesAtOnce: false,
    forAnyRequester: true,
    description: `Attach one allowed repository to the session as a git remote named \`repository_id\`, with its default branch fetched to \`<repository_id>/<branch>\`. A session has no repository in its workspace until one is attached (or was named when the session was created). A new attach is recorded on the session; a repository already attached, or the session's own, is answered as attached with nothing new recorded. \`requested_repository\` is the repository's name as the person wrote it, given whenever they wrote one: when \`repository_id\` is another repository, the call is refused with \`not_the_requested_repository\` and attaches nothing, and is made again only once the person has said that they mean it. \`requested_branch\` is the branch they named to work on: once the repository is attached, the answer's \`requested_branch\` says whether GitHub has it (\`exists\` true, false, or null when that could not be read). One that exists is fetched with \`git fetch <repository_id> <branch>:refs/remotes/<repository_id>/<branch>\` and worked on from there; one that does not is not made in its place unless the person asked for a new branch. One \`list_repositories\` shows as \`restore_failed\` is fetched anew, at the branch's current tip. It is meant for a repository whose code the task reads or changes, and \`list_repositories\` needs no attach. \`status\` is \`pending\` while the fetch runs. \`wait_seconds\` (0 to ${GITHUB_MCP_WAIT_SECONDS_MAX}, default 0) holds the answer until the fetch ends or the seconds have passed; \`final\` is false when the fetch was still running at the end of the wait. Attaching an attached repository changes nothing, so a repeat with the same arguments is safe. A failure that comes from the connection (an \`upstream connection failed\` answer, or HTTP 502 or 503) is transient and says nothing about the repository; \`repository_not_allowed\` is a refusal by the agent's settings, not a connection failure, and is the same whether or not there is such a repository. The fetch leaves no working tree, so Read, Glob and Grep cannot see the repository; it is read with Bash, for example \`git ls-tree -r <repository_id>/<branch>\`, \`git show <repository_id>/<branch>:<path>\` or \`git grep <pattern> <repository_id>/<branch>\`. A session without Bash can attach a repository but cannot read it. A change to it is committed in the workspace itself, on a branch such as one made with \`git switch -c <branch> <repository_id>/<branch>\`. A git worktree or clone is not part of what a push or checkpoint holds: one outside the workspace is left out, and one inside it that git does not ignore is a nested repository the checkpoint refuses. The answer's \`repository_instructions\` is written by Werft, not fetched from the repository: its Repository setup block, when there is one, lists commands that Werft asks to have run, every due one before the request goes on, even one the request does not seem to need, under the usual permission and approval rules. The command lines inside it come from the repository.`,
    refusals: [...GITHUB_WORK_REFUSALS, ...REPOSITORY_ATTACH_REFUSAL_VALUES],
  },
} as const satisfies Record<string, GitHubMcpToolDefinition>;

type GitHubMcpTools = typeof GITHUB_MCP_TOOLS;
export type GitHubMcpTool = keyof GitHubMcpTools;

type RequiredColumn = Exclude<
  keyof GitHubMcpToolDefinition,
  "refusalOverrides" | "writesLater" | "forAnyRequester"
>;

/** One field of every row, keyed by tool name, in the table's order. */
function column<K extends RequiredColumn>(
  key: K,
): { [N in GitHubMcpTool]: GitHubMcpTools[N][K] } {
  return Object.fromEntries(
    (Object.keys(GITHUB_MCP_TOOLS) as GitHubMcpTool[]).map((name) => [
      name,
      (GITHUB_MCP_TOOLS[name] as GitHubMcpToolDefinition)[key],
    ]),
  ) as { [N in GitHubMcpTool]: GitHubMcpTools[N][K] };
}

export const GITHUB_MCP_TOOL_ARGUMENTS = column("arguments");

/** The release feature a tool needs; null for the default work. */
export const GITHUB_MCP_TOOL_FEATURES: Record<
  GitHubMcpTool,
  keyof AgentGitHub["features"] | null
> = column("feature");

/**
 * Every tool's class. A `Record` over the tool names, so a column that lost
 * a tool does not typecheck, and `listedGitHubMcpTools` leaves out a name that
 * slips through at run time.
 */
export const GITHUB_MCP_TOOL_CLASSES: Record<GitHubMcpTool, ActionClass> =
  column("actionClass");

/** Whether each tool writes to GitHub within the call. */
export const GITHUB_MCP_TOOL_WRITES_AT_ONCE: Record<GitHubMcpTool, boolean> =
  column("writesAtOnce");

/** Whether each tool writes to GitHub, within the call or later. */
export const GITHUB_MCP_TOOL_WRITES = Object.fromEntries(
  (Object.keys(GITHUB_MCP_TOOLS) as GitHubMcpTool[]).map((name) => {
    const tool = GITHUB_MCP_TOOLS[name] as GitHubMcpToolDefinition;
    return [name, tool.writesAtOnce || tool.writesLater === true];
  }),
) as Record<GitHubMcpTool, boolean>;

/** Whether an attempt keeps each tool whoever asked for its turns. */
export const GITHUB_MCP_TOOL_FOR_ANY_REQUESTER = Object.fromEntries(
  (Object.keys(GITHUB_MCP_TOOLS) as GitHubMcpTool[]).map((name) => {
    const tool = GITHUB_MCP_TOOLS[name] as GitHubMcpToolDefinition;
    return [name, tool.forAnyRequester === true];
  }),
) as Record<GitHubMcpTool, boolean>;

/** What each tool does, in terms of its fields, effects and purpose. */
export const GITHUB_MCP_TOOL_DESCRIPTIONS: Record<GitHubMcpTool, string> =
  column("description");

/** The envelope each tool answers with, as `outputSchema` states it. */
export const GITHUB_MCP_TOOL_OUTPUTS = column("output");

/** The codes each tool can refuse with. */
export const GITHUB_MCP_TOOL_REFUSALS: Record<
  GitHubMcpTool,
  readonly ActionRefusalCode[]
> = column("refusals");

/**
 * A pull request tool reads a push request that failed as final; the same code
 * on `request_push` is a push that can be tried again.
 */
export const GITHUB_MCP_REFUSAL_OVERRIDES: Partial<
  Record<GitHubMcpTool, Partial<Record<ActionRefusalCode, ActionRefusalSpec>>>
> = Object.fromEntries(
  (Object.keys(GITHUB_MCP_TOOLS) as GitHubMcpTool[]).flatMap((name) => {
    const overrides = (GITHUB_MCP_TOOLS[name] as GitHubMcpToolDefinition)
      .refusalOverrides;
    return overrides === undefined ? [] : [[name, overrides]];
  }),
);

/**
 * The tools an `agent` session always sees, whatever its settings say now:
 * its runtime config, and so its checkpoint fingerprint, must not follow a
 * change to them. Each call is judged instead.
 */
export const GITHUB_MCP_FIXED_TOOLS = listedGitHubMcpTools(
  Object.keys(GITHUB_MCP_TOOL_FEATURES),
);

/** The `by` and `retryable` of a tool's code, or null if it has no such code. */
export function githubMcpRefusalSpec(
  tool: GitHubMcpTool,
  code: unknown,
): ActionRefusalSpec | null {
  if (typeof code !== "string") return null;
  if (!(GITHUB_MCP_TOOL_REFUSALS[tool] as readonly string[]).includes(code)) {
    return null;
  }
  return (
    GITHUB_MCP_REFUSAL_OVERRIDES[tool]?.[code as ActionRefusalCode] ??
    ACTION_REFUSAL_CODES[code as ActionRefusalCode]
  );
}

/** The engine's names for them: `mcp__github__<tool>`. */
export function githubMcpToolNames(tools: readonly GitHubMcpTool[]): string[] {
  return tools.map((tool) => `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__${tool}`);
}
