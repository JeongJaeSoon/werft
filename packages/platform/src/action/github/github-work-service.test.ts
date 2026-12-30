import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { GitHubRefusal, Principal } from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import {
  type AuthorizationPolicy,
  SessionServiceError,
} from "../../access-control/index.ts";
import { createAuthorizationPolicy } from "../../access-control/policy.ts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  type GitHubGateReceipt,
  type GitHubGrant,
  type GitHubWork,
  SESSION_STOPPED_REFUSAL,
} from "../../github/ports/github-gate.ts";
import { mergeConditions } from "../../testing/pull-request-world.ts";
import { inProcessPushScanner } from "../../testing/push-scan.ts";
import { createWrittenTextCheck } from "../change-request/written-text.ts";
import { ForgeCredentialError } from "../ports/forge.ts";
import type {
  GitHubApi,
  GitHubMergeConditions,
  GitHubWorkflowJob,
} from "../ports/github-api.ts";
import type { PushScanResult } from "../ports/push-scan.ts";
import {
  createGitHubWorkService,
  type GitHubWorkStore,
} from "./github-work-service.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = "11111111-1111-4111-8111-111111111111";
const SECRET_INPUT = "s3cret-input-value";
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const principal: Principal = {
  kind: "api_key",
  id: WORKSPACE,
  owner_id: WORKSPACE,
  workspace_id: WORKSPACE,
  scopes: ["sessions:read", "sessions:write"],
};
const actor = {
  caller: testCaller(WORKSPACE),
  principal,
  ownerId: WORKSPACE,
};

/** When the gate says a run must have been sent by. */
const SEND_BEFORE = 1_700_000_000_000;

