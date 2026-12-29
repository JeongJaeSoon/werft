import { describe, expect, test } from "bun:test";
import {
  type AgentGitHub,
  GITHUB_CEILING_NONE,
  GITHUB_MCP_FIXED_TOOLS,
  GITHUB_MCP_TOOL_CLASSES,
  GITHUB_MCP_TOOL_REFUSALS,
  type GitHubMcpTool,
  type GitHubRefusal,
  LISTED_REPOSITORY_MEANING,
  type PullRequestRefusal,
  type ReceiptActor,
} from "@werft-ai/contracts";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { REPLACEMENT } from "@werft-ai/system";
import { testCaller } from "@werft-ai/testkit";
import { SessionServiceError } from "../../access-control/index.ts";
import {
  type AuthorizationPolicy,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import {
  type SessionTools,
  SHARED_TOOLS_HINTS,
} from "../../access-control/session-tools.ts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  type GitHubWork,
} from "../../github/ports/github-gate.ts";
import type {
  CallApproval,
  GitHubMcpSessionState,
  GitHubMcpStore,
} from "../../github/ports/github-mcp.ts";
import { createRepositoryAttachmentService } from "../../sessions/repository-attachment-service.ts";
import { inProcessPushScanner } from "../../testing/push-scan.ts";
import {
  attachCatalog,
  attachmentContext,
  memoryAttachmentStore,
} from "../../testing/repository-attachment-fakes.ts";
import { openTools } from "../../testing/session-tools.ts";
import type { PushActor } from "../change-request/push-decision.ts";
import { createWrittenTextCheck } from "../change-request/written-text.ts";
import type { GitHubApi } from "../ports/github-api.ts";
import { PULL_REQUEST_REFUSAL_ERRORS } from "../ports/pull-requests.ts";
import { switchOffDetails } from "../tools/dispatch.ts";
import type { GitHubMcpServices } from "../tools/handler.ts";
import { withMergeHint } from "../tools/merge-refusals.ts";
import { sessionBoundAuthorization } from "../tools/session-bound.ts";
import {
  createGitHubMcpServer,
  signBuiltinMcpGrant,
  verifyBuiltinMcpGrant,
} from "./github-mcp-server.ts";
import {
  createGitHubWorkService,
  type GitHubWorkStore,
} from "./github-work-service.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
/** What the check of a text takes for a secret here. */
const SECRET = `leak-${crypto.randomUUID()}`;
const KEY = new Uint8Array(32).fill(7);
const grant = { sessionId: SESSION, attemptId: "att_1" };
const OPEN = { head: "topic", title: "Fix" };
const MERGE = {
  number: 7,
  title: "Fix",
  opened_by: "octocat",
  commit_sha: "a".repeat(40),
};

const creator: ReceiptActor = {
  principal: { kind: "user", id: "33333333-3333-4333-8333-333333333333" },
  actor_user_id: "33333333-3333-4333-8333-333333333333",
  agent_id: "44444444-4444-4444-8444-444444444444",
};

function github(features: Partial<AgentGitHub["features"]> = {}): AgentGitHub {
  return {
    repositories: ["app"],
    features: {
      workflows: false,
      actions: false,
      checks: false,
      issues: false,
      review: false,
      ...features,
    },
    actions_allow: [],
  };
}

function unused(): never {
  throw new Error("not used");
}

function harness(state: Partial<GitHubMcpSessionState> = {}) {
  const works: GitHubWork[] = [];
  const dispatches: Parameters<GitHubWorkStore["recordDispatch"]>[0][] = [];
  /** What reached the pull request service: by whom, and on which one. */
  const asked: Array<{
    tool: string;
    actor: PushActor;
    sessionId: string;
    number?: number;
    body: unknown;
  }> = [];
  const policies: AuthorizationPolicy[] = [];
  const control: {
    /** The pull request service refuses every call with this. */
    pullRequestRefusal: {
      refusal: PullRequestRefusal;
      details?: Record<string, unknown>;
    } | null;
    /** How long reading the session's state takes. */
    stateDelayMs: number;
    /** The gate refuses every grant with this reason. */
    gateRefusal: GitHubRefusal | null;
    /** The merge service refuses with merge_off, off on this side. */
    mergeOffIn: "agent" | "ceiling" | "both" | null;
    /** What the store finds for a call a person must approve. */
    approval: CallApproval;
    /** What it was asked for that. */
    approvalsAsked: Parameters<GitHubMcpStore["spendApproval"]>[0][];
    requesterRefusals: Parameters<
      GitHubMcpStore["recordRequesterRefusal"]
    >[0][];
    recordFails: boolean;
    /** What the session's channels let it use. */
    tools: SessionTools;
    /** Whether the person who kept an allow may still approve. */
    approverMayApprove: boolean;
    /** The authorizer cannot decide. */
    authorizerFails: boolean;
    /** What the authorizer was asked of the person who gave an allow. */
    judged: Parameters<AuthorizationPolicy["authorize"]>[0][];
    /** What was logged of an authorizer that threw. */
    judgeErrors: { message: string; sessionId: string; requestId: string }[];
  } = {
    judgeErrors: [],
    approval: { kind: "not_needed" },
    approvalsAsked: [],
    requesterRefusals: [],
    recordFails: false,
    tools: { refused: null, shared: false },
    approverMayApprove: true,
    authorizerFails: false,
    judged: [],
    gateRefusal: null,
    mergeOffIn: null,
    stateDelayMs: 0,
    pullRequestRefusal: null,
  };
  // What the forge says the head is, and the reviews it was sent.
  const forge = {
    head: "a".repeat(40),
    reviews: [] as Array<{ commitId: string; body: string | undefined }>,
  };
  const api: GitHubApi = {
    history: {} as GitHubApi["history"],
    maxBodyLength: 65_536,
    getRepository: unused,
    itemState: unused,
    lastChangedItem: unused,
    listItemTimeline: unused,
    listItemEdits: unused,
    listWorkflowRuns: unused,
    checkedByActionsAlone: unused,
    listOpenPullRequestHeads: unused,
    getBranchHead: unused,
    getTagTarget: unused,
    hasCommit: unused,
    hasBranch: async (branch) => {
      if (branch === "unreadable") {
        throw new GitHubCallError("branch read", 502, "req-9");
      }
      return branch === "topic";
    },
    readTree: unused,
    readBlob: unused,
    findPullRequestForBranch: unused,
    pullRequestsOpenedFrom: unused,
    hasActiveWorkflow: unused,
    isAncestor: unused,
    createPullRequest: unused,
    listPullRequestFileStatuses: async () => {
      throw new Error("not used");
    },
    listPullRequestFiles: unused,
    getMergeConditions: unused,
    listPullRequestReviews: unused,
    reviewHasComments: unused,
    replyToReviewComment: unused,
    getRepositoryPermission: unused,
    listWorkflowRunJobs: unused,
    readJobLog: unused,
    getPullRequest: async (number) => ({
      pullRequest: {
        number,
        url: `https://github.com/acme/app/pull/${number}`,
        state: "open",
        head: "agent/x",
        headSha: forge.head,
        base: "main",
        mergedAt: null,
        closedAt: null,
        title: "t",
        body: "",
        mergeCommitSha: null,
        additions: null,
        deletions: null,
        changedFiles: null,
        commits: null,
      },
      rateLimit: {} as never,
    }),
    updatePullRequest: unused,
    mergePullRequest: unused,
    upsertComment: unused,
    dispatchWorkflow: async () => ({
      id: 42,
      html_url: "https://github.com/acme/app/actions/runs/42",
    }),
    getWorkflowRun: unused,
    getCommitCi: unused,
    rerunWorkflow: unused,
    submitReview: async (input) => {
      forge.reviews.push({ commitId: input.commitId, body: input.body });
      return { id: 77, html_url: "https://github.com/acme/app/pull/1#r77" };
    },
  };
  const gate: GitHubGate = {
    grant: async (work) => {
      works.push(work);
      if (control.gateRefusal !== null) {
        throw new GitHubGateError(control.gateRefusal, "receipt-gate");
      }
      return {
        role: "author",
        repo: { owner: "acme", name: "app" },
        permissions: { actions: "write" },
        gitCredential: { username: "x", password: "y" },
        api,
        unit: async () => "app:test:1",
        allowedBy: { workflow: "ci.yml" },
        context: {
          ownerId: WORKSPACE,
          sessionId: work.sessionId,
          agentId: creator.agent_id,
          agentReleaseId: "release-1",
          repositoryId: "app",
          policy: {},
        },
      };
    },
  };
  const workStore: GitHubWorkStore = {
    recordReceipt: async () => "receipt-1",
    recordDispatch: async (input) => {
      dispatches.push(input);
      return "receipt-dispatch";
    },
    recordReview: async () => "receipt-review",
    pullRequestOpener: async () => null,
  };
  const attachmentStore = memoryAttachmentStore();
  const configurationReads: string[] = [];
  const attachContext = attachmentContext();
  const answer = (
    tool: string,
    actor: PushActor,
    sessionId: string,
    body: unknown,
    number?: number,
  ) => {
    asked.push({
      tool,
      actor,
      sessionId,
      body,
      ...(number === undefined ? {} : { number }),
    });
    if (control.pullRequestRefusal !== null) {
      const { refusal, details } = control.pullRequestRefusal;
      const { code, message } = PULL_REQUEST_REFUSAL_ERRORS[refusal];
      throw new SessionServiceError(code, message, undefined, {
        refusal,
        receipt_id: "receipt-pr",
        ...details,
      });
    }
    return { answered: tool } as never;
  };
  const checkText = createWrittenTextCheck({
    scanner: inProcessPushScanner({ secrets: [SECRET] }),
    logger: { warn: () => {} },
  });
  const services = (authorization: AuthorizationPolicy): GitHubMcpServices => {
    policies.push(authorization);
    return {
      pullRequests: {
        open: async (actor, sessionId, { readBody }) =>
          answer("open", actor, sessionId, await readBody()),
        update: async (actor, sessionId, number, { readBody }) =>
          answer("update", actor, sessionId, await readBody(), number),
        comment: async (actor, sessionId, number, { readBody }) =>
          answer("comment", actor, sessionId, await readBody(), number),
        closeOther: async (actor, sessionId, body) =>
          answer("closeOther", actor, sessionId, body, body.number),
        merge: async (actor, sessionId, number, { readBody }) => {
          if (control.mergeOffIn !== null) {
            control.pullRequestRefusal = {
              refusal: "github_refused",
              details: { reason_code: "merge_off", off_in: control.mergeOffIn },
            };
          }
          return answer("merge", actor, sessionId, await readBody(), number);
        },
      },
      followReviews: async () => {},
      githubWork: createGitHubWorkService({
        authorization,
        gate,
        store: workStore,
        redact: (line) => (line.includes("ghp_") ? "[REDACTED]" : line),
        checkText,
      }),
      attachments: createRepositoryAttachmentService({
        store: attachmentStore,
        configuration: {
          async read(key) {
            configurationReads.push(key.repositoryId);
            return { outcome: "ok" };
          },
          async deliver({ repositoryId }, refresh) {
            await refresh({
              workspaceId: WORKSPACE,
              repositoryId,
              branch: "trunk",
            });
            return "Prepare docs";
          },
        },
        context: { context: async () => attachContext },
        catalog: attachCatalog,
      }),
    };
  };
  const handle = createGitHubMcpServer({
    store: {
      sessionState: async () => {
        if (control.stateDelayMs > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, control.stateDelayMs),
          );
        }
        return {
          ownerId: WORKSPACE,
          agentId: creator.agent_id ?? "",
          releaseId: "release-1",
          source: "release" as const,
          github: github(),
          enabled: true,
          actor: creator,
          readsOnly: false,
          neverMerges: false,
          requesterRefusal: null,
          turnId: "7",
          ...state,
        };
      },
      recordToolCall: async () => ({
        outcome: "recorded",
        receiptId: "receipt-call",
      }),
      recordRequesterRefusal: async (input) => {
        control.requesterRefusals.push(input);
        if (control.recordFails) throw new Error("storage unavailable");
      },
      spendApproval: async (input) => {
        control.approvalsAsked.push(input);
        return control.approval;
      },
    },
    tools: async () => control.tools,
    services,
    authorization: {
      async authorize(request) {
        control.judged.push(request);
        if (control.authorizerFails) throw new Error("storage unavailable");
        const allowed =
          control.approverMayApprove &&
          request.action === "session.approve" &&
          request.resource.kind === "session" &&
          request.resource.id === SESSION;
        return {
          outcome: allowed ? "allow" : "deny",
          reason_code: allowed ? "ok" : "surface_ceiling",
          effective_scopes: [],
          policy_version: "test",
          decision_id: "decision-1",
        };
      },
    },
    onJudgeError: (error, context) =>
      control.judgeErrors.push({
        message: error instanceof Error ? error.message : "",
        ...context,
      }),
  });
  const call = (name: string, args: unknown) =>
    handle(
      grant,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      },
      "req-1",
    );
  return {
    handle,
    call,
    works,
    dispatches,
    asked,
    policies,
    gate,
    workStore,
    checkText,
    attachmentStore,
    configurationReads,
    control,
    forge,
  };
}

