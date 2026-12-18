import { z } from "zod";

// What an agent's own turn may read of a repository before it proposes work:
// the tools, their arguments, why a read is refused, and the place a read is
// recorded as. Only the place is ever kept, never what was read.

/**
 * The repository read tools of a conversation turn, served by the control
 * host for the agent's own turns only. `list_repositories` reads the agent's
 * settings, not GitHub.
 */
export const CONVERSATION_REPOSITORY_READ_TOOL_VALUES = [
  "list_repositories",
  "read_repository_tree",
  "read_repository_file",
  "read_pull_request",
  // A pull request's changed files, or one file's patch.
  "read_pull_request_files",
  "read_ci_status",
  "read_ci_log",
] as const;
export const conversationRepositoryReadToolSchema = z.enum(
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
);
export type ConversationRepositoryReadTool = z.infer<
  typeof conversationRepositoryReadToolSchema
>;

/** What a read takes from GitHub, and so what its token is granted. */
export const REPOSITORY_READ_KIND_VALUES = [
  "tree",
  "file",
  "pull_request",
  "ci_status",
  "ci_log",
] as const;
export type RepositoryReadKind = (typeof REPOSITORY_READ_KIND_VALUES)[number];

const KIND_OF_TOOL: Record<
  ConversationRepositoryReadTool,
  RepositoryReadKind | null
> = {
  list_repositories: null,
  read_repository_tree: "tree",
  read_repository_file: "file",
  read_pull_request: "pull_request",
  read_pull_request_files: "pull_request",
  read_ci_status: "ci_status",
  read_ci_log: "ci_log",
};

/** The kind of a tool's read; null for one that reads nothing from GitHub. */
export function repositoryReadKindOf(
  tool: ConversationRepositoryReadTool,
): RepositoryReadKind | null {
  return KIND_OF_TOOL[tool];
}

/**
 * Why a repository read is refused. The first six are the turn's place and
 * the path; the gate's three say only which door is shut, its log the why.
 */
export const CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES = [
  // Not the agent's own turn in a channel: a person's, a routine's, a DM's.
  "tool_not_allowed",
  // The agent is not bound to the channel now: it left, waits for an invite,
  // its binding is off, stopped or revoked, or its app was uninstalled.
  "channel_not_bound",
  "external_shared_channel",
  // Slack did not say whether another organization shares the channel.
  "audience_unconfirmed",
  // A private repository, or one not known to be public, in a channel.
  "private_repository",
  // A path that looks like an env file, a key or a certificate.
  "blocked_path",
  // Outside the agent's repositories or the workspace's.
  "repository_not_allowed",
  // The agent's GitHub is off, its settings unreadable, or no App installed.
  "github_disabled",
  // A CI read where the workflows feature is off, for the agent or workspace.
  "ci_read_disabled",
  "not_found",
  // GitHub did not answer in time or answered 429: not asked again this turn.
  "unavailable",
] as const;
export type ConversationRepositoryReadRefusal =
  (typeof CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES)[number];

/** What a repository read came to, as it is counted: read, or why refused. */
export const REPOSITORY_READ_OUTCOME_VALUES = [
  "read",
  ...CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES,
] as const;
export type RepositoryReadOutcome =
  (typeof REPOSITORY_READ_OUTCOME_VALUES)[number];

/** The most characters of a path a read takes. */
export const REPOSITORY_PATH_CHARS = 1_024;

// A path is shown back to the model and to admins.
const hasControl = (text: string) =>
  [...text].some((char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });

/**
 * A path inside a repository, relative to its root: segments joined by `/`,
 * none empty, `.` or `..`, and no backslash or control character.
 */
export const repositoryPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_PATH_CHARS)
  .refine(
    (path) =>
      !hasControl(path) &&
      !path.includes("\\") &&
      path
        .split("/")
        .every(
          (segment) => segment !== "" && segment !== "." && segment !== "..",
        ),
  );

/**
 * The catalog id a draft's `repository` takes, as the agent's list gives it.
 * No control character: it is logged, and kept as a place.
 */
const repositorySchema = z
  .string()
  .min(1)
  .max(128)
  .refine((id) => !hasControl(id));
const numberSchema = z.int().positive();
const commitSchema = z.string().regex(/^[0-9a-f]{40}$/);

