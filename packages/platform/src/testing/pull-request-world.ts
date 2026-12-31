import {
  type GitHubRefusal,
  type Principal,
  type PullRequest,
  type PullRequestMergeMethod,
  SESSION_SCOPE_VALUES,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import {
  type AuthorizationPolicy,
  createAuthorizationPolicy,
  type SessionAccess,
} from "../access-control/policy.ts";
import { createPullRequestService } from "../action/change-request/pull-request-service.ts";
import type { PushActor } from "../action/change-request/push-decision.ts";
import { createWrittenTextCheck } from "../action/change-request/written-text.ts";
import {
  ForgeCredentialError,
  type ForgePullRequest,
} from "../action/ports/forge.ts";
import type {
  GitHubApi,
  GitHubMergeConditions,
} from "../action/ports/github-api.ts";
import type {
  PullRequestReceipt,
  PullRequestStore,
} from "../action/ports/pull-requests.ts";
import type { PushScanResult } from "../action/ports/push-scan.ts";
import type {
  SessionAttributionRecord,
  TurnRequester,
} from "../action/ports/session-attribution.ts";
import type { SessionCatalog } from "../catalog/catalog.ts";
import type { PushedName } from "../github/ports/agent-pushed-branches.ts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  type GitHubWork,
} from "../github/ports/github-gate.ts";
import type {
  GitHubWorkTakeOver,
  WorkTakenOver,
} from "../github/ports/github-work.ts";
import { inProcessPushScanner } from "./push-scan.ts";
import { fakeRepositoryReads } from "./repository-tree-fake.ts";

export const WORKSPACE = crypto.randomUUID();
export const SESSION = "11111111-1111-4111-8111-111111111111";
export const HEAD = `agent/${SESSION}`;
/** The commit the session pushed to `HEAD`, by the turn 3. */
export const PUSHED = "a".repeat(40);
export const MOVED = "f".repeat(40);

/** No session here was started by the calling key. */
export const UNTRACED_SESSIONS: SessionAccess = {
  visibleTo: async () => true,
  originOf: async () => null,
  cleanedUp: async () => null,
  hiddenByAdmin: async () => false,
};

