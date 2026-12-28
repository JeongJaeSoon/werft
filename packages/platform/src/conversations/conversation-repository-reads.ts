import {
  CONVERSATION_READ_LIST_LIMIT,
  type ConversationTurnRequesterKind,
  GITHUB_CI_RUNS_MAX,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import {
  type ConversationRepositoryRead,
  type ConversationRepositoryReadRefusal,
  type RepositoryReadLocation,
  type RepositoryReadOutcome,
  repositoryReadLocationSchema,
} from "@werft-ai/contracts/repository-reads";
import { OutsideError } from "@werft-ai/runtime-core";
import type { SharedChannelUse } from "../access-control/index.ts";
import { readablePullRequestText } from "../action/index.ts";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubApi,
  type GitHubWorkflowJob,
  type GitTreeEntry,
} from "../action/ports/github-api.ts";
import type { SessionCatalog } from "../catalog/index.ts";
import {
  GitHubCallError,
  type GitHubConversationReadGate,
  type GitHubConversationReadKind,
  GitHubGateError,
  GitHubUnavailableError,
} from "../github/ports/github-gate.ts";
import {
  type ChannelSharingNowDeps,
  channelSharingNow,
} from "../surface/index.ts";
import { maskFileSecrets, maskSecrets } from "../text-checks.ts";
import { truncatePost } from "./context-assembler.ts";
import {
  type ConversationReadToolOutcome,
  fittedReadResult,
  READ_TOOL_DATA_NOTE,
} from "./conversation-read-tools.ts";
import type {
  ChannelReader,
  ConversationReadToolStore,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";
import {
  LogTail,
  linesOf,
  logLines,
  type PrivateRepositoryInChannel,
  repositoryFileIsText,
  repositoryFileReadWhole,
  repositoryLineWindow,
  repositoryPathBlocked,
  repositoryReadAudience,
} from "./repository-read-rules.ts";

/** How long one repository read may take; past it the turn goes on without it. */
export const REPOSITORY_READ_ANSWER_MS = 10_000;
/** The most characters of a pull request's title a read shows. */
const PULL_REQUEST_TITLE_CHARS = 300;

export const REPOSITORY_READ_REFUSED_EVENT =
  "conversation.repository_read.refused";
export const REPOSITORY_READ_EVENT = "conversation.repository_read.read";
export const REPOSITORY_READ_TALLY_FAILED_EVENT =
  "conversation.repository_read.tally_failed";

// The gate's own reason is logged; a turn is told only which door is shut.
const GATE_REFUSALS: Record<string, ConversationRepositoryReadRefusal> = {
  repository_not_allowed: "repository_not_allowed",
  feature_off: "ci_read_disabled",
  over_workspace_ceiling: "ci_read_disabled",
};
const refusalOfGate = (reason: string): ConversationRepositoryReadRefusal =>
  Object.hasOwn(GATE_REFUSALS, reason)
    ? (GATE_REFUSALS[reason] ?? "github_disabled")
    : "github_disabled";

type Refusal = {
  refused: ConversationRepositoryReadRefusal;
  /** For the log alone. */
  gateReason?: string;
  detail?: string;
};
/** What a read answers, and the place it read; null when it read no place. */
type Answer = { text: string; place: RepositoryReadLocation | null } | Refusal;
type Args<T extends ConversationRepositoryRead["tool"]> = Extract<
  ConversationRepositoryRead,
  { tool: T }
>["args"];

const dropLast = <T>(items: T[]) => {
  items.pop();
};

/** A tree entry's kind as a read names it; a link is its own kind. */
const kindOf = (entry: GitTreeEntry) =>
  entry.type === "tree"
    ? "dir"
    : entry.type === "commit"
      ? "submodule"
      : entry.mode === "120000"
        ? "symlink"
        : "file";

/**
 * The entry at `path` under a tree, one level at a time and through folders
 * only: a link on the way is never followed. `cut` when GitHub cut a level's
 * list and the name is not in it, which is not the same as absent.
 */
async function entryAt(
  api: GitHubApi,
  treeSha: string,
  path: string,
): Promise<GitTreeEntry | "missing" | "cut"> {
  let at = treeSha;
  const segments = path.split("/");
  for (const [index, name] of segments.entries()) {
    const level = await api.readTree(at);
    const found = level.entries.find((entry) => entry.name === name);
    if (found === undefined) return level.truncated ? "cut" : "missing";
    if (index === segments.length - 1) return found;
    if (found.type !== "tree") return "missing";
    at = found.sha;
  }
  return "missing";
}

/**
 * `ChannelSharingNow` of a channel turn's channel; `unbound` when the agent is
 * not bound there now.
 */
export type TurnChannelSharingNow = (
  turn: ChannelReader,
  use: SharedChannelUse,
) => Promise<SlackChannelSharing | null | "unbound">;

export function turnChannelSharingNow(
  deps: ChannelSharingNowDeps & {
    store: Pick<ConversationReadToolStore, "channelBinding">;
  },
): TurnChannelSharingNow {
  const sharingNow = channelSharingNow(deps);
  return async (turn, use) => {
    const binding = await deps.store.channelBinding(turn);
    if (binding === null) return "unbound";
    const { workspaceId, agentId } = turn;
    return sharingNow({ ...binding, workspaceId, agentId }, use);
  };
}

/**
 * An agent's own turn reading one of its repositories, as the control host
 * answers it: the turn's place is judged, then the GitHub gate, then GitHub
 * is read with the gate's read-only token, secret shapes are masked, and the
 * place read is kept before the answer is handed on. Only the agent's own
 * turn in a channel it is bound to now, where sharing does not keep it from
 * connected tools, reads at all. A refusal is logged with the turn, agent,
 * tool, repository and reason; a path, or what was read, never is. Each read
 * and refusal is counted by its tool and outcome alone.
 */
export function createConversationRepositoryReads(deps: {
  gate: GitHubConversationReadGate;
  store: Pick<
    ConversationReadToolStore,
    | "channelBinding"
    | "markInternalRead"
    | "recordRepositoryRead"
    | "closeRepositoryReads"
    | "repositoryReadsClosed"
    | "tallyRepositoryRead"
  >;
  /** Asks Slack, and keeps its answer on the channel's binding. */
  sharing: ChannelSharingNowDeps["sharing"];
  switchesOf: ChannelSharingNowDeps["switchesOf"];
  /** The branch each repository is read at. */
  catalog: Pick<SessionCatalog, "repositories">;
  logger?: { info(message: string, fields?: Record<string, unknown>): void };
  /**
   * Whether a private repository is read in a channel of the organization;
   * absent, as the read rules say. For a test of the other cell.
   */
  privateInInternalChannel?: PrivateRepositoryInChannel;
  now?: () => Date;
  answerMs?: number;
}) {
  const now = deps.now ?? (() => new Date());
  const answerMs = deps.answerMs ?? REPOSITORY_READ_ANSWER_MS;

  const verdict = (
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    visibility: "public" | "private",
  ) =>
    repositoryReadAudience({
      // The server's value; one it does not know is not the agent's own.
      requesterKind: turn.requester.kind as ConversationTurnRequesterKind,
      place: turn.place.kind,
      sharing,
      visibility,
      privateInInternalChannel: deps.privateInInternalChannel,
    });

  const sharingNow = turnChannelSharingNow({
    ...deps,
    now: () => now().getTime(),
  });

  // A token for one kind of read. No kind's token is used unless every
  // access it holds is `read`: one granted nothing by name would hold all
  // the App has.
  async function granted(
    turn: ConversationToolTurn,
    repositoryId: string,
    kind: GitHubConversationReadKind,
  ): Promise<{ api: GitHubApi } | Refusal> {
    const grant = await deps.gate.conversationRead({
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      repositoryId,
      kind,
    });
    if (grant === null) return { refused: "github_disabled", detail: "no_app" };
    const access = Object.values(grant.permissions);
    if (access.length === 0 || access.some((held) => held !== "read")) {
      return { refused: "github_disabled", detail: "not_read_only" };
    }
    return { api: grant.api };
  }

  // The first token of a read, and the place judged again with what GitHub
  // says of the repository.
  async function opened(
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    repositoryId: string,
    kind: GitHubConversationReadKind,
  ): Promise<{ api: GitHubApi } | Refusal> {
    const grant = await granted(turn, repositoryId, kind);
    if ("refused" in grant) return grant;
    const repository = await grant.api.getRepository();
    const audience = verdict(
      turn,
      sharing,
      repository.private ? "private" : "public",
    );
    return audience.outcome === "refused"
      ? { refused: audience.reason }
      : grant;
  }

  // A count not written is logged; the read is answered as it came out.
  async function tallied(
    tool: ConversationRepositoryRead["tool"],
    outcome: RepositoryReadOutcome,
  ) {
    try {
      await deps.store.tallyRepositoryRead(tool, outcome);
    } catch (error) {
      deps.logger?.info(REPOSITORY_READ_TALLY_FAILED_EVENT, {
        tool,
        outcome,
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  const branchOf = (repositoryId: string): string | undefined =>
    Object.hasOwn(deps.catalog.repositories, repositoryId)
      ? deps.catalog.repositories[repositoryId]?.branch
      : undefined;

  async function listed(turn: ConversationToolTurn): Promise<Answer> {
    const { repositories } = await deps.gate.conversationRepositories({
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
    });
    return {
      text: fittedReadResult(
        { read: "repositories" },
        "repositories",
        repositories.map(({ id, repo, branch }) => ({
          id,
          name: `${repo.owner}/${repo.name}`,
          branch,
        })),
        dropLast,
      ),
      place: null,
    };
  }

  async function tree(
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    args: Args<"read_repository_tree">,
  ): Promise<Answer> {
    const branch = branchOf(args.repository);
    if (branch === undefined) return { refused: "repository_not_allowed" };
    const open = await opened(turn, sharing, args.repository, "tree");
    if ("refused" in open) return open;
    const head = await open.api.getBranchHead(branch);
    let sha = head.treeSha;
    if (args.path !== undefined) {
      const found = await entryAt(open.api, head.treeSha, args.path);
      if (found === "cut") return { refused: "unavailable", detail: "cut" };
      if (found === "missing" || found.type !== "tree") {
        return { refused: "not_found" };
      }
      sha = found.sha;
    }
    const level = await open.api.readTree(sha);
    const path = args.path ?? "";
    return {
      // A name is listed whatever it is; only a read of its content is judged.
      text: fittedReadResult(
        {
          read: "repository_tree",
          repository: args.repository,
          path,
          commit: head.commitSha,
          ...(level.truncated ? { truncated: true } : {}),
        },
        "entries",
        level.entries.map((entry) => ({
          name: entry.name,
          type: kindOf(entry),
          size: entry.size,
        })),
        dropLast,
      ),
      place: {
        kind: "tree",
        repository: args.repository,
        path,
        number: null,
        commit: head.commitSha,
      },
    };
  }

  async function file(
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    args: Args<"read_repository_file">,
  ): Promise<Answer> {
    // Before a token is asked: the path alone says it is never read.
    if (repositoryPathBlocked(args.path)) return { refused: "blocked_path" };
    const branch = branchOf(args.repository);
    if (branch === undefined) return { refused: "repository_not_allowed" };
    const open = await opened(turn, sharing, args.repository, "file");
    if ("refused" in open) return open;
    const head = await open.api.getBranchHead(branch);
    const found = await entryAt(open.api, head.treeSha, args.path);
    if (found === "cut") return { refused: "unavailable", detail: "cut" };
    if (found === "missing") return { refused: "not_found" };
    const shown = {
      read: "repository_file",
      repository: args.repository,
      path: args.path,
      commit: head.commitSha,
    };
    const place: RepositoryReadLocation = {
      kind: "file",
      repository: args.repository,
      path: args.path,
      number: null,
      commit: head.commitSha,
    };
    const unread = (content: "not_read" | "not_text") => ({
      text: JSON.stringify({
        note: READ_TOOL_DATA_NOTE,
        ...shown,
        type: kindOf(found),
        size: found.size,
        content,
      }),
      place,
    });
    // Only a file's own bytes are read. A link, whose bytes are its target,
    // a folder and a submodule are named and never followed; so is a file
    // too large to take whole, or of a size GitHub did not give.
    if (
      kindOf(found) !== "file" ||
      found.size === null ||
      !repositoryFileReadWhole(found.size)
    ) {
      return unread("not_read");
    }
    const bytes = await open.api.readBlob(found.sha);
    if (!repositoryFileIsText(bytes)) return unread("not_text");
    const [text = ""] = await maskFileSecrets([
      new TextDecoder().decode(bytes),
    ]);
    return {
      text: repositoryLineWindow({
        text,
        ...(args.from_line === undefined ? {} : { fromLine: args.from_line }),
        head: shown,
      }),
      place,
    };
  }

  async function pullRequest(
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    args: Args<"read_pull_request">,
  ): Promise<Answer> {
    const open = await opened(turn, sharing, args.repository, "pull_request");
    if ("refused" in open) return open;
    const { pullRequest: found } = await open.api.getPullRequest(args.number);
    return {
      text: fittedReadResult(
        {
          read: "pull_request",
          repository: args.repository,
          number: args.number,
          url: found.url,
          title: truncatePost(
            readablePullRequestText(found.title),
            PULL_REQUEST_TITLE_CHARS,
          ),
          state: found.mergedAt === null ? found.state : "merged",
          head: found.head,
          head_sha: found.headSha,
          base: found.base,
          changed_files: found.changedFiles,
        },
        "body_lines",
        linesOf(readablePullRequestText(found.body)),
        dropLast,
      ),
      place: {
        kind: "pull_request",
        repository: args.repository,
        path: null,
        number: args.number,
        commit: null,
      },
    };
  }

  async function ciStatus(
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    args: Args<"read_ci_status">,
  ): Promise<Answer> {
    // First, so a CI read that is off asks GitHub nothing.
    const open = await opened(turn, sharing, args.repository, "ci_status");
    if ("refused" in open) return open;
    let commit: string;
    let number: number | null = null;
    if ("pull_request_number" in args) {
      // No kind's token holds two areas' access: the head is read as a pull
      // request is.
      const pull = await granted(turn, args.repository, "pull_request");
      if ("refused" in pull) return pull;
      number = args.pull_request_number;
      commit = (await pull.api.getPullRequest(number)).pullRequest.headSha;
    } else {
      commit = args.commit_sha;
    }
    const ci = await open.api.getCommitCi(commit, GITHUB_CI_RUNS_MAX);
    const run = (
      kind: "check" | "workflow",
      of: (typeof ci.checkRuns)[number],
    ) => ({
      kind,
      name: maskSecrets(of.name),
      status: of.status,
      conclusion: of.conclusion,
      url: of.html_url,
    });
    return {
      text: fittedReadResult(
        {
          read: "ci_status",
          repository: args.repository,
          commit,
          ...(number === null ? {} : { pull_request_number: number }),
          ...(ci.truncated ? { truncated: true } : {}),
        },
        "runs",
        [
          ...ci.checkRuns.map((of) => run("check", of)),
          // The id read_ci_log takes.
          ...ci.workflowRuns.map((of) => ({
            ...run("workflow", of),
            run_id: of.id,
          })),
        ],
        dropLast,
      ),
      place: {
        kind: "ci_status",
        repository: args.repository,
        path: null,
        number,
        commit: number === null ? commit : null,
      },
    };
  }

  async function pullRequestFiles(
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    args: Args<"read_pull_request_files">,
  ): Promise<Answer> {
    const { repository, number, path } = args;
    // Before a token is asked: the path alone says it is never read.
    if (path !== undefined && repositoryPathBlocked(path)) {
      return { refused: "blocked_path" };
    }
    const open = await opened(turn, sharing, repository, "pull_request");
    if ("refused" in open) return open;
    if (path === undefined) {
      const page = args.page ?? 1;
      const { files } = await open.api.listPullRequestFiles(number, page);
      return {
        // A name is listed whatever it is; only a read of its patch is judged.
        text: fittedReadResult(
          {
            read: "pull_request_files",
            repository,
            number,
            page,
            next_page: files.length < GITHUB_PAGE_ITEMS ? null : page + 1,
          },
          "files",
          files.map((changed) => ({
            name: changed.filename,
            ...(changed.previousFilename === null
              ? {}
              : { previous_name: changed.previousFilename }),
            status: changed.status,
            additions: changed.additions,
            deletions: changed.deletions,
          })),
          dropLast,
        ),
        place: {
          kind: "pull_request",
          repository,
          path: null,
          number,
          commit: null,
        },
      };
    }
    // By its name now alone: a file renamed from a path never read is not
    // found by that old name, and one renamed from it is not read at all.
    for (let page = 1; ; page += 1) {
      const { files } = await open.api.listPullRequestFiles(number, page);
      const found = files.find((changed) => changed.filename === path);
      if (found === undefined) {
        if (files.length < GITHUB_PAGE_ITEMS) return { refused: "not_found" };
        continue;
      }
      if (
        found.previousFilename !== null &&
        repositoryPathBlocked(found.previousFilename)
      ) {
        return { refused: "blocked_path" };
      }
      const shown = {
        read: "pull_request_file",
        repository,
        number,
        path,
        status: found.status,
        ...(found.previousFilename === null
          ? {}
          : { previous_name: found.previousFilename }),
      };
      const place: RepositoryReadLocation = {
        kind: "pull_request",
        repository,
        path,
        number,
        commit: null,
      };
      if (found.patch === null) {
        return {
          text: JSON.stringify({
            note: READ_TOOL_DATA_NOTE,
            ...shown,
            content: "not_read",
          }),
          place,
        };
      }
      const [text = ""] = await maskFileSecrets([found.patch]);
      return {
        text: repositoryLineWindow({
          text,
          ...(args.from_line === undefined ? {} : { fromLine: args.from_line }),
          head: shown,
        }),
        place,
      };
    }
  }

  async function ciLog(
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    args: Args<"read_ci_log">,
    signal: AbortSignal,
  ): Promise<Answer> {
    const { repository, run_id: runId } = args;
    // First, so a CI read that is off asks GitHub nothing.
    const open = await opened(turn, sharing, repository, "ci_log");
    if ("refused" in open) return open;
    // The token reads its one repository: another's run is not found there.
    const jobs: GitHubWorkflowJob[] = [];
    for (let page = 1; ; page += 1) {
      const listed = await open.api.listWorkflowRunJobs(runId, page);
      jobs.push(...listed.jobs.filter((job) => job.runId === runId));
      if (
        listed.jobs.length < GITHUB_PAGE_ITEMS ||
        page * GITHUB_PAGE_ITEMS >= listed.total
      ) {
        break;
      }
    }
    const failed = jobs.filter((job) => job.conclusion === "failure");
    const job =
      args.job_id === undefined
        ? failed[0]
        : jobs.find((one) => one.id === args.job_id);
    if (args.job_id !== undefined && job === undefined) {
      return { refused: "not_found" };
    }
    const place: RepositoryReadLocation = {
      kind: "ci_log",
      repository,
      path: null,
      number: runId,
      commit: null,
    };
    const shownJob = (of: GitHubWorkflowJob) => ({
      id: of.id,
      name: truncatePost(maskSecrets(of.name), PULL_REQUEST_TITLE_CHARS),
      status: of.status,
      conclusion: of.conclusion,
    });
    if (job === undefined) {
      return {
        text: fittedReadResult(
          {
            read: "ci_log",
            repository,
            run_id: runId,
            content: "no_failed_job",
          },
          "jobs",
          jobs.slice(0, CONVERSATION_READ_LIST_LIMIT).map(shownJob),
          dropLast,
        ),
        place,
      };
    }
    const tail = new LogTail(args.before_line);
    for await (const line of logLines(
      await open.api.readJobLog(job.id, signal),
    )) {
      tail.push(line);
    }
    return {
      text: tail.page({
        read: "ci_log",
        repository,
        run_id: runId,
        job: shownJob(job),
        failed_job_ids: failed
          .slice(0, CONVERSATION_READ_LIST_LIMIT)
          .map((one) => one.id),
      }),
      place,
    };
  }

  async function answer(
    turn: ConversationToolTurn,
    sharing: SlackChannelSharing | null,
    read: ConversationRepositoryRead,
    signal: AbortSignal,
  ): Promise<Answer> {
    try {
      switch (read.tool) {
        case "list_repositories":
          return await listed(turn);
        case "read_repository_tree":
          return await tree(turn, sharing, read.args);
        case "read_repository_file":
          return await file(turn, sharing, read.args);
        case "read_pull_request":
          return await pullRequest(turn, sharing, read.args);
        case "read_pull_request_files":
          return await pullRequestFiles(turn, sharing, read.args);
        case "read_ci_status":
          return await ciStatus(turn, sharing, read.args);
        case "read_ci_log":
          return await ciLog(turn, sharing, read.args, signal);
      }
    } catch (error) {
      if (error instanceof GitHubGateError) {
        return {
          refused: refusalOfGate(error.reasonCode),
          gateReason: error.reasonCode,
        };
      }
      // GitHub's rate limit: the turn asks GitHub nothing more, and goes on
      // with what else it has.
      if (
        error instanceof GitHubCallError &&
        (error.status === 429 || error.retryAt !== null)
      ) {
        await deps.store.closeRepositoryReads(turn.turnId);
        return { refused: "unavailable", detail: "github_rate_limited" };
      }
      if (error instanceof GitHubCallError && error.status === 404) {
        return { refused: "not_found" };
      }
      // GitHub late, rate limited or failing, or no App that can be used
      // now: the turn goes on with what else it has.
      if (
        error instanceof OutsideError ||
        error instanceof GitHubUnavailableError
      ) {
        return {
          refused: "unavailable",
          detail:
            error instanceof GitHubCallError
              ? `github_${error.status ?? "unreached"}`
              : error.name,
        };
      }
      throw error;
    }
  }

  return {
    async call(
      turn: ConversationToolTurn,
      read: ConversationRepositoryRead,
    ): Promise<ConversationReadToolOutcome> {
      const startedAt = now().getTime();
      const fields = {
        conversation_turn_id: turn.turnId,
        agent_id: turn.agentId,
        tool: read.tool,
        repository_id: "repository" in read.args ? read.args.repository : null,
      };
      const refused = async (
        refusal: Refusal,
      ): Promise<ConversationReadToolOutcome> => {
        deps.logger?.info(REPOSITORY_READ_REFUSED_EVENT, {
          ...fields,
          reason: refusal.refused,
          ...(refusal.gateReason === undefined
            ? {}
            : { gate_reason: refusal.gateReason }),
          ...(refusal.detail === undefined ? {} : { detail: refusal.detail }),
        });
        await tallied(read.tool, refusal.refused);
        return { outcome: "refused", reason: refusal.refused };
      };
      // Whose turn and where, before anything is read of the channel: a
      // person's turn, a routine's or a DM's reads no repository.
      const own = verdict(turn, "internal", "public");
      if (own.outcome === "refused") return refused({ refused: own.reason });
      const sharing = await sharingNow(turn, "tools");
      if (sharing === "unbound") {
        return refused({ refused: "channel_not_bound" });
      }
      const place = verdict(turn, sharing, "public");
      if (place.outcome === "refused") {
        return refused({ refused: place.reason });
      }
      // GitHub refused one of the turn's reads for its rate limit: it is not
      // asked again in this turn. Listing repositories asks GitHub nothing.
      if (
        read.tool !== "list_repositories" &&
        (await deps.store.repositoryReadsClosed(turn.turnId))
      ) {
        return refused({ refused: "unavailable", detail: "closed" });
      }
      const stop = new AbortController();
      const work = answer(turn, sharing, read, stop.signal);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), answerMs);
      });
      let answered: Answer | "late";
      try {
        answered = await Promise.race([work, late]);
      } finally {
        clearTimeout(timer);
      }
      if (answered === "late") {
        // What it reads after this is dropped: nothing is kept or handed on,
        // and a log still arriving is no longer taken.
        work.catch(() => {});
        stop.abort();
        return refused({ refused: "unavailable", detail: "late" });
      }
      if ("refused" in answered) return refused(answered);
      // What it answers goes up only where tools may still be used.
      if (!(await deps.store.markInternalRead(turn.turnId))) {
        return { outcome: "not_holder" };
      }
      if (answered.place !== null) {
        // The place before the answer: a turn that ended meanwhile keeps
        // none, and is handed nothing.
        const recorded = await deps.store.recordRepositoryRead(
          turn.turnId,
          repositoryReadLocationSchema.parse(answered.place),
        );
        if (recorded === "turn_ended") return { outcome: "not_holder" };
      }
      deps.logger?.info(REPOSITORY_READ_EVENT, {
        ...fields,
        bytes: new TextEncoder().encode(answered.text).length,
        ms: now().getTime() - startedAt,
      });
      await tallied(read.tool, "read");
      return { outcome: "read", text: answered.text };
    },

    /**
     * What the agent may read now, as one string: a topic session that read
     * under another is not gone on in.
     */
    async readable(workspaceId: string, agentId: string): Promise<string> {
      try {
        const { repositories, ci } = await deps.gate.conversationRepositories({
          workspaceId,
          agentId,
        });
        return JSON.stringify([repositories.map(({ id }) => id).sort(), ci]);
      } catch (error) {
        if (error instanceof GitHubGateError) {
          return JSON.stringify([error.reasonCode]);
        }
        throw error;
      }
    },
  };
}
export type ConversationRepositoryReads = ReturnType<
  typeof createConversationRepositoryReads
>;
