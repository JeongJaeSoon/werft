import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type AuthorizationResource,
  type Principal,
  scopesForRole,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit";
import {
  type AuthorizationPolicy,
  callerFor,
  createAuthorizationPolicy,
} from "../packages/platform/src/access-control/policy.ts";
import { createPullRequestService } from "../packages/platform/src/action/change-request/pull-request-service.ts";
import { createSessionPushPolicy } from "../packages/platform/src/action/change-request/push-policy.ts";
import { createGitHubWorkService } from "../packages/platform/src/action/github/github-work-service.ts";
import type { GitHubApi } from "../packages/platform/src/action/ports/github-api.ts";
import { createMentionAnswer } from "../packages/platform/src/github/mentions/mention-answer.ts";

// Everything a caller writes to GitHub passes one judgement,
// requireGitHubWrite. A new way to write has to be named here, and is red
// until it asks. It sits here because it walks every product source.

const SESSION = "11111111-1111-4111-8111-111111111111";
const PULL = 7;

/** Thrown by whatever stands past the judgement: a store, the gate, GitHub. */
class Reached extends Error {}
const past = new Proxy(
  {},
  {
    get: () => () => {
      throw new Reached();
    },
  },
) as never;

function services(authorization: AuthorizationPolicy) {
  return {
    pullRequests: createPullRequestService({
      authorization,
      store: past,
      gate: past,
      branches: past,
      catalog: past,
      checkText: past,
      redact: (line: string) => line,
      attribution: past,
      consoleOrigin: "https://console.example.com",
      logger: past,
      work: past,
    }),
    work: createGitHubWorkService({
      authorization,
      store: past,
      gate: past,
      checkText: async () => {
        throw new Reached();
      },
      redact: (line) => line,
      lineOf: past,
    }),
    pushes: {
      judge: createSessionPushPolicy({
        authorization,
        targets: past,
        catalog: past,
      }),
    },
    mentions: createMentionAnswer({
      authorization,
      store: past,
      gate: past,
      receipts: past,
      checkText: past,
      redact: (line) => line,
      lineOf: past,
      opens: past,
    }),
  };
}
type Services = ReturnType<typeof services>;
type Actor = Parameters<Services["work"]["dispatch"]>[0];
type Call = (services: Services, actor: Actor) => Promise<unknown>;
/**
 * `admin` is a workspace owner's act on a session they cannot speak to, so it
 * is judged by its own action and not as a session write.
 */
type Method = { write: Call } | { read: Call } | { admin: Call };

// `asked` says of the server's own turn what it is: no one's call, and judged
// as none.
const METHODS: {
  [S in keyof Services]: Record<Exclude<keyof Services[S], "asked">, Method>;
} = {
  pullRequests: {
    open: {
      write: ({ pullRequests }, actor) =>
        pullRequests.open(actor, SESSION, {
          readBody: async () => ({ head: "agent/ready" }),
        }),
    },
    list: {
      read: ({ pullRequests }, actor) => pullRequests.list(actor, SESSION),
    },
    update: {
      write: ({ pullRequests }, actor) =>
        pullRequests.update(actor, SESSION, PULL, {
          readBody: async () => ({ title: "Ready" }),
        }),
    },
    merge: {
      write: ({ pullRequests }, actor) =>
        pullRequests.merge(actor, SESSION, PULL, {
          readBody: async () => ({
            commit_sha: "a".repeat(40),
            title: "Ready",
            opened_by: "octocat",
          }),
        }),
    },
    comment: {
      write: ({ pullRequests }, actor) =>
        pullRequests.comment(actor, SESSION, PULL, {
          readBody: async () => ({ body: "Ready" }),
        }),
    },
    closeOther: {
      write: ({ pullRequests }, actor) =>
        pullRequests.closeOther(actor, SESSION, {
          number: PULL,
          title: "Ready",
          opened_by: "octocat",
        }),
    },
    closeForAdmin: {
      admin: ({ pullRequests }, actor) =>
        pullRequests.closeForAdmin(actor, SESSION, "Left the workspace"),
    },
  },
  work: {
    dispatch: {
      write: ({ work }, actor) =>
        work.dispatch(actor, SESSION, { workflow: "ci.yml", ref: "main" }),
    },
    getRun: { read: ({ work }, actor) => work.getRun(actor, SESSION, 42) },
    hasBranch: {
      read: ({ work }, actor) => work.hasBranch(actor, SESSION, "app", "main"),
    },
    mergeStatus: {
      read: ({ work }, actor) => work.mergeStatus(actor, SESSION, PULL, "app"),
    },
    readCiLog: {
      read: ({ work }, actor) =>
        work.readCiLog(actor, SESSION, { run_id: 42 }, 1_000),
    },
    rerun: { write: ({ work }, actor) => work.rerun(actor, SESSION, 42, {}) },
    review: {
      write: ({ work }, actor) =>
        work.review(actor, SESSION, PULL, {
          event: "APPROVE",
          commit_id: "a".repeat(40),
        }),
    },
  },
  pushes: {
    judge: {
      write: ({ pushes }, actor) => pushes.judge(actor, SESSION, "app"),
    },
  },
  mentions: {
    answer: {
      write: ({ mentions }, actor) =>
        mentions.answer(
          actor,
          { sessionId: SESSION, attemptId: "attempt-1" },
          "Done",
        ),
    },
  },
};