function toolNames(answer: unknown): string[] {
  return (
    answer as { result: { tools: Array<{ name: string }> } }
  ).result.tools.map((tool) => tool.name);
}

/**
 * A tool's answer: its envelope, and `isError` when the call set it. The
 * `text` content must be the same JSON as `structuredContent`, and every
 * refusal must carry exactly code, by, retryable and, optionally, details:
 * never a `message`.
 */
function payload(answer: unknown): {
  isError?: boolean;
  body: { ok: boolean; result?: unknown; refusal?: Record<string, unknown> };
} {
  const result = (
    answer as {
      result: {
        isError?: boolean;
        content: Array<{ text: string }>;
        structuredContent: unknown;
      };
    }
  ).result;
  expect(JSON.parse(result.content[0]?.text ?? "null")).toEqual(
    result.structuredContent as never,
  );
  const body = result.structuredContent as {
    ok: boolean;
    result?: unknown;
    refusal?: Record<string, unknown>;
  };
  expect(Object.keys(body).sort()).toEqual(
    body.ok ? ["ok", "result"] : ["ok", "refusal"],
  );
  if (!body.ok) {
    expect(
      Object.keys(body.refusal ?? {}).every((key) =>
        ["code", "by", "retryable", "details"].includes(key),
      ),
    ).toBe(true);
    expect(typeof body.refusal?.code).toBe("string");
    expect(typeof body.refusal?.by).toBe("string");
    expect(typeof body.refusal?.retryable).toBe("boolean");
  }
  return { ...(result.isError ? { isError: true } : {}), body };
}

describe("the grant", () => {
  test("names the session and attempt it was signed for, until it expires", () => {
    const bearer = signBuiltinMcpGrant(KEY, grant, 1_000);
    expect(verifyBuiltinMcpGrant(KEY, bearer, 1_000)).toEqual(grant);
    expect(verifyBuiltinMcpGrant(KEY, bearer, 61_000)).toBeNull();
    expect(
      verifyBuiltinMcpGrant(new Uint8Array(32).fill(8), bearer, 1_000),
    ).toBeNull();
  });

  test("a payload naming another session does not verify", () => {
    const bearer = signBuiltinMcpGrant(KEY, grant, 1_000);
    const [version, , mac] = bearer.split(".");
    const forged = Buffer.from(
      JSON.stringify({ session_id: OTHER, attempt_id: "att_1", exp: 61_000 }),
    ).toString("base64url");
    expect(
      verifyBuiltinMcpGrant(KEY, `${version}.${forged}.${mac}`, 1_000),
    ).toBeNull();
  });
});

describe("tools/list", () => {
  const list = (features: Partial<AgentGitHub["features"]>) =>
    harness({ github: github(features) }).handle(
      grant,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    );

  test("lists only the default work when no feature is on", async () => {
    expect(toolNames(await list({}))).toEqual([
      "open_pull_request",
      "update_pull_request",
      "comment_pull_request",
      "close_other_pull_request",
      "merge_pull_request",
      "read_merge_status",
      "check_github_switches",
      "list_repositories",
      "attach_repository",
    ]);
  });

  test("a turned-off feature's tools are not listed", async () => {
    expect(toolNames(await list({ actions: true }))).toEqual([
      "open_pull_request",
      "update_pull_request",
      "comment_pull_request",
      "close_other_pull_request",
      "merge_pull_request",
      "read_merge_status",
      "dispatch_workflow",
      "rerun_workflow",
      "check_github_switches",
      "list_repositories",
      "attach_repository",
    ]);
    // Editing workflow files does not run one.
    const edits = toolNames(await list({ workflows: true, checks: true }));
    expect(edits).not.toContain("dispatch_workflow");
    expect(edits).not.toContain("rerun_workflow");
    expect(toolNames(await list({ review: true }))).toContain("submit_review");
    expect(toolNames(await list({ review: true }))).not.toContain(
      "dispatch_workflow",
    );
  });

  test("every listed tool carries its class, on a release session and on an agent session alike", async () => {
    const classes = (answer: unknown) =>
      Object.fromEntries(
        (
          answer as {
            result: {
              tools: Array<{ name: string; _meta: { class: string } }>;
            };
          }
        ).result.tools.map((tool) => [tool.name, tool._meta.class]),
      );
    const onRelease = classes(await list({ actions: true, review: true }));
    const onAgent = classes(
      await harness({
        github: github({}),
        source: "agent",
      }).handle(
        grant,
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        "req-1",
      ),
    );
    for (const listed of [onRelease, onAgent]) {
      expect(Object.keys(listed).length).toBeGreaterThan(0);
      for (const [name, tool] of Object.entries(listed)) {
        expect(tool).toBe(GITHUB_MCP_TOOL_CLASSES[name as GitHubMcpTool]);
      }
    }
    expect(onRelease.open_pull_request).toBe("pull_request.write");
    expect(onRelease.submit_review).toBe("review");
    expect(onRelease.dispatch_workflow).toBe("workflow");
    expect(onRelease.list_repositories).toBe("repository.read");
  });

  test("a name that has no class is neither listed nor callable", async () => {
    const answer = await harness({ github: github({}) }).handle(
      grant,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "constructor", arguments: {} },
      },
      "req-2",
    );
    expect(answer).toMatchObject({ error: { code: -32602 } });
    expect(toolNames(await list({}))).not.toContain("constructor");
  });

  test("no argument schema takes a session id", async () => {
    const answer = (await list({ actions: true, review: true })) as {
      result: { tools: Array<{ inputSchema: { properties?: object } }> };
    };
    for (const tool of answer.result.tools) {
      expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain(
        "session_id",
      );
    }
  });

  test("a switched-off agent or a session without GitHub gets no tools", async () => {
    for (const state of [
      { enabled: false },
      { github: null },
      { actor: null },
    ]) {
      const answer = await harness(state).handle(
        grant,
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        "req-1",
      );
      expect(answer).toMatchObject({ error: { code: -32001 } });
    }
  });
});