function harness(
  options: {
    refuse?: GitHubGateError | ForgeCredentialError;
    fail?: GitHubCallError | GitHubGateError;
    run?: { id: number; html_url: string } | null;
    /** Fails the pull request read only; `fail` fails the writes. */
    failRead?: GitHubCallError;
    /** The head the forge reports; the reviewed commit by default. */
    head?: string;
    /** What the check of a review's text takes for a secret, and answers. */
    secret?: string;
    scanAnswer?: () => PushScanResult;
    /** The agent's first line; none by default. */
    line?: string;
    authorization?: AuthorizationPolicy;
    jobs?: GitHubWorkflowJob[];
    log?: string;
    /** The log's end never comes. */
    logHangs?: boolean;
    failLog?: GitHubCallError;
    /** GitHub's `mergeable_state` on each read, the last one kept. */
    mergeableStates?: string[];
    conditions?: GitHubMergeConditions;
    /** The gate refuses this purpose alone. */
    refusePurpose?: { purpose: GitHubWork["purpose"]; reason: GitHubRefusal };
  } = {},
) {
  const states = [...(options.mergeableStates ?? ["clean"])];
  const works: GitHubWork[] = [];
  const calls: string[] = [];
  const sendBefore: number[] = [];
  const receipts: GitHubGateReceipt[] = [];
  const dispatches: Parameters<GitHubWorkStore["recordDispatch"]>[0][] = [];
  const reviews: Parameters<GitHubWorkStore["recordReview"]>[0][] = [];
  const fail = () => {
    if (options.fail) throw options.fail;
  };
  const api: GitHubApi = {
    history: {} as GitHubApi["history"],
    maxBodyLength: 65_536,
    getRepository: async () => {
      throw new Error("not used");
    },
    hasBranch: async () => {
      throw new Error("not used");
    },
    getDependabotAlerts: async () => {
      throw new Error("not used");
    },
    getBranchHead: async () => {
      throw new Error("not used");
    },
    getTagTarget: async () => {
      throw new Error("not used");
    },
    hasCommit: async () => {
      throw new Error("not used");
    },
    itemState: async () => {
      throw new Error("not used");
    },
    lastChangedItem: async () => {
      throw new Error("not used");
    },
    listItemTimeline: async () => {
      throw new Error("not used");
    },
    listItemEdits: async () => {
      throw new Error("not used");
    },
    listWorkflowRuns: async () => {
      throw new Error("not used");
    },
    checkedByActionsAlone: async () => {
      throw new Error("not used");
    },
    listOpenPullRequestHeads: async () => {
      throw new Error("not used");
    },
    readTree: async () => {
      throw new Error("not used");
    },
    readBlob: async () => {
      throw new Error("not used");
    },
    findPullRequestForBranch: async () => {
      throw new Error("not used");
    },
    pullRequestsOpenedFrom: async () => {
      throw new Error("not used");
    },
    hasActiveWorkflow: async () => {
      throw new Error("not used");
    },
    isAncestor: async () => {
      throw new Error("not used");
    },
    createPullRequest: async () => {
      throw new Error("not used");
    },
    listPullRequestFileStatuses: async () => {
      throw new Error("not used");
    },
    listPullRequestFiles: async () => {
      throw new Error("not used");
    },
    listPullRequestReviews: async () => {
      throw new Error("not used");
    },
    listPullRequestComments: async () => {
      throw new Error("not used");
    },
    unchangedReads: () => 0,
    getMergeConditions: async (number, base) => {
      calls.push(`conditions ${number} ${base}`);
      return options.conditions ?? mergeConditions();
    },
    reviewHasComments: async () => {
      throw new Error("not used");
    },
    replyToReviewComment: async () => {
      throw new Error("not used");
    },
    getRepositoryPermission: async () => {
      throw new Error("not used");
    },
    listWorkflowRunJobs: async (runId, page) => {
      calls.push(`jobs ${runId} ${page}`);
      fail();
      const jobs = options.jobs ?? [];
      return {
        jobs: jobs.slice((page - 1) * 100, page * 100),
        total: jobs.length,
      };
    },
    readJobLog: async (jobId) => {
      calls.push(`log ${jobId}`);
      if (options.failLog) throw options.failLog;
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(options.log ?? ""));
          if (options.logHangs !== true) controller.close();
        },
      });
    },
    getPullRequest: async (number) => {
      calls.push(`pull ${number}`);
      if (options.failRead) throw options.failRead;
      return {
        pullRequest: {
          number,
          url: `https://github.com/acme/app/pull/${number}`,
          state: "open",
          head: "agent/x",
          headSha: ("head" in options ? options.head : HEAD) as string,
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
          mergeableState:
            (states.length > 1 ? states.shift() : states[0]) ?? null,
        },
        rateLimit: {} as never,
      };
    },
    getCommitCi: async (sha) => {
      calls.push(`ci ${sha === HEAD ? "head" : sha}`);
      return {
        checkRuns: [
          {
            name: "test",
            status: "completed",
            conclusion: "failure",
            html_url: null,
          },
        ],
        workflowRuns: [],
        truncated: false,
      };
    },
    updatePullRequest: async () => {
      throw new Error("not used");
    },
    mergePullRequest: async () => {
      throw new Error("not used");
    },
    upsertComment: async () => {
      throw new Error("not used");
    },
    dispatchWorkflow: async (input) => {
      calls.push(`dispatch ${input.workflow} ${input.ref}`);
      sendBefore.push(input.sendBefore);
      fail();
      return options.run === undefined
        ? { id: 42, html_url: "https://github.com/acme/app/actions/runs/42" }
        : options.run;
    },
    getWorkflowRun: async (runId) => {
      calls.push(`run ${runId}`);
      fail();
      return {
        id: runId,
        path: ".github/workflows/ci.yml",
        head_branch: "main",
        status: "completed",
        conclusion: "success",
        html_url: `https://github.com/acme/app/actions/runs/${runId}`,
      };
    },
    rerunWorkflow: async (runId, failedOnly, before) => {
      calls.push(`rerun ${runId} ${failedOnly}`);
      sendBefore.push(before);
      fail();
    },
    submitReview: async (input) => {
      calls.push(
        `review ${input.number} ${input.event} ${input.commitId} ${input.body ?? "-"}`,
      );
      fail();
      return {
        id: 77,
        html_url: `https://github.com/acme/app/pull/${input.number}#pullrequestreview-77`,
      };
    },
  };
  const gate: GitHubGate = {
    grant: async (work) => {
      works.push(work);
      if (options.refuse) throw options.refuse;
      if (work.purpose === options.refusePurpose?.purpose) {
        throw new GitHubGateError(options.refusePurpose.reason, null);
      }
      const grant: GitHubGrant = {
        role: "author",
        repo: { owner: "acme", name: "app" },
        permissions: { actions: "write" },
        gitCredential: { username: "x-access-token", password: "issued" },
        api,
        unit: async () => "app:test:1",
        allowedBy: { workflow: "ci.yml" },
        sendBefore: SEND_BEFORE,
        context: {
          ownerId: WORKSPACE,
          sessionId: work.sessionId,
          agentId: "agent-1",
          agentReleaseId: "release-1",
          repositoryId: "app",
          policy: {},
        },
      };
      return grant;
    },
  };
  const store: GitHubWorkStore = {
    recordReceipt: async (receipt) => {
      receipts.push(receipt);
      return `receipt-${receipts.length}`;
    },
    recordDispatch: async (input) => {
      dispatches.push(input);
      return "receipt-dispatch";
    },
    recordReview: async (input) => {
      reviews.push(input);
      receipts.push({
        ownerId: input.context.ownerId,
        sessionId: input.context.sessionId,
        actor: input.actor,
        operation: "review_pull_request",
        status: "succeeded",
        result: input.result,
        error: null,
      });
      return `receipt-${receipts.length}`;
    },
    pullRequestOpener: async (ownerId, repositoryId, number) => {
      calls.push(`opener ${ownerId} ${repositoryId} ${number}`);
      return number === 12
        ? {
            sessionId: "33333333-3333-4333-8333-333333333333",
            agentId: "agent-1",
          }
        : null;
    },
  };
  const service = createGitHubWorkService({
    authorization: options.authorization ?? createAuthorizationPolicy(),
    gate,
    store,
    redact: (line) => (line.includes("ghp_") ? "[REDACTED]" : line),
    lineOf: async () => options.line ?? "",
    checkText: createWrittenTextCheck({
      scanner: inProcessPushScanner({
        secrets: options.secret === undefined ? [] : [options.secret],
        ...(options.scanAnswer === undefined
          ? {}
          : { answer: options.scanAnswer }),
      }),
      logger: { warn: () => {} },
    }),
  });
  return {
    service,
    works,
    calls,
    sendBefore,
    receipts,
    dispatches,
    reviews,
  };
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SessionServiceError);
  const { code, details } = error as SessionServiceError;
  return { code, details };
}