/** Which of the forge's calls change something there. */
const FORGE: Record<keyof GitHubApi, "read" | "write"> = {
  maxBodyLength: "read",
  getRepository: "read",
  getBranchHead: "read",
  getTagTarget: "read",
  hasBranch: "read",
  hasCommit: "read",
  history: "read",
  readTree: "read",
  readBlob: "read",
  findPullRequestForBranch: "read",
  pullRequestsOpenedFrom: "read",
  isAncestor: "read",
  getPullRequest: "read",
  getMergeConditions: "read",
  listPullRequestReviews: "read",
  reviewHasComments: "read",
  listPullRequestComments: "read",
  unchangedReads: "read",
  getRepositoryPermission: "read",
  itemState: "read",
  lastChangedItem: "read",
  listItemTimeline: "read",
  listItemEdits: "read",
  listWorkflowRuns: "read",
  checkedByActionsAlone: "read",
  listOpenPullRequestHeads: "read",
  listPullRequestFileStatuses: "read",
  listPullRequestFiles: "read",
  getWorkflowRun: "read",
  listWorkflowRunJobs: "read",
  readJobLog: "read",
  getCommitCi: "read",
  getDependabotAlerts: "read",
  hasActiveWorkflow: "read",
  createPullRequest: "write",
  updatePullRequest: "write",
  mergePullRequest: "write",
  upsertComment: "write",
  replyToReviewComment: "write",
  dispatchWorkflow: "write",
  rerunWorkflow: "write",
  submitReview: "write",
};

/** Refuses what is marked as a write, and leaves approving to a member. */
function judge() {
  const asked: Omit<AuthorizationResource, "owner_scope">[] = [];
  const authorization: AuthorizationPolicy = {
    authorize: async ({ action, resource }) => {
      asked.push(resource);
      const reason =
        resource.github_write === true
          ? "member_approval_only"
          : action === "session.approve"
            ? "role"
            : "ok";
      return {
        outcome: reason === "ok" ? "allow" : "deny",
        reason_code: reason,
        effective_scopes: [],
        policy_version: "test",
        decision_id: crypto.randomUUID(),
      };
    },
  };
  return { asked, services: services(authorization) };
}

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const actorWith = (scopes: Principal["scopes"]): Actor => ({
  caller: testCaller(WORKSPACE),
  principal: {
    kind: "api_key",
    id: "key-1",
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes,
  },
  ownerId: WORKSPACE,
});
const ACTORS = [
  actorWith(["sessions:read", "sessions:write"]),
  actorWith(["sessions:read", "sessions:write", "sessions:approve"]),
];

const PERSON = "019a0000-0000-7000-8000-0000000000b1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";

/** The services under the real policy, and someone who asks them. */
function person(
  by: "web" | "key" | "agent key",
  who: { kind: "member" | "guest"; external: boolean; alone: boolean },
  role: "member" | "owner" = "member",
  access: "view" | "continue" = "continue",
) {
  const scopes = [...scopesForRole(role)];
  const principal: Extract<Principal, { kind: "user" | "api_key" }> =
    by === "web"
      ? {
          kind: "user",
          id: PERSON,
          workspace_id: WORKSPACE,
          role,
          scopes,
        }
      : {
          kind: "api_key",
          id: "key-1",
          owner_id: WORKSPACE,
          workspace_id: WORKSPACE,
          scopes,
        };
  const authorization = createAuthorizationPolicy({
    identity: {
      reread: async (subject) => ({
        status: "ok",
        principal: subject.principal,
        ...(by === "key"
          ? { keyCreator: { userId: PERSON, role: "member" as const } }
          : {}),
        ...(by === "agent key" ? { keyAgentId: AGENT } : {}),
      }),
    },
    agents: {
      agentOf: async () => AGENT,
      relationTo: async () => null,
    },
    slackGuests: { enabled: async () => true },
    linkedSlack: { kindOf: async () => who },
    sessions: {
      visibleTo: async () => true,
      originOf: async () => null,
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
      frozen: async () => true,
      guestsAlone: async () => who.alone,
      shareAccess: async () => access,
    },
  });
  const actor: Actor = {
    caller: callerFor(
      principal,
      { kind: by === "web" ? "web" : "api" },
      "request-1",
      by === "web" ? undefined : { creatorId: by === "key" ? PERSON : null },
    ),
    principal,
    ownerId: WORKSPACE,
  };
  return { actor, services: services(authorization) };
}