describe("a session under the agent's settings", () => {
  const under = (state: Partial<GitHubMcpSessionState> = {}) =>
    harness({ source: "agent", github: github(), ...state });

  test("lists the whole fixed surface, whatever the features say", async () => {
    const answer = await under().handle(
      grant,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    );
    expect(toolNames(answer)).toEqual([...GITHUB_MCP_FIXED_TOOLS]);
  });

  test("the list stays with the agent's switch off; each call is refused", async () => {
    const h = under({ enabled: false });
    const answer = await h.handle(
      grant,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    );
    expect(toolNames(answer)).toEqual([...GITHUB_MCP_FIXED_TOOLS]);
    const refused = payload(await h.call("open_pull_request", OPEN));
    expect(refused).toEqual({
      body: {
        ok: false,
        refusal: { code: "github_disabled", by: "policy", retryable: false },
      },
    });
    expect(h.asked).toEqual([]);
  });

  test("a tool of a feature off is refused in the turn, not hidden", async () => {
    const h = under();
    for (const [tool, args] of [
      ["dispatch_workflow", { workflow: "ci.yml", ref: "main" }],
      ["rerun_workflow", { run_id: 7 }],
    ] as const) {
      expect(payload(await h.call(tool, args))).toEqual({
        body: {
          ok: false,
          refusal: {
            code: "feature_off",
            by: "policy",
            retryable: false,
            details: switchOffDetails("actions", "agent"),
          },
        },
      });
    }
    expect(
      payload(
        await h.call("submit_review", {
          number: 1,
          event: "COMMENT",
          commit_id: "a".repeat(40),
        }),
      ).body.refusal,
    ).toEqual({
      code: "feature_off",
      by: "policy",
      retryable: false,
      details: switchOffDetails("review", "agent"),
    });
    expect(h.works).toEqual([]);
  });

  test("approving a review with its switch off is review_off, naming where it is off; no service is called (94S-2492)", async () => {
    const review = { number: 1, event: "APPROVE", commit_id: "a".repeat(40) };
    const refusalOf = async (h: ReturnType<typeof under>) =>
      payload(await h.call("submit_review", review)).body.refusal as {
        details: Record<string, unknown>;
      };
    const agentOff = under({
      ceiling: { ...GITHUB_CEILING_NONE, review: true },
    });
    expect(await refusalOf(agentOff)).toMatchObject({
      code: "feature_off",
      details: {
        reason_code: "review_off",
        off_in: "agent",
        switch_labels: {
          en: "Approve reviews",
          ko: "리뷰 승인",
          ja: "レビューの承認",
        },
      },
    });
    expect(
      (await refusalOf(under({ ceiling: GITHUB_CEILING_NONE }))).details,
    ).toMatchObject({ reason_code: "review_off", off_in: "both" });
    const ceilingOff = under({
      github: github({ review: true }),
      ceiling: GITHUB_CEILING_NONE,
    });
    expect((await refusalOf(ceilingOff)).details).toMatchObject({
      reason_code: "review_off",
      off_in: "ceiling",
    });
    // A release's pin with review off refuses the same way.
    expect(
      (await refusalOf(harness({ github: github() }))).details,
    ).toMatchObject({ reason_code: "review_off" });
    for (const h of [agentOff, ceilingOff]) expect(h.works).toEqual([]);
  });

  test("a merge refused as merge_off says where merging is off and who turns it on (94S-2492)", async () => {
    for (const offIn of ["agent", "ceiling", "both"] as const) {
      const h = under();
      h.control.mergeOffIn = offIn;
      const answer = await h.call("merge_pull_request", MERGE);
      expect(payload(answer).isError).toBeUndefined();
      expect(payload(answer).body.refusal).toEqual({
        code: "github_refused",
        by: "policy",
        retryable: false,
        details: {
          receipt_id: "receipt-pr",
          ...switchOffDetails("merge", offIn),
        },
      });
    }
    expect(switchOffDetails("merge", "agent")).toMatchObject({
      reason_code: "merge_off",
      off_in: "agent",
      switch_labels: {
        en: "Merge PRs",
        ko: "PR 병합",
        ja: "PR のマージ",
      },
    });
  });

  test("a switch that is off is told as Werft's, with who turns it on, and as working in the same conversation once it is on", () => {
    for (const feature of ["review", "actions", "merge"] as const) {
      const hints = (["agent", "ceiling", "both"] as const).map(
        (offIn) => switchOffDetails(feature, offIn).hint,
      );
      for (const hint of hints) {
        expect(hint).toContain("Werft's settings stop it, not GitHub");
        expect(hint).toContain(
          "in this same conversation from the person's next message",
        );
        expect(hint).not.toMatch(/new session|next session|next turn/);
      }
      expect(hints[0]).toContain("an agent manager or a workspace owner");
      expect(hints[1]).toContain("only a workspace owner");
      expect(hints[2]).toContain("for the workspace first, then");
    }
    // A session on a release's settings never takes the agent's change.
    for (const offIn of ["agent", "both"] as const) {
      const { hint } = switchOffDetails("merge", offIn, "release");
      expect(hint).toContain("only a session started after the change");
      expect(hint).not.toContain("same conversation");
    }
  });

  test("check_github_switches says which of the three are on now, on both sides, and asks no service", async () => {
    const switches = async (h: ReturnType<typeof under>) => {
      const { body } = payload(await h.call("check_github_switches", {}));
      expect(body.ok).toBe(true);
      expect([h.asked, h.works]).toEqual([[], []]);
      return body.result;
    };
    const everyOn = github({ review: true, actions: true });
    const on = { on: true, hint: null };
    expect(
      await switches(
        under({
          github: {
            ...everyOn,
            features: { ...everyOn.features, merge: true },
          },
          ceiling: {
            ...GITHUB_CEILING_NONE,
            review: true,
            actions: true,
            merge: true,
          },
        }),
      ),
    ).toEqual({
      approve_reviews: on,
      run_workflows: on,
      merge_pull_requests: on,
    });
    const off = (
      feature: "review" | "actions" | "merge",
      offIn: "agent" | "ceiling" | "both",
    ) => ({ on: false, hint: switchOffDetails(feature, offIn).hint });
    expect(
      await switches(
        under({
          github: github({ review: true }),
          ceiling: { ...GITHUB_CEILING_NONE, merge: true },
        }),
      ),
    ).toEqual({
      approve_reviews: off("review", "ceiling"),
      run_workflows: off("actions", "both"),
      merge_pull_requests: off("merge", "agent"),
    });
  });

  // Each reason a merge is stopped for, with who stopped it as the agent is
  // told.
  const STOPPED: readonly [
    refusal: PullRequestRefusal,
    details: Record<string, unknown>,
    by: string,
    said: RegExp,
  ][] = [
    ["merge_blocked", { held_by: "github" }, "github", /^GitHub stopped/],
    [
      "merge_blocked",
      { held_by: "werft" },
      "platform",
      /^Werft stopped the merge, not GitHub.*only for a time, call again.*a person can merge it on GitHub/,
    ],
    ["no_pull_request", {}, "platform", /^GitHub shows no.*ask which one/],
    ["pull_request_differs", {}, "platform", /^Nothing was merged.*ask which/],
    ["head_moved", {}, "github", /^Nothing was merged.*another commit/],
    ["pull_request_closed", {}, "platform", /already closed.*opened again/],
    ["forge_failed", {}, "github", /^GitHub did not answer.*try again later/],
    ["missing_scope", {}, "platform", /^Werft stopped.*signed in to Werft/],
    ["unverified_principal", {}, "platform", /^Werft stopped.*signed in/],
    ["not_found", {}, "platform", /^Werft found no.*tell the person/],
    ["no_repository", {}, "policy", /ask the person/],
    [
      "catalog_changed",
      {},
      "platform",
      /no longer registered.*workspace owner/,
    ],
    [
      "no_forge",
      {},
      "platform",
      /^Nothing was merged.*does not say whether no GitHub App is connected for it or GitHub did not answer.*workspace owner/,
    ],
    ["github_settings_unsupported", {}, "platform", /finishing the update/],
    [
      "github_refused",
      { reason_code: "repository_not_allowed" },
      "policy",
      /^Werft stopped.*allows it in the agent's GitHub settings/,
    ],
    [
      "github_refused",
      { reason_code: "session_stopped" },
      "platform",
      /^Werft stopped.*session is stopped.*ask again/,
    ],
    [
      "github_refused",
      { reason_code: "github_disabled" },
      "policy",
      /^GitHub is off for this agent in Werft.*turns it on/,
    ],
    [
      "github_refused",
      { reason_code: "app_permission_missing" },
      "github",
      /^The workspace's GitHub App has no permission.*gives the App/,
    ],
    ...(
      [
        "over_workspace_ceiling",
        "ambiguous_app",
        "pinned_app_removed",
        "app_required",
      ] as const
    ).map(
      (reason_code) =>
        [
          "github_refused",
          { reason_code },
          "policy",
          /^Werft's GitHub settings stopped.*workspace owner/,
        ] as [PullRequestRefusal, Record<string, unknown>, string, RegExp],
    ),
  ];
  test.each(STOPPED)(
    "a merge stopped as %s %j is told with who stopped it, why and what is next",
    async (refusal, details, by, said) => {
      const h = under();
      h.control.pullRequestRefusal = { refusal, details };
      const told = payload(await h.call("merge_pull_request", MERGE)).body
        .refusal as { by: string; details: { hint: string } };
      expect(told.by).toBe(by);
      expect(told.details.hint).toMatch(said);
      // No code, field of an id or receipt is in what is to be passed on.
      expect(told.details.hint).not.toMatch(/receipt|_refused|_off\b/);
      expect(told.details.hint).not.toContain(refusal);
    },
  );

  test.each([
    ["github_refused", {}],
    ["github_refused", { reason_code: "a_later_reason" }],
    ["github_refused", { reason_code: "workflow_not_allowed" }],
    ["a_later_code", {}],
  ])(
    "a merge refused as %s %j is told as one whose reason is not known",
    (code, details) => {
      const { hint } = withMergeHint({
        code,
        by: "github",
        retryable: false,
        details,
      }).details as { hint: string };
      expect(hint).toMatch(
        /does not give a reason you can use.*the reason is not known/,
      );
      expect(hint).not.toMatch(/settings|stopped|failed/);
    },
  );

  test("a merge Werft's own storage did not answer for is told as Werft's, and as not merged", async () => {
    const { hint } = withMergeHint({
      code: "backend_unavailable",
      by: "platform",
      retryable: true,
    }).details as { hint: string };
    expect(hint).toMatch(
      /^Nothing was merged: Werft could not check.*GitHub was not asked to merge it.*Werft is not answering/,
    );
  });

  test("every code a merge can be refused with is told, but a wrong call and the switches, which say it themselves", () => {
    const untold = GITHUB_MCP_TOOL_REFUSALS.merge_pull_request.filter(
      (code) =>
        withMergeHint({ code, by: "platform", retryable: false }).details
          ?.hint === undefined,
    );
    expect(untold.sort()).toEqual([
      "feature_off",
      "merge_off",
      "validation_error",
    ]);
  });

  test("a run the App cannot be given a token for is refused with its reason code, not as a fault", async () => {
    const h = under({ github: github({ actions: true }) });
    h.control.gateRefusal = "app_permission_missing";
    for (const [tool, args] of [
      ["dispatch_workflow", { workflow: "ci.yml", ref: "main" }],
      ["rerun_workflow", { run_id: 7 }],
    ] as const) {
      const answer = await h.call(tool, args);
      expect(payload(answer).isError).toBeUndefined();
      expect(payload(answer).body).toEqual({
        ok: false,
        refusal: {
          code: "github_refused",
          by: "github",
          retryable: false,
          details: {
            reason_code: "app_permission_missing",
            receipt_id: "receipt-gate",
          },
        },
      });
    }
  });

  test("a switch refusal says where it is off and who turns it on: the agent's settings, the workspace ceiling, or both with the ceiling first (94S-2453)", async () => {
    const ceilingOn = {
      ...GITHUB_CEILING_NONE,
      workflows: true,
      actions: true,
    };
    const refusalOf = async (h: ReturnType<typeof harness>) =>
      payload(
        await h.call("dispatch_workflow", { workflow: "ci.yml", ref: "main" }),
      ).body.refusal as Record<string, unknown> & {
        details: Record<string, unknown>;
      };

    const agentOff = under({ ceiling: ceilingOn });
    expect(await refusalOf(agentOff)).toMatchObject({
      code: "feature_off",
      by: "policy",
      retryable: false,
      details: {
        reason_code: "actions_off",
        off_in: "agent",
        hint: 'This agent cannot run workflows: "Run workflows" ("workflow 실행" in Korean, "ワークフローの実行" in Japanese) is off for it. Tell the person that this agent cannot do it, and where it is turned on. Do not start the workflow another way, and do not push a commit only to make it run. Pushes the work itself needs are fine. Werft\'s settings stop it, not GitHub: it is off in this agent\'s GitHub settings, where an agent manager or a workspace owner turns it on. Once it is on, it works in this same conversation from the person\'s next message: tell them to ask again here.',
      },
    });
    // Reading CI is a `gh api` call, whose refusal is told the same way.
    expect(switchOffDetails("workflows", "agent")).toMatchObject({
      reason_code: "workflows_off",
      off_in: "agent",
      switch_labels: {
        en: "Edit workflow files and read CI results",
        ko: "workflow 파일 고치고 CI 결과 보기",
        ja: "ワークフローファイルの編集と CI 結果の確認",
      },
    });

    const bothOff = under({ ceiling: GITHUB_CEILING_NONE });
    expect((await refusalOf(bothOff)).details).toMatchObject({
      reason_code: "actions_off",
      off_in: "both",
      hint: switchOffDetails("actions", "both").hint,
    });

    // On for the agent, off in the ceiling: the same code, not the gate's
    // over_workspace_ceiling, and no service is called.
    const ceilingOff = under({
      github: github({ workflows: true, actions: true }),
      ceiling: GITHUB_CEILING_NONE,
    });
    expect((await refusalOf(ceilingOff)).details).toMatchObject({
      reason_code: "actions_off",
      off_in: "ceiling",
      hint: switchOffDetails("actions", "ceiling").hint,
    });
    expect(ceilingOff.works).toEqual([]);
  });

  test("a feature on reaches the gate, unlike the release's tool off", async () => {
    const on = under({ github: github({ actions: true }) });
    await on.call("dispatch_workflow", { workflow: "ci.yml", ref: "main" });
    expect(on.works).toHaveLength(1);
    const release = harness({ github: github() });
    expect(
      payload(
        await release.call("dispatch_workflow", {
          workflow: "ci.yml",
          ref: "main",
        }),
      ),
    ).toEqual({
      body: {
        ok: false,
        refusal: {
          code: "feature_off",
          by: "policy",
          retryable: false,
          details: switchOffDetails("actions", "agent", "release"),
        },
      },
    });
  });

  test("a workflow refused for its branch tells the agent why and who can start it", async () => {
    const h = under({ github: github({ actions: true }) });
    h.control.gateRefusal = "pushed_ref_refused";
    for (const [tool, args] of [
      ["dispatch_workflow", { workflow: "ci.yml", ref: "release/1" }],
      ["rerun_workflow", { run_id: 7 }],
    ] as const) {
      expect(payload(await h.call(tool, args)).body.refusal).toMatchObject({
        details: {
          reason_code: "pushed_ref_refused",
          hint: expect.stringMatching(
            /^An agent has pushed a branch or a tag of this name.*ask a person to start it on GitHub$/,
          ),
        },
      });
    }
  });

  test("submit_review cleans the body, and a moved head is a stale_commit refusal with no review sent", async () => {
    const h = under({ github: github({ review: true }) });
    const ok = payload(
      await h.call("submit_review", {
        number: 1,
        event: "COMMENT",
        commit_id: "a".repeat(40),
        body: "cc @octocat\nghp_leak",
      }),
    );
    expect(ok.body.ok).toBe(true);
    expect(h.forge.reviews).toEqual([
      { commitId: "a".repeat(40), body: "cc @​octocat\n[REDACTED]" },
    ]);

    h.forge.head = "b".repeat(40);
    const stale = payload(
      await h.call("submit_review", {
        number: 1,
        event: "APPROVE",
        commit_id: "a".repeat(40),
      }),
    );
    expect(stale.body).toMatchObject({
      ok: false,
      refusal: {
        code: "stale_commit",
        by: "github",
        retryable: false,
        details: { head_sha: "b".repeat(40) },
      },
    });
    expect(h.forge.reviews).toHaveLength(1);
  });

  test("a row that cannot be read gets no tools", async () => {
    const answer = await under({ github: null }).handle(
      grant,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    );
    expect(answer).toMatchObject({ error: { code: -32001 } });
  });
});