/** Each tool's arguments; a line number counts from 1. */
export const conversationRepositoryReadArgsSchemas = {
  list_repositories: z.object({}).strict(),
  read_repository_tree: z
    .object({
      repository: repositorySchema,
      // None: the repository's root.
      path: repositoryPathSchema.optional(),
    })
    .strict(),
  read_repository_file: z
    .object({
      repository: repositorySchema,
      path: repositoryPathSchema,
      from_line: numberSchema.optional(),
    })
    .strict(),
  read_pull_request: z
    .object({ repository: repositorySchema, number: numberSchema })
    .strict(),
  read_pull_request_files: z
    .object({
      repository: repositorySchema,
      number: numberSchema,
      // GitHub's page of the list, from 1. None: the first.
      page: numberSchema.optional(),
      // A changed file, by its name now, whose patch to read a window of.
      path: repositoryPathSchema.optional(),
      from_line: numberSchema.optional(),
    })
    .strict(),
  // A pull request's checks or a commit's, never both.
  read_ci_status: z.union([
    z
      .object({
        repository: repositorySchema,
        pull_request_number: numberSchema,
      })
      .strict(),
    z
      .object({ repository: repositorySchema, commit_sha: commitSchema })
      .strict(),
  ]),
  // Read from the end back: none is the log's end, and each page says the
  // line to ask before next.
  read_ci_log: z
    .object({
      repository: repositorySchema,
      run_id: numberSchema,
      // None: the run's failed job.
      job_id: numberSchema.optional(),
      before_line: numberSchema.optional(),
    })
    .strict(),
} as const satisfies Record<ConversationRepositoryReadTool, z.ZodType>;
export type ConversationRepositoryReadArgs<
  T extends ConversationRepositoryReadTool,
> = z.infer<(typeof conversationRepositoryReadArgsSchemas)[T]>;

const served = <T extends ConversationRepositoryReadTool, A extends z.ZodType>(
  tool: T,
  args: A,
) => z.object({ tool: z.literal(tool), args });
/**
 * A repository read as the control host serves it: one of the tools a turn is
 * given, and its arguments. The runtime's protocol checks the call's other
 * fields; none of them is read here.
 */
export const conversationRepositoryReadSchema = z.discriminatedUnion("tool", [
  served(
    "list_repositories",
    conversationRepositoryReadArgsSchemas.list_repositories,
  ),
  served(
    "read_repository_tree",
    conversationRepositoryReadArgsSchemas.read_repository_tree,
  ),
  served(
    "read_repository_file",
    conversationRepositoryReadArgsSchemas.read_repository_file,
  ),
  served(
    "read_pull_request",
    conversationRepositoryReadArgsSchemas.read_pull_request,
  ),
  served(
    "read_pull_request_files",
    conversationRepositoryReadArgsSchemas.read_pull_request_files,
  ),
  served(
    "read_ci_status",
    conversationRepositoryReadArgsSchemas.read_ci_status,
  ),
  served("read_ci_log", conversationRepositoryReadArgsSchemas.read_ci_log),
]);
export type ConversationRepositoryRead = z.infer<
  typeof conversationRepositoryReadSchema
>;

/**
 * Where a turn read, as the server saw it: no line window and no job, so
 * two windows of one file are one place. Never what was read.
 */
export const repositoryReadLocationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("tree"),
      repository: repositorySchema,
      // "" is the root.
      path: z.union([z.literal(""), repositoryPathSchema]),
      number: z.null(),
      commit: commitSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("file"),
      repository: repositorySchema,
      path: repositoryPathSchema,
      number: z.null(),
      commit: commitSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("pull_request"),
      repository: repositorySchema,
      // The file whose patch was read, if one was.
      path: repositoryPathSchema.nullable(),
      number: numberSchema,
      commit: z.null(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("ci_status"),
      repository: repositorySchema,
      path: z.null(),
      // A pull request's checks, or else a commit's.
      number: numberSchema.nullable(),
      commit: commitSchema.nullable(),
    })
    .strict()
    .refine((place) => (place.number === null) !== (place.commit === null)),
  z
    .object({
      kind: z.literal("ci_log"),
      repository: repositorySchema,
      path: z.null(),
      // The run.
      number: numberSchema,
      commit: z.null(),
    })
    .strict(),
]);
export type RepositoryReadLocation = z.infer<
  typeof repositoryReadLocationSchema
>;