/** What a call came to: a refusal's reason, or that it went on. */
const outcomeOf = (call: Promise<unknown>) =>
  call.then(
    () => "went on",
    (error: unknown) => {
      if (error instanceof Reached) return "went on";
      const { details } = error as { details?: { reason_code?: string } };
      if (details?.reason_code === undefined) throw error;
      return details.reason_code;
    },
  );

const methods = Object.entries(METHODS).flatMap(([service, table]) =>
  Object.entries(table as Record<string, Method>).map(
    ([name, method]) => [`${service}.${name}`, method] as const,
  ),
);

async function productSources(): Promise<Map<string, string>> {
  const root = join(import.meta.dir, "..");
  const sources = new Map<string, string>();
  const glob = new Bun.Glob("{apps,packages}/*/**/*.{ts,tsx}");
  for await (const path of glob.scan({ cwd: root })) {
    if (/node_modules\/|\/testing\/|\.test\.tsx?$/.test(path)) continue;
    sources.set(path, await Bun.file(join(root, path)).text());
  }
  return sources;
}

describe("what a caller writes to GitHub", () => {
  test("every method of the services that hold a grant is told a read or a write", () => {
    const made = judge().services;
    for (const service of Object.keys(METHODS) as (keyof Services)[]) {
      const unjudged = service === "mentions" ? ["asked"] : [];
      expect(Object.keys(made[service]).sort()).toEqual(
        [...Object.keys(METHODS[service]), ...unjudged].sort(),
      );
    }
  });

  test("a write passes the one judgement before anything else is reached", async () => {
    for (const [name, method] of methods) {
      if (!("write" in method)) continue;
      for (const actor of ACTORS) {
        const { asked, services: made } = judge();
        const outcome = await outcomeOf(method.write(made, actor));
        // A pull request asked for by who may approve names that refusal.
        const reason = asked.length > 1 ? "role" : "member_approval_only";
        expect([name, outcome]).toEqual([name, reason]);
        expect([name, asked.at(-1)?.github_write]).toEqual([name, true]);
      }
    }
  });

  test("someone who only views the session writes nothing, though they may approve its work, and is told of GitHub", async () => {
    const { actor, services: made } = person(
      "web",
      { kind: "member", external: false, alone: false },
      "owner",
      "view",
    );
    const told: string[] = [];
    for (const [name, method] of methods) {
      if (!("write" in method)) continue;
      const refused = await method
        .write(made, actor)
        .catch((error: unknown) => error);
      expect([name, refused]).toMatchObject([
        name,
        { code: "FORBIDDEN", details: { reason_code: "share_view_only" } },
      ]);
      if (/on GitHub itself/.test((refused as Error).message)) told.push(name);
    }
    expect(told).toEqual(
      methods.flatMap(([name, method]) =>
        name.startsWith("pullRequests.") && "write" in method ? [name] : [],
      ),
    );
  });

  test("a read is not judged as a write", async () => {
    for (const [name, method] of methods) {
      if (!("read" in method)) continue;
      for (const actor of ACTORS) {
        const { asked, services: made } = judge();
        expect([name, await outcomeOf(method.read(made, actor))]).toEqual([
          name,
          "went on",
        ]);
        expect(asked.length).toBeGreaterThan(0);
        expect(asked.filter((resource) => resource.github_write)).toEqual([]);
      }
    }
  });

  test("one answer holds for every write, by key and signed in alike, and a read has its own", async () => {
    const outside = { external: false, alone: false };
    for (const by of ["web", "key", "agent key"] as const) {
      for (const [who, write] of [
        [{ ...outside, kind: "guest" }, "member_approval_only"],
        [
          { ...outside, kind: "member", external: true },
          "member_approval_only",
        ],
        [{ ...outside, kind: "guest", alone: true }, "went on"],
        [{ ...outside, kind: "member" }, "went on"],
      ] as const) {
        const { actor, services: made } = person(by, who);
        for (const [name, method] of methods) {
          if ("admin" in method) continue;
          const isWrite = "write" in method;
          const call = isWrite ? method.write : method.read;
          expect([by, name, await outcomeOf(call(made, actor))]).toEqual([
            by,
            name,
            isWrite && by !== "agent key" ? write : "went on",
          ]);
        }
      }
    }
  });

  test("an owner's write is refused to anyone who is not an owner", async () => {
    for (const by of ["web", "key", "agent key"] as const) {
      const { actor, services: made } = person(by, {
        kind: "member",
        external: false,
        alone: false,
      });
      for (const [name, method] of methods) {
        if (!("admin" in method)) continue;
        const outcome = await outcomeOf(method.admin(made, actor));
        expect([by, name, outcome === "went on"]).toEqual([by, name, false]);
      }
    }
  });

  test("an owner's write asks of the owner what any write to GitHub asks", async () => {
    const outside = { external: false, alone: false };
    for (const [who, expected] of [
      [{ ...outside, kind: "member" }, "went on"],
      [{ ...outside, kind: "guest" }, "member_approval_only"],
      [{ ...outside, kind: "member", external: true }, "member_approval_only"],
      [{ ...outside, kind: "guest", alone: true }, "went on"],
    ] as const) {
      const { actor, services: made } = person("web", who, "owner");
      for (const [name, method] of methods) {
        if (!("admin" in method)) continue;
        expect([who, name, await outcomeOf(method.admin(made, actor))]).toEqual(
          [who, name, expected],
        );
      }
    }
  });

  test("only those services write there, and only the listed files hold a grant", async () => {
    const ACTION = "packages/platform/src/action";
    const writes = Object.entries(FORGE)
      .filter(([, kind]) => kind === "write")
      .map(([name]) => name);
    const calls = new RegExp(`\\.(${writes.join("|")})\\(`, "g");
    const writing: Record<string, string[]> = {};
    const granted: string[] = [];
    for (const [path, text] of await productSources()) {
      const found = [...text.matchAll(calls)].map((match) => match[1] ?? "");
      if (found.length > 0) writing[path] = [...new Set(found)].sort();
      if (/\b(gate|github)\.grant\(/.test(text)) granted.push(path);
    }
    expect(writing).toEqual({
      // The one fixed note that fixes of failed checks stopped.
      [`${ACTION}/change-request/ci-stop-notes.ts`]: ["upsertComment"],
      [`${ACTION}/change-request/pull-request-admin-close.ts`]: [
        "updatePullRequest",
      ],
      [`${ACTION}/change-request/pull-request-service.ts`]: [
        "createPullRequest",
        "mergePullRequest",
        "replyToReviewComment",
        "updatePullRequest",
        "upsertComment",
      ],
      [`${ACTION}/github/github-work-service.ts`]: [
        "dispatchWorkflow",
        "rerunWorkflow",
        "submitReview",
      ],
      // The answer to a comment that called an agent, where it was written.
      "packages/platform/src/github/mentions/mention-posts.ts": [
        "replyToReviewComment",
        "upsertComment",
      ],
    });
    expect(granted.sort()).toEqual([
      `${ACTION}/change-request/ci-stop-notes.ts`,
      // Reads the checks a pull request waits for.
      `${ACTION}/change-request/merge-standing.ts`,
      `${ACTION}/change-request/pull-request-service.ts`,
      // Pushes what a session's own git push holds, judged before it is sent.
      `${ACTION}/change-request/push-sender.ts`,
      `${ACTION}/github/github-work-service.ts`,
      // Answers a comment there, as any comment of its session is allowed.
      "packages/platform/src/github/mentions/mention-posts.ts",
      // Reads whether the repositories a session has are private.
      "packages/platform/src/github/service/github-gate.ts",
      // Reads what became of the work a session's end cut, and of the pushes
      // and pull requests whose answer never came.
      "packages/platform/src/sessions/github-asks.ts",
      // Reads what became of a pull request, and clones.
      "packages/platform/src/sessions/outcome-refresher.ts",
      // Reads what a wait on a pull request waits for.
      "packages/platform/src/waits/wait-github-read.ts",
      // Reads how large a session's repository is.
      "packages/platform/src/workers/claim-repositories.ts",
      "packages/platform/src/workers/worker-gateway.ts",
    ]);
  }, 30_000);
});