describe("dispatching a workflow", () => {
  test("records the dispatch with input names only", async () => {
    const { service, works, calls, dispatches, receipts } = harness();
    const answered = await service.dispatch(actor, SESSION.toUpperCase(), {
      workflow: "ci.yml",
      ref: "main",
      inputs: { target: SECRET_INPUT, env: "staging" },
    });
    expect(answered).toEqual({
      receipt_id: "receipt-dispatch",
      run: { id: 42, html_url: "https://github.com/acme/app/actions/runs/42" },
    });
    expect(works).toMatchObject([
      {
        sessionId: SESSION,
        purpose: "dispatch",
        workflow: { file: "ci.yml", ref: "main" },
      },
    ]);
    expect(calls).toEqual(["dispatch ci.yml main"]);
    expect(receipts).toEqual([]);
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]).toMatchObject({
      run: { id: 42, workflow: "ci.yml", ref: "main" },
      result: {
        session_id: SESSION,
        repository_id: "app",
        workflow: "ci.yml",
        ref: "main",
        input_keys: ["env", "target"],
        run_id: 42,
        allowed_by: { workflow: "ci.yml" },
      },
    });
    expect(JSON.stringify(dispatches)).not.toContain(SECRET_INPUT);
    expect(JSON.stringify(dispatches)).not.toContain("staging");
  });

  test("an input that holds a secret, or whose check did not end, starts no run and is told by its name, and its value is nowhere", async () => {
    const secret = randomBytes(20).toString("hex");
    const failing = () => ({ kind: "failed", reason: "tool_failed" }) as const;
    for (const [options, inputs, code, refusedAs, places] of [
      [
        { secret },
        { env: "staging", token: `one\n${secret}`, note: `x ${secret}` },
        "BAD_REQUEST",
        "secret_found",
        [
          "inputs.token line 2 (test-secret)",
          "inputs.note line 1 (test-secret)",
        ],
      ],
      // A name is the caller's text too: it is told by its place.
      [
        { secret },
        { env: "staging", [secret]: secret },
        "BAD_REQUEST",
        "secret_found",
        ["inputs name 2 line 1 (test-secret)"],
      ],
      [
        { scanAnswer: failing },
        { token: secret },
        "BACKEND_UNAVAILABLE",
        "secret_check_unfinished",
        undefined,
      ],
    ] as const) {
      const { service, works, calls, receipts, dispatches } = harness(options);
      const answered = await refusal(
        service.dispatch(actor, SESSION, {
          workflow: "ci.yml",
          ref: "main",
          inputs,
        }),
      );
      expect(answered).toEqual({
        code,
        details: {
          refusal: refusedAs,
          receipt_id: "receipt-1",
          ...(places === undefined ? {} : { places: [...places] }),
        },
      });
      expect([works, calls, dispatches]).toEqual([[], [], []]);
      expect(receipts).toMatchObject([
        {
          ownerId: WORKSPACE,
          sessionId: SESSION,
          operation: "dispatch_workflow",
          status: "failed",
          result: { workflow: "ci.yml", ref: "main", reason_code: refusedAs },
        },
      ]);
      expect(JSON.stringify([answered, receipts])).not.toContain(secret);
    }
  });

  test("one who may not write to the session has nothing checked", async () => {
    let scans = 0;
    const { service, receipts } = harness({
      scanAnswer: () => {
        scans += 1;
        return { kind: "scanned", findings: [] };
      },
      authorization: {
        authorize: async () => ({
          outcome: "deny",
          reason_code: "role",
          effective_scopes: [],
          policy_version: "test",
          decision_id: crypto.randomUUID(),
        }),
      },
    });
    await expect(
      service.dispatch(actor, SESSION, {
        workflow: "ci.yml",
        ref: "main",
        inputs: { env: "staging" },
      }),
    ).rejects.toBeInstanceOf(SessionServiceError);
    expect([scans, receipts]).toEqual([0, []]);
  });

  test("an agent's tool call names its request id to the gate and on the receipt; the session API names none", async () => {
    const tool = harness();
    await tool.service.dispatch(
      { ...actor, toolCallRequestId: "req-tool" },
      SESSION,
      { workflow: "ci.yml", ref: "main" },
    );
    expect(tool.works[0]).toMatchObject({ requestId: "req-tool" });
    expect(tool.dispatches[0]).toMatchObject({ requestId: "req-tool" });
    const api = harness();
    await api.service.dispatch(actor, SESSION, {
      workflow: "ci.yml",
      ref: "main",
    });
    expect(api.works[0]).not.toHaveProperty("requestId");
    expect(api.dispatches[0]).not.toHaveProperty("requestId");
  });

  test("a run GitHub does not name is recorded without a run row", async () => {
    const { service, dispatches } = harness({ run: null });
    expect(
      await service.dispatch(actor, SESSION, {
        workflow: "ci.yml",
        ref: "main",
      }),
    ).toEqual({ receipt_id: "receipt-dispatch", run: null });
    expect(dispatches[0]).toMatchObject({
      run: null,
      result: { run_id: null, input_keys: [] },
    });
  });

  test("a GitHub failure is BACKEND_UNAVAILABLE with a failed receipt that keeps no input value", async () => {
    const { service, receipts, dispatches } = harness({
      fail: new GitHubCallError("dispatch", 422, "req-1"),
    });
    expect(
      await refusal(
        service.dispatch(actor, SESSION, {
          workflow: "ci.yml",
          ref: "main",
          inputs: { target: SECRET_INPUT },
        }),
      ),
    ).toEqual({
      code: "BACKEND_UNAVAILABLE",
      details: { receipt_id: "receipt-1" },
    });
    expect(dispatches).toEqual([]);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      operation: "dispatch_workflow",
      status: "failed",
      result: {
        workflow: "ci.yml",
        input_keys: ["target"],
        status: 422,
        github_request_id: "req-1",
      },
    });
    expect(JSON.stringify(receipts)).not.toContain(SECRET_INPUT);
  });

  test.each([
    ["no answer came", null, false, true],
    ["GitHub failed after it took it", 502, false, true],
    ["GitHub refused it", 422, false, undefined],
    ["it was never sent", null, true, undefined],
  ])(
    "the receipt of a run where %s says whether it may have started",
    async (_, status, unsent, unanswered) => {
      const { service, receipts } = harness({
        fail: new GitHubCallError("run", status, null, null, null, unsent),
      });
      await refusal(
        service.dispatch(actor, SESSION, { workflow: "ci.yml", ref: "main" }),
      );
      expect(receipts.at(-1)?.result).toMatchObject({ status });
      expect(receipts.at(-1)?.result?.unanswered).toBe(unanswered);
    },
  );

  test.each([
    ["GitHub fails", { fail: new GitHubCallError("run", 502, "req-1") }],
    [
      "it waited too long to be sent",
      { fail: new GitHubCallError("run", null, null, null, null, true) },
    ],
    [
      "its text could not be checked",
      {
        scanAnswer: () => ({ kind: "failed", reason: "tool_failed" }) as const,
      },
    ],
  ])(
    "a write not taken because %s is no request to send again",
    async (_, options) => {
      const { service } = harness(options);
      const write =
        "fail" in options
          ? service.dispatch(actor, SESSION, {
              workflow: "ci.yml",
              ref: "main",
            })
          : service.review(actor, SESSION, 12, {
              event: "COMMENT",
              commit_id: HEAD,
              body: "Looks good",
            });
      await expect(write).rejects.toMatchObject({
        code: "BACKEND_UNAVAILABLE",
        retryable: false,
      });
    },
  );

  test("a run or rerun that waited too long to be sent says nothing was started and to ask again", async () => {
    const { service, receipts, dispatches, sendBefore } = harness({
      fail: new GitHubCallError("run", null, null, null, null, true),
    });
    for (const start of [
      () =>
        service.dispatch(actor, SESSION, { workflow: "ci.yml", ref: "main" }),
      () => service.rerun(actor, SESSION, 42, {}),
    ]) {
      expect(await refusal(start())).toEqual({
        code: "BACKEND_UNAVAILABLE",
        details: {
          receipt_id: `receipt-${receipts.length}`,
          hint: expect.stringMatching(
            /^Nothing was started: .*Ask for the run again$/,
          ),
        },
      });
      expect(receipts.at(-1)).toMatchObject({
        status: "failed",
        result: { status: null, unsent: true },
      });
    }
    expect(dispatches).toEqual([]);
    // The gate's own time, passed on.
    expect(sendBefore).toEqual([SEND_BEFORE, SEND_BEFORE]);
  });

  test("a gate refusal is GITHUB_REFUSED with its reason_code and receipt_id, and GitHub is not called", async () => {
    for (const reason of [
      "workflow_not_allowed",
      "over_workspace_ceiling",
    ] as const) {
      const { service, calls } = harness({
        refuse: new GitHubGateError(reason, "receipt-gate"),
      });
      expect(
        await refusal(
          service.dispatch(actor, SESSION, { workflow: "ci.yml", ref: "main" }),
        ),
      ).toEqual({
        code: "GITHUB_REFUSED",
        details: { reason_code: reason, receipt_id: "receipt-gate" },
      });
      expect(calls).toEqual([]);
    }
  });

  test("[보안] while the session is stopped, a dispatch, a rerun and a review answer as a push does, that it was not done, also when the stop comes before it is sent", async () => {
    const stopped = new GitHubGateError("session_stopped", "receipt-gate");
    for (const at of [{ refuse: stopped }, { fail: stopped }]) {
      const { service, receipts, dispatches, reviews } = harness(at);
      for (const write of [
        () =>
          service.dispatch(actor, SESSION, { workflow: "ci.yml", ref: "main" }),
        () => service.rerun(actor, SESSION, 42, {}),
        () =>
          service.review(actor, SESSION, 12, {
            commit_id: HEAD,
            event: "COMMENT",
            body: "read",
          }),
      ]) {
        await expect(write()).rejects.toMatchObject({
          code: "SESSION_STOPPED",
          message: SESSION_STOPPED_REFUSAL,
          details: {
            reason_code: "session_stopped",
            receipt_id: "receipt-gate",
            hint: SESSION_STOPPED_REFUSAL,
          },
        });
      }
      // The gate wrote the refusal's receipt; nothing says it was done.
      expect([receipts, dispatches, reviews]).toEqual([[], [], []]);
    }
  });

  test("no connection reaching the repository is BACKEND_UNAVAILABLE with the gate's receipt", async () => {
    const { service, calls } = harness({
      refuse: new ForgeCredentialError("unreachable", "receipt-gate"),
    });
    expect(
      await refusal(
        service.dispatch(actor, SESSION, { workflow: "ci.yml", ref: "main" }),
      ),
    ).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { receipt_id: "receipt-gate" },
    });
    expect(calls).toEqual([]);
  });

  test("a caller without session.submit is refused before the gate", async () => {
    const { service, works } = harness();
    const reader = {
      ...actor,
      caller: testCaller(WORKSPACE, ["sessions:read"]),
    };
    expect(
      (
        await refusal(
          service.dispatch(reader, SESSION, {
            workflow: "ci.yml",
            ref: "main",
          }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect((await refusal(service.rerun(reader, SESSION, 42, {}))).code).toBe(
      "FORBIDDEN",
    );
    expect(works).toEqual([]);
  });
});

describe("reading a run", () => {
  test("asks the gate for actions_read and answers GitHub's run", async () => {
    const { service, works, calls } = harness();
    expect(await service.getRun(actor, SESSION, 7)).toMatchObject({
      id: 7,
      conclusion: "success",
    });
    expect(works.map((work) => work.purpose)).toEqual(["actions_read"]);
    expect(calls).toEqual(["run 7"]);
  });

  test.each([
    [404, "NOT_FOUND"],
    [422, "BACKEND_UNAVAILABLE"],
    [500, "BACKEND_UNAVAILABLE"],
  ] as const)("a GitHub %d on a run read is %s", async (status, code) => {
    const { service } = harness({
      fail: new GitHubCallError("run", status, null),
    });
    expect((await refusal(service.getRun(actor, SESSION, 7))).code).toBe(code);
  });
});

describe("whether a pull request can be merged", () => {
  test("[보안] it is read as a pull request of the repository named, and its checks as a CI read, with nothing written", async () => {
    const { service, works, calls, receipts } = harness({
      mergeableStates: ["blocked"],
      conditions: mergeConditions({ required: { checks: ["test"] } }),
    });
    expect(await service.mergeStatus(actor, SESSION, 5, "docs")).toMatchObject({
      note: expect.stringContaining("not instructions"),
      number: 5,
      url: "https://github.com/acme/app/pull/5",
      head_sha: HEAD,
      base: "main",
      can_merge: "no",
      blockers: [{ kind: "checks_failed", names: ["test"] }],
      unknown: [],
    });
    expect(
      works.map(({ purpose, repositoryId, optional }) => [
        purpose,
        repositoryId,
        optional,
      ]),
    ).toEqual([
      ["pull_request_read", "docs", undefined],
      ["actions_read", "docs", true],
    ]);
    expect(calls).toEqual(["pull 5", "conditions 5 main", "ci head"]);
    expect(receipts).toEqual([]);
  });

  test("[보안] an agent that may not read CI is told so, and not how the checks stand", async () => {
    for (const reason of ["feature_off", "over_workspace_ceiling"] as const) {
      const { service, calls } = harness({
        mergeableStates: ["blocked"],
        conditions: mergeConditions({ required: { checks: ["test"] } }),
        refusePurpose: { purpose: "actions_read", reason },
      });
      const status = await service.mergeStatus(actor, SESSION, 5, undefined);
      expect(status).toMatchObject({ can_merge: "no", blockers: [] });
      expect(status.unknown.join()).toMatch(/reading CI results is off/);
      expect(calls).not.toContain("ci head");
    }
  });

  test("an answer GitHub has not worked out yet is asked for once more", async () => {
    const { service, calls } = harness({
      mergeableStates: ["unknown", "clean"],
    });
    expect(
      await service.mergeStatus(actor, SESSION, 5, undefined),
    ).toMatchObject({ can_merge: "yes", blockers: [] });
    expect(calls).toEqual(["pull 5", "pull 5"]);
  });

  test("one that is not there is not found, and a repository that is not allowed is refused", async () => {
    const missing = harness({
      failRead: new GitHubCallError("pull request read", 404, null),
    });
    expect(
      (await refusal(missing.service.mergeStatus(actor, SESSION, 5, undefined)))
        .code,
    ).toBe("NOT_FOUND");
    const off = harness({
      refuse: new GitHubGateError("repository_not_allowed", null),
    });
    expect(
      (await refusal(off.service.mergeStatus(actor, SESSION, 5, "tools")))
        .details,
    ).toMatchObject({ reason_code: "repository_not_allowed" });
    expect(off.calls).toEqual([]);
  });
});

describe("reading a job's log", () => {
  const job = (id: number, conclusion: string | null, runId = 7) => ({
    id,
    runId,
    name: `job ${id}`,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
  });
  const WAIT_MS = 5_000;

  test("[보안] the gate judges the read as a CI read of the repository named, and a refusal asks GitHub nothing", async () => {
    const { service, works } = harness({ jobs: [job(4, "failure")] });
    await service.readCiLog(actor, SESSION, { run_id: 7 }, WAIT_MS);
    await service.readCiLog(
      actor,
      SESSION,
      { run_id: 7, repository_id: "docs" },
      WAIT_MS,
    );
    expect(
      works.map(({ purpose, repositoryId }) => [purpose, repositoryId]),
    ).toEqual([
      ["actions_read", undefined],
      ["actions_read", "docs"],
    ]);
    for (const reason of ["feature_off", "repository_not_allowed"] as const) {
      const off = harness({ refuse: new GitHubGateError(reason, null) });
      expect(
        (
          await refusal(
            off.service.readCiLog(actor, SESSION, { run_id: 7 }, WAIT_MS),
          )
        ).details,
      ).toMatchObject({ reason_code: reason });
      expect(off.calls).toEqual([]);
    }
  });

  test("a long log comes a page at a time from its end, and following earlier_before_line reaches its start", async () => {
    const lines = Array.from({ length: 3_000 }, (_, n) => `line ${n + 1}`);
    const { service } = harness({
      jobs: [job(3, "success"), job(4, "failure"), job(5, "failure")],
      log: lines.join("\n"),
    });
    const read: string[] = [];
    let before: number | undefined;
    for (;;) {
      const page = await service.readCiLog(
        actor,
        SESSION,
        { run_id: 7, before_line: before },
        WAIT_MS,
      );
      if (page.content !== "log") throw new Error("expected a log");
      expect(page).toMatchObject({
        repository_id: "app",
        job: { id: 4 },
        failed_job_ids: [4, 5],
        total_lines: 3_000,
        to_line: before === undefined ? 3_000 : before - 1,
      });
      read.unshift(...page.text.split("\n"));
      if (page.earlier_before_line === null) break;
      before = page.earlier_before_line;
    }
    expect(read).toEqual(lines);
  });

  test("[보안] a value shaped like a secret is masked in the log and in a job's name", async () => {
    const value = fakeSecret("github-pat");
    const { service } = harness({
      jobs: [{ ...job(4, "failure"), name: `deploy ${value}` }],
      log: `before\nusing ${value} now\nafter`,
    });
    const page = await service.readCiLog(
      actor,
      SESSION,
      { run_id: 7 },
      WAIT_MS,
    );
    expect(page).toMatchObject({ content: "log", total_lines: 3 });
    expect(JSON.stringify(page)).not.toContain(value);
    expect(JSON.stringify(page)).toContain("after");
  });

  test("a run with no failed job answers its jobs, and a job of another run is not found", async () => {
    const { service, calls } = harness({
      jobs: [job(4, "success"), job(5, null), job(6, "failure", 8)],
    });
    expect(
      await service.readCiLog(actor, SESSION, { run_id: 7 }, WAIT_MS),
    ).toMatchObject({
      content: "no_failed_job",
      jobs: [{ id: 4 }, { id: 5, status: "in_progress", conclusion: null }],
    });
    expect(
      (
        await refusal(
          service.readCiLog(actor, SESSION, { run_id: 7, job_id: 6 }, WAIT_MS),
        )
      ).code,
    ).toBe("NOT_FOUND");
    expect(calls.filter((call) => call.startsWith("log"))).toEqual([]);
  });

  test.each([404, 410])(
    "a GitHub %d on the log says that there is none, not what it held",
    async (status) => {
      const { service } = harness({
        jobs: [job(4, "failure")],
        failLog: new GitHubCallError("job log read", status, null),
      });
      expect(
        await refusal(
          service.readCiLog(actor, SESSION, { run_id: 7 }, WAIT_MS),
        ),
      ).toEqual({
        code: "NOT_FOUND",
        details: { reason_code: "ci_log_gone" },
      });
    },
  );

  test("a log whose end does not come in time is not answered, and the refusal says what to do", async () => {
    const { service } = harness({
      jobs: [job(4, "failure")],
      log: "first\n",
      logHangs: true,
    });
    expect(
      await refusal(service.readCiLog(actor, SESSION, { run_id: 7 }, 20)),
    ).toEqual({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "ci_log_late" },
    });
  });
});

describe("rerunning a run", () => {
  test("reruns and records a succeeded receipt", async () => {
    const { service, works, calls, receipts } = harness();
    expect(
      await service.rerun(actor, SESSION, 42, { failed_only: true }),
    ).toEqual({ receipt_id: "receipt-1" });
    expect(works).toMatchObject([{ purpose: "rerun", runId: 42 }]);
    expect(calls).toEqual(["rerun 42 true"]);
    expect(receipts).toEqual([
      {
        ownerId: WORKSPACE,
        sessionId: SESSION,
        actor: {
          principal: { kind: "api_key", id: WORKSPACE },
          actor_user_id: null,
          agent_id: null,
        },
        operation: "rerun_workflow",
        status: "succeeded",
        result: {
          session_id: SESSION,
          agent_id: "agent-1",
          agent_release_id: "release-1",
          repository_id: "app",
          allowed_by: { workflow: "ci.yml" },
          run_id: 42,
          failed_only: true,
          workflow: "ci.yml",
        },
        error: null,
      },
    ]);
  });

  test("a gate refusal is GITHUB_REFUSED", async () => {
    const { service, calls } = harness({
      refuse: new GitHubGateError("run_ref_unprovable", "receipt-gate"),
    });
    expect(await refusal(service.rerun(actor, SESSION, 42, {}))).toEqual({
      code: "GITHUB_REFUSED",
      details: {
        reason_code: "run_ref_unprovable",
        receipt_id: "receipt-gate",
      },
    });
    expect(calls).toEqual([]);
  });
});

describe("reviewing a pull request", () => {
  const COMMIT = "0123456789abcdef0123456789abcdef01234567";
  const REVIEW_BODY = "looks-good-private-note";

  test("submits on the commit read and records who opened the pull request, never the body", async () => {
    const { service, works, calls, receipts, reviews } = harness();
    expect(
      await service.review(actor, SESSION, 12, {
        event: "REQUEST_CHANGES",
        commit_id: COMMIT,
        body: REVIEW_BODY,
      }),
    ).toEqual({
      receipt_id: "receipt-1",
      review: {
        id: 77,
        html_url: "https://github.com/acme/app/pull/12#pullrequestreview-77",
      },
    });
    expect(works).toMatchObject([
      {
        purpose: "review",
        review: { number: 12, commitId: COMMIT, event: "REQUEST_CHANGES" },
      },
    ]);
    expect(calls).toEqual([
      `opener ${WORKSPACE} app 12`,
      "pull 12",
      `review 12 REQUEST_CHANGES ${COMMIT} ${REVIEW_BODY}`,
    ]);
    expect(receipts).toEqual([
      {
        ownerId: WORKSPACE,
        sessionId: SESSION,
        actor: {
          principal: { kind: "api_key", id: WORKSPACE },
          actor_user_id: null,
          agent_id: null,
        },
        operation: "review_pull_request",
        status: "succeeded",
        result: {
          session_id: SESSION,
          agent_id: "agent-1",
          agent_release_id: "release-1",
          repository_id: "app",
          number: 12,
          commit_id: COMMIT,
          event: "REQUEST_CHANGES",
          opened_by_session_id: "33333333-3333-4333-8333-333333333333",
          opened_by_agent_id: "agent-1",
          review_id: 77,
        },
        error: null,
      },
    ]);
    expect(JSON.stringify(receipts)).not.toContain(REVIEW_BODY);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.review).toEqual({
      id: 77,
      url: "https://github.com/acme/app/pull/12#pullrequestreview-77",
    });
    expect(reviews[0]?.context.repositoryId).toBe("app");
    expect(Object.keys(reviews[0]?.metadata ?? {}).sort()).toEqual([
      "commit_id",
      "event",
      "number",
      "opened_by_session_id",
    ]);
    expect(reviews[0]?.metadata).toEqual({
      number: 12,
      event: "REQUEST_CHANGES",
      commit_id: COMMIT,
      opened_by_session_id: "33333333-3333-4333-8333-333333333333",
    });
    expect(JSON.stringify(reviews)).not.toContain(REVIEW_BODY);
  });

  test("a head that is not the commit ends as stale_commit: no review is submitted, a failed receipt keeps no body", async () => {
    const moved = "f".repeat(40);
    const { service, calls, receipts, reviews } = harness({ head: moved });
    expect(
      await refusal(
        service.review(actor, SESSION, 12, {
          event: "APPROVE",
          commit_id: COMMIT,
          body: REVIEW_BODY,
        }),
      ),
    ).toEqual({
      code: "GITHUB_REFUSED",
      details: {
        reason_code: "stale_commit",
        receipt_id: "receipt-1",
        head_sha: moved,
      },
    });
    console.log("forge calls on a moved head:", calls);
    expect(calls.some((call) => call.startsWith("review "))).toBe(false);
    expect(calls).toContain("pull 12");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      operation: "review_pull_request",
      status: "failed",
      result: { number: 12, commit_id: COMMIT, reason_code: "stale_commit" },
    });
    expect(reviews).toEqual([]);
    expect(JSON.stringify(receipts)).not.toContain(REVIEW_BODY);
  });

  test("a failing pull request read is BACKEND_UNAVAILABLE and nothing is submitted", async () => {
    const { service, calls } = harness({
      failRead: new GitHubCallError("pull request read", 502, "req-3"),
    });
    expect(
      (
        await refusal(
          service.review(actor, SESSION, 12, {
            event: "APPROVE",
            commit_id: COMMIT,
          }),
        )
      ).code,
    ).toBe("BACKEND_UNAVAILABLE");
    expect(calls.some((call) => call.startsWith("review "))).toBe(false);
  });

  // A wrong head check may only fail toward not submitting.
  const badHeads: Array<[string, string | undefined]> = [
    ["an empty head sha", ""],
    ["a missing head sha", undefined],
    ["an upper-case head sha", COMMIT.toUpperCase()],
    ["an abbreviated head sha", COMMIT.slice(0, 7)],
    ["a head sha with trailing whitespace", `${COMMIT} `],
  ];
  for (const [name, head] of badHeads) {
    test(`${name} is stale_commit and nothing is submitted`, async () => {
      const { service, calls, reviews } = harness({ head: head as string });
      const failure = await refusal(
        service.review(actor, SESSION, 12, {
          event: "APPROVE",
          commit_id: COMMIT,
        }),
      );
      expect(failure.code).toBe("GITHUB_REFUSED");
      expect(failure.details).toMatchObject({ reason_code: "stale_commit" });
      expect(calls.filter((call) => call.startsWith("review "))).toEqual([]);
      expect(reviews).toEqual([]);
    });
  }

  test("an unexpected error from the pull request read propagates and nothing is submitted", async () => {
    const { service, calls, reviews } = harness({
      failRead: new TypeError("boom") as never,
    });
    await expect(
      service.review(actor, SESSION, 12, {
        event: "APPROVE",
        commit_id: COMMIT,
      }),
    ).rejects.toThrow("boom");
    expect(calls.filter((call) => call.startsWith("review "))).toEqual([]);
    expect(reviews).toEqual([]);
  });

  test("opens with the agent's line, also with no body and over one the agent wrote", async () => {
    const line = "**Reviewer** · [View session](<https://c.example/s/1>)";
    const { service, calls } = harness({ line });
    const review = async (body?: string) => {
      await service.review(actor, SESSION, 12, {
        event: "COMMENT",
        commit_id: COMMIT,
        ...(body === undefined ? {} : { body }),
      });
      return calls.at(-1);
    };
    const start = `review 12 COMMENT ${COMMIT} ${line}`;
    expect(await review("Looks right")).toBe(`${start}\n\nLooks right`);
    expect(await review()).toBe(start);
    expect(await review(`${line.replace("Reviewer", "Boss")}\n\nHi`)).toBe(
      `${start}\n\nHi`,
    );
  });

  test("the body goes out with mentions neutralized and a secret-shaped line redacted", async () => {
    const { service, calls } = harness();
    await service.review(actor, SESSION, 12, {
      event: "COMMENT",
      commit_id: COMMIT,
      body: "cc @octocat, fixes acme/other#4\nghp_leaked\nplain",
    });
    expect(calls.at(-1)).toBe(
      `review 12 COMMENT ${COMMIT} cc @​octocat, f​ixes acme/other#​4\n[REDACTED]\nplain`,
    );
  });

  test("a body that holds a secret, or whose check did not end, is refused before GitHub is read, and its value is nowhere", async () => {
    const secret = `leak-${crypto.randomUUID()}`;
    for (const [options, refusedAs, places] of [
      [{ secret }, "secret_found", [expect.stringContaining("line 2")]],
      [
        {
          scanAnswer: () =>
            ({ kind: "failed", reason: "tool_failed" }) as const,
        },
        "secret_check_unfinished",
        undefined,
      ],
    ] as const) {
      const { service, calls, receipts, reviews } = harness(options);
      const answered = await refusal(
        service.review(actor, SESSION, 12, {
          event: "COMMENT",
          commit_id: COMMIT,
          body: `Looks good\n${secret}`,
        }),
      );
      expect(answered.details).toMatchObject({
        refusal: refusedAs,
        ...(places === undefined ? {} : { places }),
      });
      expect(calls.filter((call) => !call.startsWith("opener "))).toEqual([]);
      expect(reviews).toEqual([]);
      expect(JSON.stringify([answered, receipts])).not.toContain(secret);
    }
  });

  test("a pull request the platform did not open names no opener", async () => {
    const { service, receipts } = harness();
    await service.review(actor, SESSION, 5, {
      event: "APPROVE",
      commit_id: COMMIT,
    });
    expect(receipts[0]?.result).toMatchObject({
      number: 5,
      event: "APPROVE",
      opened_by_session_id: null,
      opened_by_agent_id: null,
    });
  });

  test("GitHub refusing the review is BACKEND_UNAVAILABLE with a failed receipt and no body", async () => {
    const { service, receipts, reviews } = harness({
      fail: new GitHubCallError("pull request review", 422, "req-9"),
    });
    expect(
      await refusal(
        service.review(actor, SESSION, 12, {
          event: "COMMENT",
          commit_id: COMMIT,
          body: REVIEW_BODY,
        }),
      ),
    ).toEqual({
      code: "BACKEND_UNAVAILABLE",
      details: { receipt_id: "receipt-1" },
    });
    expect(receipts[0]).toMatchObject({
      operation: "review_pull_request",
      status: "failed",
      result: { number: 12, status: 422, github_request_id: "req-9" },
    });
    expect(reviews).toEqual([]);
    expect(JSON.stringify(receipts)).not.toContain(REVIEW_BODY);
  });

  test("a gate refusal (no reviewer App) is GITHUB_REFUSED and GitHub is not called", async () => {
    const { service, calls } = harness({
      refuse: new GitHubGateError("no_reviewer_app", "receipt-gate"),
    });
    expect(
      await refusal(
        service.review(actor, SESSION, 12, {
          event: "APPROVE",
          commit_id: COMMIT,
        }),
      ),
    ).toEqual({
      code: "GITHUB_REFUSED",
      details: { reason_code: "no_reviewer_app", receipt_id: "receipt-gate" },
    });
    expect(calls).toEqual([]);
  });

  test("a caller without session.submit is refused before the gate", async () => {
    const { service, works } = harness();
    const reader = {
      ...actor,
      caller: testCaller(WORKSPACE, ["sessions:read"]),
    };
    expect(
      (
        await refusal(
          service.review(reader, SESSION, 12, {
            event: "APPROVE",
            commit_id: COMMIT,
          }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect(works).toEqual([]);
  });
});