describe("tools/call", () => {
  test("a session id among the arguments is refused, not followed", async () => {
    const h = harness({ github: github({ actions: true }) });
    const answer = payload(
      await h.call("dispatch_workflow", {
        workflow: "ci.yml",
        ref: "main",
        session_id: OTHER,
      }),
    );
    expect(answer).toMatchObject({
      isError: true,
      body: {
        ok: false,
        refusal: {
          code: "validation_error",
          by: "platform",
          retryable: false,
          details: { issues: [{ path: "" }] },
        },
      },
    });
    expect(h.works).toEqual([]);
  });

  test("every call acts on the grant's session", async () => {
    const h = harness({ github: github({ actions: true }) });
    const calls = [
      ["open_pull_request", OPEN, { tool: "open", body: OPEN }],
      [
        "update_pull_request",
        { number: 7, repository_id: "app", state: "closed" },
        {
          tool: "update",
          number: 7,
          body: { repository_id: "app", state: "closed" },
        },
      ],
      [
        "comment_pull_request",
        { number: 7, body: "Done" },
        { tool: "comment", number: 7, body: { body: "Done" } },
      ],
      [
        "merge_pull_request",
        { ...MERGE, method: "rebase" },
        {
          tool: "merge",
          number: 7,
          body: {
            title: MERGE.title,
            opened_by: MERGE.opened_by,
            commit_sha: MERGE.commit_sha,
            method: "rebase",
          },
        },
      ],
    ] as const;
    for (const [tool, args] of calls) {
      expect(payload(await h.call(tool, args)).body.ok).toBe(true);
    }
    await h.call("dispatch_workflow", { workflow: "ci.yml", ref: "main" });
    expect(h.asked.map(({ actor: _actor, ...rest }) => rest)).toEqual(
      calls.map(([, , reached]) => ({ sessionId: SESSION, ...reached })),
    );
    expect(h.works.map((work) => work.sessionId)).toEqual([SESSION]);
  });

  test("a pull request is named by its branch or its number, and nothing else reaches the service", async () => {
    const h = harness();
    for (const [tool, args] of [
      ["open_pull_request", { title: "Fix" }],
      ["open_pull_request", { push_request_id: OTHER, title: "Fix" }],
      ["update_pull_request", { number: 7 }],
      ["update_pull_request", { title: "Fix" }],
      ["comment_pull_request", { number: 0, body: "Done" }],
      // Which commit is merged, and of which pull request, is the caller's to say.
      ["merge_pull_request", { number: 7 }],
      ["merge_pull_request", { ...MERGE, commit_sha: undefined }],
      ["merge_pull_request", { ...MERGE, title: undefined }],
      ["merge_pull_request", { ...MERGE, opened_by: undefined }],
    ] as const) {
      expect(payload(await h.call(tool, args))).toMatchObject({
        isError: true,
        body: { refusal: { code: "validation_error" } },
      });
    }
    expect(h.asked).toEqual([]);
  });

  test("a tool a session of an earlier version still knows is told what does its work now", async () => {
    const h = harness();
    for (const tool of ["request_push", "get_ci_status"]) {
      expect(JSON.stringify(await h.call(tool, {}))).toContain(
        tool === "request_push" ? "git push" : "gh api",
      );
    }
    expect(h.asked).toEqual([]);
  });

  test("a turned-off feature's tool is refused before any service", async () => {
    const h = harness();
    const answer = payload(
      await h.call("dispatch_workflow", { workflow: "ci.yml", ref: "main" }),
    );
    expect(answer).toEqual({
      body: {
        ok: false,
        refusal: {
          code: "feature_off",
          by: "policy",
          retryable: false,
          details: switchOffDetails("actions", "agent", "release"),
        },
      },
    });
    expect(h.works).toEqual([]);
    expect(h.policies).toEqual([]);
  });

  test("acts as the session's creator and agent, holding no scope", async () => {
    const h = harness();
    await h.call("open_pull_request", OPEN);
    const [open] = h.asked;
    expect(open?.actor.principal.scopes).toEqual([]);
    expect(open?.actor.caller.actor).toMatchObject({
      principal: creator.principal,
      userId: creator.actor_user_id,
      agentId: creator.agent_id,
    });
  });

  test("writes the receipt the session API writes", async () => {
    const h = harness({ github: github({ actions: true }) });
    await h.call("dispatch_workflow", {
      workflow: "ci.yml",
      ref: "main",
      inputs: { target: "x" },
    });
    const viaApi = createGitHubWorkService({
      authorization: createAuthorizationPolicy(),
      gate: h.gate,
      store: h.workStore,
      redact: (line) => line,
      checkText: h.checkText,
    });
    await viaApi.dispatch(
      {
        caller: testCaller(WORKSPACE),
        principal: testCaller(WORKSPACE).subject.principal as never,
        ownerId: WORKSPACE,
      },
      SESSION,
      { workflow: "ci.yml", ref: "main", inputs: { target: "x" } },
    );
    const [mcp, api] = h.dispatches;
    expect(mcp?.result).toEqual(api?.result);
    expect(mcp?.run).toEqual(api?.run);
    expect(mcp?.actor).toEqual(creator);
    expect(h.works[0]?.actor).toEqual(creator);
  });

  test("a service refusal is a normal result with its code, by, retryable and details", async () => {
    const h = harness({ github: github({ actions: true }) });
    h.gate.grant = async () => {
      throw new GitHubGateError("workflow_not_allowed", "receipt-9");
    };
    const answer = payload(
      await h.call("dispatch_workflow", { workflow: "x.yml", ref: "main" }),
    );
    expect(answer).toEqual({
      body: {
        ok: false,
        refusal: {
          code: "github_refused",
          by: "policy",
          retryable: false,
          details: {
            reason_code: "workflow_not_allowed",
            receipt_id: "receipt-9",
          },
        },
      },
    });
  });

  test("an exception inside a tool is internal_error with isError, logged, and never shown", async () => {
    const logged: unknown[] = [];
    const handle = createGitHubMcpServer({
      store: {
        sessionState: async () => ({
          ownerId: WORKSPACE,
          agentId: creator.agent_id ?? "",
          releaseId: "release-1",
          source: "release",
          github: github(),
          enabled: true,
          actor: creator,
          readsOnly: false,
          neverMerges: false,
          requesterRefusal: null,
          turnId: "7",
        }),
        recordToolCall: async () => ({
          outcome: "recorded",
          receiptId: "receipt-call",
        }),
        recordRequesterRefusal: async () => {},
        spendApproval: async () => ({ kind: "not_needed" }),
      },
      tools: openTools,
      authorization: sessionBoundAuthorization(SESSION),
      services: () => ({
        ...({} as GitHubMcpServices),
        attachments: {
          list: async () => {
            throw new Error("database unavailable: secret detail");
          },
          attach: async () => {
            throw new Error("unused");
          },
        },
      }),
      onInternalError: (error, context) => logged.push({ error, context }),
    });
    const answer = payload(
      await handle(
        grant,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_repositories", arguments: {} },
        },
        "req-1",
      ),
    );
    expect(answer).toEqual({
      isError: true,
      body: {
        ok: false,
        refusal: { code: "internal_error", by: "platform", retryable: false },
      },
    });
    // The composition logs only the error's name, from this context.
    expect(logged).toEqual([
      {
        error: new Error("database unavailable: secret detail"),
        context: {
          tool: "list_repositories",
          sessionId: SESSION,
          requestId: "req-1",
        },
      },
    ]);
    expect(JSON.stringify(answer)).not.toContain("secret detail");
  });

  test("the session state is read for the grant's attempt, so who a call acts as is the running turn's", async () => {
    const read: unknown[] = [];
    const handle = createGitHubMcpServer({
      store: {
        sessionState: async (sessionId, attemptId) => {
          read.push([sessionId, attemptId]);
          return null;
        },
        recordToolCall: async () => ({
          outcome: "recorded",
          receiptId: "receipt-call",
        }),
        recordRequesterRefusal: async () => {},
        spendApproval: async () => ({ kind: "not_needed" }),
      },
      tools: openTools,
      authorization: sessionBoundAuthorization(SESSION),
      services: () => ({}) as GitHubMcpServices,
    });
    await handle(
      grant,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    );
    expect(read).toEqual([[SESSION, "att_1"]]);
  });

  test("a fault in the logger is still an internal_error answer", async () => {
    const handle = createGitHubMcpServer({
      store: {
        sessionState: async () => ({
          ownerId: WORKSPACE,
          agentId: creator.agent_id ?? "",
          releaseId: "release-1",
          source: "release",
          github: github(),
          enabled: true,
          actor: creator,
          readsOnly: false,
          neverMerges: false,
          requesterRefusal: null,
          turnId: "7",
        }),
        recordToolCall: async () => ({
          outcome: "recorded",
          receiptId: "receipt-call",
        }),
        recordRequesterRefusal: async () => {},
        spendApproval: async () => ({ kind: "not_needed" }),
      },
      tools: openTools,
      authorization: sessionBoundAuthorization(SESSION),
      services: () => ({
        ...({} as GitHubMcpServices),
        attachments: {
          list: async () => {
            throw new Error("database unavailable");
          },
          attach: unused,
        },
      }),
      onInternalError: () => {
        throw new Error("logger failed");
      },
    });
    const answer = payload(
      await handle(
        grant,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_repositories", arguments: {} },
        },
        "req-1",
      ),
    );
    expect(answer.isError).toBe(true);
    expect(answer.body.refusal).toMatchObject({ code: "internal_error" });
  });

  test("a session state that cannot be read is internal_error for a call, a thrown fault for the rest", async () => {
    const handle = createGitHubMcpServer({
      store: {
        sessionState: async () => {
          throw new Error("database unavailable");
        },
        recordToolCall: async () => ({
          outcome: "recorded",
          receiptId: "receipt-call",
        }),
        recordRequesterRefusal: async () => {},
        spendApproval: async () => ({ kind: "not_needed" }),
      },
      tools: openTools,
      authorization: sessionBoundAuthorization(SESSION),
      services: () => ({}) as GitHubMcpServices,
    });
    const rpc = (method: string, params: unknown) =>
      handle(grant, { jsonrpc: "2.0", id: 1, method, params }, "req-1");
    expect(
      payload(await rpc("tools/call", { name: "list_repositories" })),
    ).toMatchObject({
      isError: true,
      body: { refusal: { code: "internal_error" } },
    });
    await expect(rpc("tools/list", {})).rejects.toThrow("database unavailable");
  });

  test("a call GitHub did not take is github and retryable", async () => {
    const h = harness({ github: github({ actions: true }) });
    h.gate.grant = async () => {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        "GitHub did not take the call",
      );
    };
    const answer = payload(
      await h.call("dispatch_workflow", { workflow: "x.yml", ref: "main" }),
    );
    expect(answer.body).toEqual({
      ok: false,
      refusal: { code: "backend_unavailable", by: "github", retryable: true },
    });
  });

  test("a pull request's refusal names its code, who refused and what to mend", async () => {
    const h = harness();
    for (const [refusal, details, by, retryable] of [
      ["no_repository", {}, "policy", false],
      ["not_pushed", { head: "topic" }, "platform", true],
      ["secret_found", { places: ["title line 1 (key)"] }, "platform", false],
      ["secret_check_unfinished", {}, "platform", true],
    ] as const) {
      h.control.pullRequestRefusal = { refusal, details };
      expect(payload(await h.call("open_pull_request", OPEN)).body).toEqual({
        ok: false,
        refusal: {
          code: refusal,
          by,
          retryable,
          details: { receipt_id: "receipt-pr", ...details },
        },
      });
    }
  });

  test("a review that holds a secret is refused with its place, and neither the answer nor GitHub has the value", async () => {
    const h = harness({ github: github({ review: true }) });
    const answer = await h.call("submit_review", {
      number: 1,
      event: "COMMENT",
      commit_id: "a".repeat(40),
      body: `Looks good\n${SECRET}`,
    });
    expect(payload(answer).body.refusal).toMatchObject({
      code: "secret_found",
      by: "platform",
      details: { places: [expect.stringContaining("line 2")] },
    });
    expect(JSON.stringify(answer)).not.toContain(SECRET);
    expect(h.forge.reviews).toEqual([]);
  });

  test("a workflow input that holds a secret is refused by its name, and neither the answer nor a record has the value", async () => {
    const h = harness({ github: github({ actions: true }) });
    const receipts: unknown[] = [];
    h.workStore.recordReceipt = async (receipt) => {
      receipts.push(receipt);
      return "receipt-1";
    };
    const answer = await h.call("dispatch_workflow", {
      workflow: "ci.yml",
      ref: "main",
      inputs: { env: "staging", token: SECRET },
    });
    expect(payload(answer).body.refusal).toMatchObject({
      code: "secret_found",
      by: "platform",
      details: { places: ["inputs.token line 1 (test-secret)"] },
    });
    expect([h.works, h.dispatches]).toEqual([[], []]);
    expect(receipts).toHaveLength(1);
    expect(JSON.stringify([answer, receipts])).not.toContain(SECRET);
  });

  test("a service code no table names is the platform's and final", async () => {
    const h = harness({ github: github({ actions: true }) });
    h.gate.grant = async () => {
      throw new SessionServiceError("SESSION_STOPPED", "stopped");
    };
    const answer = payload(
      await h.call("dispatch_workflow", { workflow: "x.yml", ref: "main" }),
    );
    expect(answer.body).toEqual({
      ok: false,
      refusal: { code: "session_stopped", by: "platform", retryable: false },
    });
  });
});