const CATALOG = {
  connections: {},
  repositories: {
    app: {
      url: "https://github.com/acme/app.git",
      branch: "develop",
      auth: { kind: "github_app", registered: true },
    },
    lib: {
      url: "https://github.com/acme/lib.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
} satisfies SessionCatalog;

export const LINKED: SessionAttributionRecord = {
  ownerId: WORKSPACE,
  trigger: "web",
  agentId: "agent-1",
  agentReleaseId: "release-1",
  agent: null,
  starter: { userId: "user-1", github: { id: "583231", login: "octocat" } },
  authorApp: null,
  authorPinned: false,
};

export const human: Principal = {
  kind: "api_key",
  id: "key-1",
  owner_id: WORKSPACE,
  workspace_id: WORKSPACE,
  scopes: ["sessions:approve"],
};
export const actor: PushActor = {
  caller: {
    ownerId: WORKSPACE,
    subject: {
      principal: { ...human, scopes: [...SESSION_SCOPE_VALUES] },
      surface: { kind: "api" },
    },
    requestId: "request-1",
  },
  principal: human,
  ownerId: WORKSPACE,
};

/** The id of the nth receipt a world wrote. */
export const receiptId = (nth: number) =>
  `00000000-0000-4000-8000-${String(nth).padStart(12, "0")}`;

/** The pull request #7 the session opened from `HEAD`. */
export const RECORDED: PullRequest = {
  session_id: SESSION,
  repository_id: "app",
  number: 7,
  url: "https://github.com/acme/app/pull/7",
  head: HEAD,
  base: "develop",
  created_at: "2026-10-13T00:00:00.000Z",
  receipt_id: receiptId(0),
};

/** What a merge of one the world made says of it. */
export const SHOWN = { title: "t", opened_by: "werft[bot]" };

export type ChangedFile = {
  filename: string;
  previousFilename?: string;
  status?: string;
};

export type PullRequestWorldOptions = {
  authorization?: AuthorizationPolicy;
  /** Stored rows in place of the ones in memory, which then stay empty. */
  store?: PullRequestStore;
  /** The gate in front of GitHub; one that grants every work when absent. */
  gateOf?: (github: GitHubApi, catalog: SessionCatalog) => GitHubGate;
  gateRefusal?: GitHubRefusal;
  offIn?: GitHubGateError["offIn"];
  attribution?: SessionAttributionRecord | null;
  requester?: {
    turn: TurnRequester | null;
    links?: Record<string, { id: string; login: string }>;
  };
  /** The session's own repository; `app` when absent. */
  repositoryId?: string | null;
  /** The repository's default branch, as the tree and blob reads see it. */
  repository?: ReturnType<typeof fakeRepositoryReads>;
  mergeMethods?: readonly PullRequestMergeMethod[];
  maxBodyLength?: number;
  /** The agent of a preview session; not a preview when absent. */
  previewAgent?: string;
  frozen?: boolean | (() => boolean);
  /** What the check of the text takes for a secret, and what it answers. */
  secrets?: string[];
  scanAnswer?: () => PushScanResult;
};

/** A pull request its base branch asks nothing of, but for what is given. */
export const mergeConditions = ({
  required,
  ...has
}: Partial<Omit<GitHubMergeConditions, "required">> & {
  required?: Partial<GitHubMergeConditions["required"]>;
} = {}): GitHubMergeConditions => ({
  reviewDecision: null,
  reviews: { approvals: 0, changesRequestedBy: [] },
  conversations: { unresolved: 0, more: false },
  behindBy: 0,
  ...has,
  required: {
    approvals: 0,
    codeOwner: false,
    conversations: false,
    checks: [],
    upToDate: false,
    others: [],
    ...required,
  },
});

/**
 * The pull request service over a repository in memory: `HEAD` holds the
 * commit the session pushed, and `world` says what GitHub and the store
 * answer, for a test to change.
 */
export function pullRequestWorld(options: PullRequestWorldOptions = {}) {
  const world = {
    /** GitHub's branches, by name. */
    branches: new Map([
      [HEAD, PUSHED],
      ["develop", "d".repeat(40)],
      ["release", "e".repeat(40)],
    ]),
    /** What this session pushed. */
    pushes: [
      { repositoryId: "app", branch: HEAD, commit: PUSHED, turnSequence: 3 },
    ] as Array<{
      repositoryId: string;
      branch: string;
      commit: string;
      turnSequence: number | null;
    }>,
    /** GitHub's pull requests, by number. */
    pulls: new Map<
      number,
      ForgePullRequest & {
        title: string;
        body: string;
        openedBy?: string | null;
      }
    >(),
    /** The store's. */
    saved: [] as PullRequest[],
    /** The branch whose pull request GitHub is noted as asked to open. */
    opening: null as string | null,
    /** Those of them it recorded as found open, by URL. */
    adopted: [] as string[],
    receipts: [] as PullRequestReceipt[],
    /** The pull requests whose outcome was made due for another read. */
    dueAgain: [] as string[],
    /** Every call that reached GitHub, in order. */
    calls: [] as string[],
    comments: [] as Array<{ marker: string | null; body: string }>,
    works: [] as GitHubWork[],
    warnings: [] as string[],
    /** What was recorded of a merge, and when it was sent. */
    merges: [] as string[],
    /** Commits GitHub answers are ancestors of the pushed one. */
    ancestors: new Set<string>(),
    /** Every write and find fails; or the call of this name alone. */
    failing: false as boolean | string,
    /** Whether that failure may pass by itself. */
    mends: true,
    /** Whether what fails may have been done. */
    unanswered: false,
    readStatus: null as number | null,
    /** What reading a pull request throws in place of a status. */
    readError: null as Error | null,
    files: [{ filename: "src/a.ts" }] as ChangedFile[],
    /** How many files GitHub says there are, when not as many as it lists. */
    fileCount: undefined as number | null | undefined,
    /** Changes the pull request while its files are listed. */
    whileListed: null as Partial<ForgePullRequest> | null,
    /** The head of a pull request this call opens. */
    madeHead: null as string | null,
    /** Someone opened #9 between the find and the create. */
    openRace: false,
    mergeableState: "clean" as string | null,
    /** What GitHub says it waits for; "unread" when it does not answer. */
    conditions: mergeConditions() as GitHubMergeConditions | "unread",
    record: "up" as "up" | "down" | "run starting" | "down at the end",
    /** What the merge request does in place of merging. */
    onMerge: null as
      | (() => {
          merged: boolean;
          sha: string | null;
          queued?: true;
          already?: true;
        })
      | null,
    gateRefusal: options.gateRefusal ?? null,
    /** The gate, asked again as a write is to be sent, stops it. */
    stoppedAtSend: false,
    /** What stops the session is an emergency stop. */
    emergencyStopped: false,
    /** What comes of taking over a pull request another session has. */
    takenOver: "unknown" as WorkTakenOver,
    takeOvers: [] as Parameters<GitHubWorkTakeOver["takeOver"]>[0][],
  };
  const fail = (call: string) => {
    if (
      world.stoppedAtSend &&
      ["create", "update", "merge", "comment"].includes(call)
    ) {
      throw new GitHubGateError(
        "session_stopped",
        "gate-receipt",
        undefined,
        world.emergencyStopped,
      );
    }
    if (world.failing === true || world.failing === call) {
      throw new ForgeCredentialError(
        "GitHub call failed (502)",
        null,
        world.mends,
        false,
        world.unanswered,
      );
    }
  };
  const change = (number: number, to: Partial<ForgePullRequest>) => {
    const pull = world.pulls.get(number);
    if (pull === undefined) throw new Error(`no pull request ${number}`);
    world.pulls.set(number, { ...pull, ...to });
  };
  const add = (
    pull: Partial<
      ForgePullRequest & {
        title: string;
        body: string;
        openedBy: string | null;
      }
    > & {
      number: number;
    },
  ) => {
    const made = {
      url: `https://github.com/acme/app/pull/${pull.number}`,
      state: "open" as const,
      head: HEAD,
      headSha: PUSHED,
      base: "develop",
      mergedAt: null,
      closedAt: null,
      title: "t",
      body: "",
      openedBy: "werft[bot]",
      ...pull,
    };
    world.pulls.set(pull.number, made);
    return made;
  };
  const answered = ({
    title: _title,
    body: _body,
    ...pull
  }: ForgePullRequest & { title: string; body: string }) => pull;

  const store: PullRequestStore = options.store ?? {
    previewAgent: async () => options.previewAgent ?? null,
    isFrozenSession: async () =>
      typeof options.frozen === "function"
        ? options.frozen()
        : (options.frozen ?? false),
    repositoryOf: async () =>
      options.repositoryId === undefined ? "app" : options.repositoryId,
    findPush: async (session, repositoryId, branch, commit) => {
      const there = world.pushes.filter(
        (push) =>
          session === SESSION &&
          push.repositoryId === repositoryId &&
          push.branch === branch,
      );
      const push = there.find((one) => one.commit === commit);
      if (push !== undefined) return { turnSequence: push.turnSequence };
      return there.length === 0 ? null : "another";
    },
    listPullRequests: async (_owner, session) =>
      world.saved.filter((one) => one.session_id === session).reverse(),
    findPullRequest: async (_owner, session, repositoryId, number) =>
      world.saved.find(
        (one) =>
          one.session_id === session &&
          one.repository_id === repositoryId &&
          one.number === number,
      ) ?? null,
    recordReceipt: async (input) => {
      world.receipts.push(input);
      return receiptId(world.receipts.length);
    },
    recordStateChange: async ({ url, ...input }) => {
      world.receipts.push(input);
      world.dueAgain.push(url);
      return receiptId(world.receipts.length);
    },
    beginOpening: async ({ head }) => {
      world.opening = head;
    },
    endOpening: async () => {
      world.opening = null;
    },
    savePullRequest: async (input) => {
      world.opening = null;
      world.receipts.push({
        ...input,
        operation: "open_pull_request",
      } as never);
      const pullRequest: PullRequest = {
        session_id: input.sessionId,
        repository_id: input.repositoryId,
        number: input.number,
        url: input.url,
        head: input.head,
        base: input.base,
        created_at: "2026-10-13T00:00:00.000Z",
        receipt_id: receiptId(world.receipts.length),
      };
      // The first record of one stands.
      if (!input.created && !world.saved.some((one) => one.url === input.url)) {
        world.adopted.push(input.url);
      }
      world.saved.push(pullRequest);
      return {
        pullRequest,
        created: input.created,
        receiptId: pullRequest.receipt_id,
      };
    },
  };

  const unused = async (): Promise<never> => {
    throw new Error("not used");
  };
  const repository = options.repository ?? fakeRepositoryReads({});
  const forge: GitHubApi = {
    maxBodyLength: options.maxBodyLength ?? 65_536,
    history: {} as GitHubApi["history"],
    ...repository.reads,
    getRepository: async () => ({
      ...(await repository.reads.getRepository()),
      ...(options.mergeMethods === undefined
        ? {}
        : { mergeMethods: options.mergeMethods }),
    }),
    // The template is read at the default branch's head, which the tree
    // fake knows.
    getBranchHead: async (branch) => {
      if (!world.pushes.some((push) => push.branch === branch)) {
        return await repository.reads.getBranchHead(branch);
      }
      world.calls.push(`branch ${branch}`);
      fail("branch");
      const commitSha = world.branches.get(branch);
      if (commitSha === undefined) {
        throw new GitHubCallError("branch read", 404, null);
      }
      return { commitSha, treeSha: commitSha };
    },
    hasBranch: async (branch) => {
      fail("has branch");
      return world.branches.has(branch);
    },
    isAncestor: async (ancestor) => {
      fail("compare");
      return world.ancestors.has(ancestor);
    },
    findPullRequestForBranch: async (branch) => {
      world.calls.push(`find ${branch}`);
      fail("find");
      const open = [...world.pulls.values()].find(
        (one) => one.head === branch && one.state === "open",
      );
      return open === undefined ? null : answered(open);
    },
    pullRequestsOpenedFrom: async () => {
      throw new Error("not used");
    },
    createPullRequest: async (input) => {
      world.calls.push(`create ${input.head}`);
      fail("create");
      const headSha =
        world.madeHead ?? world.branches.get(input.head) ?? PUSHED;
      if (world.openRace) {
        const pull = add({ number: 9, head: input.head, headSha });
        return { ...answered(pull), created: false };
      }
      return {
        ...answered(add({ number: 7, headSha, ...input })),
        created: true,
      };
    },
    getPullRequest: async (number) => {
      world.calls.push(`read ${number}`);
      if (world.readError !== null) throw world.readError;
      const pull = world.pulls.get(number);
      const status = world.readStatus ?? (pull === undefined ? 404 : null);
      if (status !== null || pull === undefined) {
        throw new GitHubCallError("pull request read", status, null);
      }
      return {
        pullRequest: {
          ...pull,
          mergeCommitSha: pull.mergedAt === null ? null : "c".repeat(40),
          mergeableState: world.mergeableState,
          mergeable: world.mergeableState !== "dirty",
          draft: world.mergeableState === "draft",
          additions: null,
          deletions: null,
          changedFiles:
            world.fileCount === undefined
              ? world.files.length
              : world.fileCount,
          commits: null,
        },
        rateLimit: {
          limit: null,
          remaining: null,
          reset: null,
          retryAfterSeconds: null,
        },
      };
    },
    getMergeConditions: async () => {
      if (world.conditions === "unread") {
        throw new GitHubCallError("merge conditions read", 502, null);
      }
      return world.conditions;
    },
    updatePullRequest: async (number, { title, state }, edit) => {
      world.calls.push(
        ["update", number, ...(state === undefined ? [] : [state])].join(" "),
      );
      fail("update");
      const pull = world.pulls.get(number);
      if (pull === undefined || (pull.mergedAt !== null && state === "open")) {
        throw new ForgeCredentialError("GitHub call failed (422)");
      }
      const next = {
        ...pull,
        ...(edit === undefined ? {} : { body: edit(pull.body) }),
        ...(title === undefined ? {} : { title }),
        ...(state === undefined ? {} : { state }),
      };
      world.pulls.set(number, next);
      return answered(next);
    },
    listPullRequestFiles: async (number, page) => {
      world.calls.push(`files ${number} ${page}`);
      if (world.whileListed !== null) change(number, world.whileListed);
      return {
        files: world.files.slice((page - 1) * 100, page * 100).map((file) => ({
          status: "modified",
          previousFilename: null,
          additions: 1,
          deletions: 0,
          patch: null,
          ...file,
        })),
      };
    },
    mergePullRequest: async ({ number, sha, method }) => {
      world.calls.push(`merge ${number} ${method}`);
      world.merges.push(`sent ${sha.slice(0, 1)}`);
      if (world.stoppedAtSend) fail("merge");
      const done = world.onMerge?.();
      if (done !== undefined) return done;
      change(number, { state: "closed", mergedAt: "2026-11-08T00:00:00Z" });
      return { merged: true, sha: "c".repeat(40) };
    },
    upsertComment: async (number, marker, body) => {
      world.calls.push(`comment ${number}`);
      fail("comment");
      const known =
        marker !== null &&
        world.comments.some((comment) => comment.marker === marker);
      world.comments.push({ marker, body });
      return {
        id: 99,
        url: `https://github.com/acme/app/pull/${number}#issuecomment-99`,
        created: !known,
      };
    },
    replyToReviewComment: async (number, commentId, body) => {
      world.calls.push(`reply ${number} ${commentId}`);
      fail("comment");
      world.comments.push({ marker: null, body });
      return {
        id: 98,
        url: `https://github.com/acme/app/pull/${number}#discussion_r98`,
        created: true,
      };
    },
    dispatchWorkflow: unused,
    itemState: unused,
    lastChangedItem: unused,
    listItemTimeline: unused,
    listItemEdits: unused,
    getWorkflowRun: unused,
    getCommitCi: unused,
    getDependabotAlerts: unused,
    hasActiveWorkflow: unused,
    listWorkflowRuns: unused,
    checkedByActionsAlone: unused,
    listOpenPullRequestHeads: unused,
    rerunWorkflow: unused,
    submitReview: unused,
    listPullRequestFileStatuses: unused,
    listPullRequestReviews: unused,
    listPullRequestComments: unused,
    unchangedReads: () => 0,
    reviewHasComments: unused,
    getRepositoryPermission: unused,
    listWorkflowRunJobs: unused,
    readJobLog: unused,
  };

  const gate: GitHubGate = {
    grant: async (work) => {
      world.works.push(work);
      if (world.gateRefusal !== null) {
        throw new GitHubGateError(
          world.gateRefusal,
          "gate-receipt",
          options.offIn,
          world.emergencyStopped,
        );
      }
      return {
        role: "author",
        repo: { owner: "acme", name: work.repositoryId ?? "app" },
        permissions: { contents: "read", pull_requests: "write" },
        gitCredential: { username: "x-access-token", password: "unused" },
        api: forge,
        unit: async () => "app:test:1",
        allowedBy: null,
        context: {
          ownerId: WORKSPACE,
          sessionId: work.sessionId,
          agentId: null,
          agentReleaseId: null,
          repositoryId: work.repositoryId ?? "app",
          policy: {},
        },
      };
    },
  };

  const recorded = (into: PushedName | string) =>
    typeof into === "string" ? into : `${into.kind} ${into.name}`;
  const service = createPullRequestService({
    authorization:
      options.authorization ??
      createAuthorizationPolicy({ sessions: UNTRACED_SESSIONS }),
    store,
    catalog: CATALOG,
    gate: options.gateOf?.(forge, CATALOG) ?? gate,
    work: {
      takeOver: async (input) => {
        world.takeOvers.push(input);
        return world.takenOver;
      },
    },
    branches: {
      startMerge: async (id, into) => {
        if (world.record === "down") throw new Error("no record");
        world.merges.push(`start ${id} ${recorded(into)}`);
        return world.record !== "run starting";
      },
      endMerge: async (id, branch, merged) => {
        if (world.record === "down at the end") throw new Error("no record");
        world.merges.push(`end ${id} ${branch} ${merged}`);
      },
    },
    checkText: createWrittenTextCheck({
      scanner: inProcessPushScanner({
        secrets: options.secrets ?? [],
        ...(options.scanAnswer === undefined
          ? {}
          : { answer: options.scanAnswer }),
      }),
      logger: { warn: (message) => world.warnings.push(message) },
    }),
    redact: (line) => (line.includes("ghp_") ? "[REDACTED]" : line),
    attribution: {
      attribution: async () =>
        options.attribution === undefined ? LINKED : options.attribution,
      githubLinkOf: async (_sessionId, userId) =>
        options.requester?.links?.[userId] ?? null,
      lastRequesterOf: async () => null,
      requesterOfTurn: async (_sessionId, sequence) =>
        sequence === 3 ? (options.requester?.turn ?? null) : null,
    },
    consoleOrigin: "https://console.example.com",
    logger: { warn: (message) => world.warnings.push(message) },
  });

  return Object.assign(world, {
    service,
    repository,
    /** Puts a pull request on GitHub. */
    add,
    /** Changes one there. */
    change,
    /** Has #7 opened by this session already, on GitHub and on record. */
    opened: (pull: Parameters<typeof change>[1] = {}) => {
      world.saved.push(RECORDED);
      add({ number: 7, ...pull });
    },
  });
}

export type PullRequestWorld = ReturnType<typeof pullRequestWorld>;

/** What a refused call answered. */
export async function refusalOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof SessionServiceError)) {
    throw error ?? new Error("the call was not refused");
  }
  return {
    code: error.code,
    details: (error.details ?? {}) as Record<string, unknown>,
  };
}