describe("attach_repository", () => {
  test("a repository off the release's list is refused with repository_not_allowed and a receipt", async () => {
    const h = harness();
    const answer = payload(
      await h.call("attach_repository", { repository_id: "secret" }),
    );
    expect(answer).toEqual({
      body: {
        ok: false,
        refusal: {
          code: "repository_not_allowed",
          by: "policy",
          retryable: false,
          details: {
            reason_code: "repository_not_allowed",
            receipt_id: "receipt-1",
            hint: expect.any(String),
          },
        },
      },
    });
    expect(h.attachmentStore.receipts).toEqual([
      {
        id: "receipt-1",
        status: "failed",
        result: {
          session_id: SESSION,
          attempt_id: "att_1",
          agent_id: "agent-1",
          agent_release_id: "release-1",
          policy_source: "release",
          agent_settings_revision: null,
          workspace_ceiling_revision: 0,
          repository_id: "secret",
          branch: null,
          commit: null,
          failure: null,
          reason_code: "repository_not_allowed",
        },
        error: {
          code: "GITHUB_REFUSED",
          message: "GitHub work refused: repository_not_allowed",
        },
      },
    ]);
    expect(h.attachmentStore.rows.size).toBe(0);
    // The tool call's request id, which no decision row shares.
    expect(h.attachmentStore.requests).toEqual(["req-1"]);
  });

  test("one on the list is recorded for the grant's attempt as its creator", async () => {
    const h = harness();
    const answer = payload(
      await h.call("attach_repository", { repository_id: "docs" }),
    );
    expect(answer).toEqual({
      body: {
        ok: true,
        result: {
          repository_id: "docs",
          status: "pending",
          branch: "trunk",
          commit: null,
          failure: null,
          already_attached: false,
          receipt_id: "receipt-1",
          final: false,
        },
      },
    });
    expect(h.attachmentStore.rows.get("docs")?.attemptId).toBe("att_1");
    expect(h.attachmentStore.requests).toEqual(["req-1"]);
  });

  test("the branch the person named is said to be there, not there or not read, and nothing is said of it before the repository is attached", async () => {
    const h = harness();
    const said = async (repository: string, branch: string) =>
      payload(
        await h.call("attach_repository", {
          repository_id: repository,
          requested_branch: branch,
        }),
      ).body.result as Record<string, unknown>;
    for (const [name, exists] of [
      ["topic", true],
      ["gone", false],
      ["unreadable", null],
    ] as const) {
      expect((await said("app", name)).requested_branch).toEqual({
        name,
        exists,
      });
    }
    // Read with the token a fetch gets, for that repository alone.
    expect(h.works).toMatchObject(
      Array.from({ length: 3 }, () => ({
        purpose: "clone",
        repositoryId: "app",
      })),
    );
    const pending = await said("docs", "topic");
    expect(pending.status).toBe("pending");
    expect(pending).not.toHaveProperty("requested_branch");
    expect(h.works).toHaveLength(3);
  });

  test("another repository than the one the person named is refused by the platform", async () => {
    const h = harness();
    const answer = payload(
      await h.call("attach_repository", {
        repository_id: "docs",
        requested_repository: "acme/docs-api",
      }),
    );
    expect(answer.body.refusal).toMatchObject({
      code: "not_the_requested_repository",
      by: "platform",
      retryable: false,
    });
    expect(h.attachmentStore.rows.size).toBe(0);
  });

  test("a repository already attached answers final at once", async () => {
    const h = harness();
    await h.call("attach_repository", { repository_id: "docs" });
    await h.attachmentStore.settle(
      {
        sessionId: SESSION,
        attemptId: "att_1",
        leaseEpoch: 1,
        executionGeneration: 1,
        authRevision: 1,
      },
      [
        {
          repository_id: "docs",
          receipt_id: "receipt-1",
          status: "attached",
          commit: "c".repeat(40),
        },
      ],
    );
    const started = performance.now();
    const answer = payload(
      await h.call("attach_repository", {
        repository_id: "docs",
        wait_seconds: 7,
      }),
    );
    expect(answer.body.result).toMatchObject({
      status: "attached",
      already_attached: true,
      final: true,
      repository_instructions: "Prepare docs",
    });
    expect(h.configurationReads).toEqual(["docs"]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("waits no longer than wait_seconds, counted from the start of the call, and answers final false", async () => {
    const h = harness();
    h.control.stateDelayMs = 600;
    const started = performance.now();
    const answer = payload(
      await h.call("attach_repository", {
        repository_id: "docs",
        wait_seconds: 1,
      }),
    );
    const took = performance.now() - started;
    expect(answer.body.result).toMatchObject({
      status: "pending",
      final: false,
    });
    expect(took).toBeGreaterThanOrEqual(900);
    expect(took).toBeLessThan(1_500);
  });

  test("a wait over the cap, or not a whole number, is refused before the service", async () => {
    for (const wait_seconds of [8, -1, 1.5, "3"]) {
      const h = harness();
      const answer = payload(
        await h.call("attach_repository", {
          repository_id: "docs",
          wait_seconds,
        }),
      );
      expect(answer).toMatchObject({
        isError: true,
        body: { refusal: { code: "validation_error" } },
      });
      expect(h.attachmentStore.rows.size).toBe(0);
    }
  });

  test("anything but a repository id is refused before the service", async () => {
    const h = harness();
    const answer = payload(
      await h.call("attach_repository", {
        repository_id: "docs",
        session_id: OTHER,
      }),
    );
    expect(answer).toMatchObject({
      isError: true,
      body: { refusal: { code: "validation_error" } },
    });
    expect(h.attachmentStore.receipts).toEqual([]);
  });
});

describe("list_repositories", () => {
  test("answers the session's repositories, an attach in flight included, and writes nothing", async () => {
    const h = harness();
    await h.call("attach_repository", { repository_id: "docs" });
    const receipts = h.attachmentStore.receipts.length;
    expect(payload(await h.call("list_repositories", {}))).toEqual({
      body: {
        ok: true,
        result: {
          repositories: [
            {
              id: "app",
              name: "acme/app",
              branch: "main",
              status: "attached",
              remote: "origin",
              meaning: LISTED_REPOSITORY_MEANING.attached,
            },
            {
              id: "docs",
              name: "acme/docs",
              branch: "trunk",
              status: "pending",
              meaning: LISTED_REPOSITORY_MEANING.pending,
            },
            {
              id: "tools",
              name: "acme/tools",
              branch: "main",
              status: "not_attached",
              meaning: LISTED_REPOSITORY_MEANING.not_attached,
            },
          ],
          next_cursor: null,
        },
      },
    });
    expect(h.attachmentStore.receipts).toHaveLength(receipts);
    expect(
      payload(await h.call("list_repositories", { repository_id: "docs" })),
    ).toMatchObject({
      isError: true,
      body: { refusal: { code: "validation_error" } },
    });
  });
});

describe("a session a routine opened", () => {
  const INSTALLATION = crypto.randomUUID();
  const routineActor: ReceiptActor = {
    principal: { kind: "installation", id: INSTALLATION },
    actor_user_id: null,
    agent_id: creator.agent_id,
  };

  test("writes reach the services as the routine's installation, like a person's", async () => {
    const h = harness({
      actor: routineActor,
      github: github({ actions: true }),
    });
    const answers = [
      await h.call("open_pull_request", OPEN),
      await h.call("update_pull_request", { number: 7, state: "closed" }),
      await h.call("dispatch_workflow", { workflow: "ci.yml", ref: "main" }),
    ].map(payload);
    expect(answers.map((answer) => answer.body.ok)).toEqual([true, true, true]);
    expect(
      h.asked.map(({ tool, actor }) => [tool, actor.principal.id]),
    ).toEqual([
      ["open", INSTALLATION],
      ["update", INSTALLATION],
    ]);
    expect(h.dispatches).toHaveLength(1);
  });

  test("a write is refused only for what the agent's settings say, not for being a routine's", async () => {
    const h = harness({ actor: routineActor, github: github() });
    const answer = payload(
      await h.call("dispatch_workflow", { workflow: "ci.yml", ref: "main" }),
    );
    expect(answer.body.refusal).toMatchObject({
      code: "feature_off",
      details: { reason_code: "actions_off" },
    });
    expect(h.dispatches).toEqual([]);
  });

  test("a package update routine's session has no tool that merges, whatever the switches say", async () => {
    for (const source of ["agent", "release"] as const) {
      const features = { ...github().features, merge: true };
      const h = harness({
        source,
        actor: routineActor,
        github: { ...github(), features },
        ceiling: { ...GITHUB_CEILING_NONE, merge: true },
        neverMerges: true,
      });
      const listed = toolNames(
        await h.handle(
          grant,
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          "req-1",
        ),
      );
      expect(listed).toContain("open_pull_request");
      expect(listed).not.toContain("merge_pull_request");
      expect(
        payload(await h.call("merge_pull_request", { number: 7 })).body.refusal,
      ).toMatchObject({
        code: "forbidden",
        details: { reason_code: "package_updates_never_merge" },
      });
      expect(
        payload(await h.call("check_github_switches", {})).body.result,
      ).toMatchObject({
        merge_pull_requests: {
          on: false,
          hint: expect.stringMatching(
            /cannot do it here.*merge on GitHub.*new session that does not go on from this one/,
          ),
        },
      });
      expect(h.asked).toEqual([]);
      expect(payload(await h.call("open_pull_request", OPEN)).body.ok).toBe(
        true,
      );
    }
  });

  test("a look-around run's turn is refused every tool that writes, and calls each that does not", async () => {
    const h = harness({
      actor: routineActor,
      github: github({
        actions: true,
        workflows: true,
        checks: true,
        issues: true,
        review: true,
      }),
      readsOnly: true,
    });
    const reads = new Set<string>([
      "read_ci_log",
      "read_merge_status",
      "check_github_switches",
      "list_repositories",
      "attach_repository",
    ]);
    for (const tool of GITHUB_MCP_FIXED_TOOLS) {
      const refusal = payload(await h.call(tool, {})).body.refusal as
        | { code?: string; details?: { reason_code?: string } }
        | undefined;
      const readsOnlyRefusal =
        refusal?.code === "forbidden" &&
        refusal.details?.reason_code === "look_around_reads_only";
      expect([tool, readsOnlyRefusal]).toEqual([tool, !reads.has(tool)]);
    }
    expect(h.asked).toEqual([]);
    expect(h.dispatches).toEqual([]);
    expect(payload(await h.call("list_repositories", {})).body.ok).toBe(true);
  });
});

describe("an attempt refused for who asked for its turns", () => {
  const everything = github({
    actions: true,
    workflows: true,
    checks: true,
    issues: true,
    review: true,
  });
  const refusalOfCall = async (
    h: ReturnType<typeof harness>,
    tool: string,
    args: Record<string, unknown> = {},
  ) =>
    payload(await h.call(tool, args)).body.refusal as
      | { code?: string; details?: { reason_code?: string; hint?: string } }
      | undefined;

  for (const reason of [
    "mcp_place_external",
    "mcp_place_unconfirmed",
    "attempt_outside_requester",
    "session_outside_requester",
    "attempt_no_turn",
  ] as const) {
    test(`${reason}: every tool is refused and recorded, but for the two that bring an allowed repository`, async () => {
      const h = harness({ github: everything, requesterRefusal: reason });
      // A tool not named here must be refused.
      const kept = new Set<string>(["list_repositories", "attach_repository"]);
      for (const tool of GITHUB_MCP_FIXED_TOOLS) {
        const refusal = await refusalOfCall(h, tool);
        expect([
          tool,
          refusal?.code === "forbidden" &&
            refusal.details?.reason_code === reason,
        ]).toEqual([tool, !kept.has(tool)]);
      }
      expect(h.asked).toEqual([]);
      expect(h.dispatches).toEqual([]);
      expect(
        h.control.requesterRefusals.map(({ tool, reason }) => [tool, reason]),
      ).toEqual(
        GITHUB_MCP_FIXED_TOOLS.filter((tool) => !kept.has(tool)).map((tool) => [
          tool,
          reason,
        ]),
      );
      expect(payload(await h.call("list_repositories", {})).body).toMatchObject(
        { ok: true },
      );
    });
  }

  for (const refused of [
    "shared_tools_workspace_off",
    "shared_tools_channel_off",
    "shared_tools_unconfirmed",
  ] as const) {
    test(`${refused}: every tool is refused and recorded, bringing a repository too`, async () => {
      const h = harness({ github: everything });
      h.control.tools = { refused };
      for (const tool of GITHUB_MCP_FIXED_TOOLS) {
        expect([tool, await refusalOfCall(h, tool)]).toMatchObject([
          tool,
          {
            code: "forbidden",
            details: {
              reason_code: refused,
              hint: SHARED_TOOLS_HINTS[refused],
            },
          },
        ]);
      }
      expect(h.asked).toEqual([]);
      expect(
        h.control.requesterRefusals.map(({ tool, reason }) => [tool, reason]),
      ).toEqual(GITHUB_MCP_FIXED_TOOLS.map((tool) => [tool, refused]));
      h.control.tools = { refused: null, shared: true };
      expect(payload(await h.call("list_repositories", {})).body).toMatchObject(
        { ok: true },
      );
    });
  }

  test("the agent is told that the GitHub tools are off, what still works and who can ask, never who took part", async () => {
    for (const requesterRefusal of [
      "mcp_place_external",
      "attempt_outside_requester",
    ] as const) {
      const h = harness({ github: everything, requesterRefusal });
      const hint = (await refusalOfCall(h, "open_pull_request"))?.details?.hint;
      expect(hint).toContain("reading included, are off for now");
      expect(hint).toContain(
        "a guest or someone who could not be confirmed took part in this work",
      );
      expect(hint).toContain("cloning and fetching still work");
      expect(hint).toContain("can ask to go on with this work");
      expect(h.control.requesterRefusals[0]?.message).toBe(hint as string);
    }
  });

  test("while it carries on by itself, the agent is told what brings the tools back, never who took part", async () => {
    const h = harness({
      github: everything,
      requesterRefusal: "session_outside_requester",
    });
    const hint = (await refusalOfCall(h, "open_pull_request"))?.details?.hint;
    expect(hint).toContain("are off while you carry on by yourself");
    expect(hint).toContain(
      "a guest or someone who could not be confirmed took part in this work",
    );
    expect(hint).toContain("cloning and fetching still work");
    expect(hint).toContain(
      "once a member of the workspace writes in this session",
    );
    expect(hint).not.toContain("in a new session");
    expect(h.control.requesterRefusals[0]?.message).toBe(hint as string);
  });

  test("a refusal that cannot be recorded is a refusal all the same", async () => {
    const h = harness({
      github: everything,
      requesterRefusal: "mcp_place_external",
    });
    h.control.recordFails = true;
    expect(await refusalOfCall(h, "open_pull_request")).toMatchObject({
      code: "forbidden",
      details: { reason_code: "mcp_place_external" },
    });
    expect(h.asked).toEqual([]);
  });
});

describe("the protocol", () => {
  test("answers initialize and ping, and nothing for a notification", async () => {
    const { handle } = harness();
    expect(
      await handle(
        grant,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        },
        "r",
      ),
    ).toMatchObject({
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "github" },
      },
    });
    expect(
      await handle(grant, { jsonrpc: "2.0", id: 2, method: "ping" }, "r"),
    ).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
    expect(
      await handle(
        grant,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        "r",
      ),
    ).toBeNull();
    expect(
      await handle(
        grant,
        { jsonrpc: "2.0", id: 3, method: "resources/list" },
        "r",
      ),
    ).toMatchObject({ error: { code: -32601 } });
    expect(
      await handle(grant, { jsonrpc: "2.0", id: 4, result: {} }, "r"),
    ).toBeNull();
    expect(await handle(grant, { jsonrpc: "2.0", id: 5 }, "r")).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid request" },
    });
  });
});

describe("sessionBoundAuthorization", () => {
  test("allows reading and submitting to its own session only", async () => {
    const policy = sessionBoundAuthorization(SESSION);
    const ask = (action: string, id: string) =>
      policy.authorize({
        subject: testCaller(WORKSPACE).subject,
        action: action as never,
        resource: { kind: "session", id, owner_scope: WORKSPACE },
        request_id: "r",
      });
    expect((await ask("session.submit", SESSION)).outcome).toBe("allow");
    expect((await ask("session.read", SESSION)).outcome).toBe("allow");
    expect((await ask("session.submit", OTHER)).outcome).toBe("deny");
    expect((await ask("session.approve", SESSION)).outcome).toBe("deny");
  });
});

describe("a call the engine asks a person for", () => {
  const under = () =>
    harness({ source: "agent", github: github({ review: true }) });
  const review = {
    number: 1,
    event: "COMMENT",
    commit_id: "a".repeat(40),
    body: "looks right",
  };

  test("is checked against the server's records by its engine name and the hash of the arguments sent", async () => {
    const h = under();
    expect(payload(await h.call("submit_review", review)).body.ok).toBe(true);
    expect(h.control.approvalsAsked).toEqual([
      {
        ...grant,
        tool: "mcp__github__submit_review",
        inputHash: approvalInputHash("mcp__github__submit_review", review),
        shownHash: approvalInputHash("mcp__github__submit_review", review),
      },
    ]);
  });

  describe("whose card may not have shown its input", () => {
    const secret = () => `https://${crypto.randomUUID()}:x@example.com/`;
    const hintOf = async (
      h: ReturnType<typeof harness>,
      tool: GitHubMcpTool,
      args: Record<string, unknown>,
    ) => {
      const { refusal } = payload(await h.call(tool, args)).body;
      expect(refusal).toMatchObject({
        code: "forbidden",
        retryable: false,
        details: { reason_code: "approval_unconfirmed" },
      });
      return (refusal?.details as { hint: string }).hint;
    };

    test("a text is compared as the card masks and stores it", async () => {
      const h = under();
      const nul = String.fromCharCode(0);
      await h.call("submit_review", { ...review, body: `${secret()}${nul}` });
      expect(h.control.approvalsAsked[0]?.shownHash).toBe(
        approvalInputHash("mcp__github__submit_review", {
          ...review,
          body: `https://[Hidden value]:x@example.com/${REPLACEMENT}`,
        }),
      );
    });

    test("the agent is told not to repeat it, and hears the same each time", async () => {
      const h = under();
      h.control.approval = { kind: "unconfirmed" };
      const first = await hintOf(h, "submit_review", review);
      expect(first).toMatch(/even if it is approved again.*on GitHub/);
      expect(await hintOf(h, "submit_review", review)).toBe(first);
      expect(h.forge.reviews).toEqual([]);
    });

    test("a masked field that decides what it does matches no card, and is named without its value", async () => {
      const h = harness({ source: "agent", github: github({ actions: true }) });
      h.control.approval = { kind: "unconfirmed" };
      const value = secret();
      const hint = await hintOf(h, "dispatch_workflow", {
        workflow: "ci.yml",
        ref: "main",
        inputs: { target: value },
      });
      expect(h.control.approvalsAsked[0]?.shownHash).toBeNull();
      expect(hint?.includes(value)).toBe(false);
      expect(hint).toMatch(/: inputs holds .*do not repeat it.*on GitHub/);
      expect(h.dispatches).toEqual([]);
    });
  });

  test("with no allow on record it is refused, and GitHub is not called", async () => {
    const h = under();
    h.control.approval = { kind: "none" };
    expect(payload(await h.call("submit_review", review)).body).toMatchObject({
      ok: false,
      refusal: {
        code: "forbidden",
        retryable: false,
        details: { reason_code: "approval_missing" },
      },
    });
    expect(h.forge.reviews).toEqual([]);
  });

  test("an allow kept for the session runs it while the person who gave it may still approve", async () => {
    const h = under();
    h.control.approval = {
      kind: "kept",
      ownerScope: WORKSPACE,
      allows: [
        { requestId: "req-kept", subject: testCaller(WORKSPACE).subject },
      ],
    };
    expect(payload(await h.call("submit_review", review)).body.ok).toBe(true);
    h.control.approverMayApprove = false;
    expect(
      payload(await h.call("submit_review", review)).body.refusal?.details,
    ).toEqual({ reason_code: "approval_missing" });
    expect(h.forge.reviews).toHaveLength(1);
  });

  describe("a person's allow, judged again as the call arrives", () => {
    const own = testCaller(WORKSPACE).subject;
    const clicked = {
      ...own,
      surface: { kind: "slack" as const, channel_id: "C0CLICK" },
    };
    const kept = (subject: unknown): CallApproval => ({
      kind: "kept",
      ownerScope: WORKSPACE,
      allows: [{ requestId: "req-kept", subject }],
    });
    const once = (subject: unknown): CallApproval => ({
      kind: "spent",
      ownerScope: WORKSPACE,
      allow: { requestId: "req-once", subject },
    });
    const changed = { reason_code: "approval_changed" };

    test("is asked without their Slack click's channel", async () => {
      for (const approval of [kept(clicked), once(clicked)]) {
        const h = under();
        h.control.approval = approval;
        expect(payload(await h.call("submit_review", review)).body.ok).toBe(
          true,
        );
        expect(h.control.judged.map(({ subject }) => subject.surface)).toEqual([
          { kind: "slack", judged_again: true },
        ]);
      }
    });

    test("is asked on the request they answered, to approve in the session", async () => {
      for (const approval of [kept(clicked), once(clicked)]) {
        const h = under();
        h.control.approval = approval;
        await h.call("submit_review", review);
        expect(h.control.judged.map(({ action }) => action)).toEqual([
          "session.approve",
        ]);
        expect(h.control.judged[0]?.resource).toMatchObject({
          id: SESSION,
          owner_scope: WORKSPACE,
          pending_request_id:
            approval.kind === "kept" ? "req-kept" : "req-once",
        });
      }
    });

    test("a one-time allow runs the call while its giver may approve", async () => {
      const h = under();
      h.control.approval = once(own);
      expect(payload(await h.call("submit_review", review)).body.ok).toBe(true);
    });

    test("a one-time allow whose giver may not approve now tells the agent to ask again", async () => {
      const h = under();
      h.control.approval = once(own);
      h.control.approverMayApprove = false;
      expect(
        payload(await h.call("submit_review", review)).body.refusal?.details,
      ).toEqual(changed);
      expect(h.forge.reviews).toEqual([]);
    });

    test("a one-time allow whose giver cannot be judged runs nothing", async () => {
      const h = under();
      h.control.approval = once(own);
      h.control.authorizerFails = true;
      expect(
        payload(await h.call("submit_review", review)).body.refusal?.details,
      ).toEqual(changed);
      expect(h.forge.reviews).toEqual([]);
      expect(h.control.judgeErrors).toEqual([
        {
          message: "storage unavailable",
          sessionId: SESSION,
          requestId: "req-1",
        },
      ]);
    });

    test("a one-time allow whose giver is not on record runs nothing", async () => {
      const h = under();
      h.control.approval = once({ unreadable: true });
      expect(
        payload(await h.call("submit_review", review)).body.refusal?.details,
      ).toEqual(changed);
      expect(h.forge.reviews).toEqual([]);
      expect(h.control.judgeErrors).toEqual([]);
    });
  });

  test("a tool the server judges itself is not looked up", async () => {
    const h = under();
    await h.call("list_repositories", {});
    expect(h.control.approvalsAsked).toEqual([]);
  });
});
