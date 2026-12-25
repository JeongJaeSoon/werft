import { describe, expect, test } from "bun:test";
import {
  GITHUB_FEATURES_NONE,
  type Principal,
  type PushAttached,
  type PushRequest,
  pushDecisionOf,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit";
import { SessionServiceError } from "../../access-control/index.ts";
import {
  type AuthorizationPolicy,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import type { SessionCatalog } from "../../catalog/catalog.ts";
import type { PushSourceResult } from "../../checkpoints/checkpoint-service.ts";
import { AGENT_DELETED_REFUSAL } from "../../github/ports/github-gate.ts";
import type {
  CreatePushRequestInput,
  PushPolicyApproval,
  PushRefusalRecord,
  PushRequestStore,
} from "../ports/push-requests.ts";
import { mayDecidePush } from "./push-decision.ts";
import { createPushRequestService } from "./push-request-service.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = "11111111-1111-4111-8111-111111111111";
const PUSH = "22222222-2222-4222-8222-222222222222";
const CATALOG = {
  connections: {},
  repositories: {
    "sample-app": {
      url: "https://git.example/acme/sample-app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
} satisfies SessionCatalog;

describe("push request access", () => {
  test("a Slack installation decides only as the linked person it names", () => {
    const installation: Principal = {
      kind: "installation",
      id: "inst-1",
      owner_id: WORKSPACE,
      workspace_id: "9d2c4e61-8a3b-4f70-b1e5-6c0a7d3f2b98",
      scopes: ["sessions:approve"],
    };
    expect(mayDecidePush(installation)).toBe("unverified_principal");
    expect(mayDecidePush(installation, null)).toBe("unverified_principal");
    expect(
      mayDecidePush(installation, "7c1e1a52-3c11-4a8c-9e0f-0a1b2c3d4e5f"),
    ).toBeNull();
    expect(
      mayDecidePush(
        { ...installation, scopes: [] },
        "7c1e1a52-3c11-4a8c-9e0f-0a1b2c3d4e5f",
      ),
    ).toBe("missing_scope");
  });

  test("an uppercase session id reads the checkpoint and records receipts under the stored id", async () => {
    const read: string[] = [];
    const refusals: PushRefusalRecord[] = [];
    const push = createPushRequestService({
      authorization: createAuthorizationPolicy(),
      store: {
        findSession: async () => ({
          repositoryId: "sample-app",
          push: "allow",
          policyApproval: {
            releaseId: "019a0000-0000-7000-8000-0000000000d1",
            source: "release",
            settingsRevision: null,
          },
          policyFields: {},
        }),
        replayCreate: async () => null,
        recordRefusal: async (input: PushRefusalRecord) => {
          refusals.push(input);
          return "receipt-1";
        },
      } as unknown as PushRequestStore,
      catalog: CATALOG,
      intents: {} as never,
      source: {
        readPushSource: async (sessionId) => {
          read.push(sessionId);
          return { status: "none" };
        },
        readPushSourceAt: async () => ({ status: "none" }),
      },
    });
    const actor = {
      caller: testCaller(WORKSPACE),
      principal: {
        kind: "api_key",
        id: "key-1",
        owner_id: WORKSPACE,
        scopes: [],
      } as unknown as Principal,
      ownerId: WORKSPACE,
    };
    const session = "aaaaaaaa-1111-4111-8111-bbbbbbbbbbbb";
    await push
      .create(actor, session.toUpperCase(), { idempotencyKey: "k-1" })
      .catch(() => {});
    expect(read).toEqual([session]);
    expect(refusals.map((refusal) => refusal.sessionId)).toEqual([session]);
  });

  test("a stopped session refuses push with a receipt even with a replay key", async () => {
    const request = {
      caller: testCaller(WORKSPACE),
      principal: {
        kind: "api_key",
        id: WORKSPACE,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:write"],
      } as Principal,
      ownerId: WORKSPACE,
    };
    const refusals: PushRefusalRecord[] = [];
    const service = createPushRequestService({
      authorization: createAuthorizationPolicy(),
      catalog: CATALOG,
      intents: {} as never,
      source: {} as never,
      store: {
        findSession: async () => ({
          stopped: true,
          repositoryId: "sample-app",
        }),
        replayCreate: async () => ({ outcome: "replayed", request: {} }),
        recordRefusal: async (input: PushRefusalRecord) => {
          refusals.push(input);
          return "stop-receipt";
        },
      } as unknown as PushRequestStore,
    });

    await expect(
      service.create(request, SESSION, { idempotencyKey: "old-key" }),
    ).rejects.toMatchObject({
      code: "SESSION_STOPPED",
      details: { refusal: "session_stopped", receipt_id: "stop-receipt" },
    });
    expect(refusals).toMatchObject([
      {
        sessionId: SESSION,
        operation: "request_push",
        refusal: "session_stopped",
      },
    ]);
  });

  test("a session the caller cannot see is NOT_FOUND, and nothing reads or writes the store", async () => {
    const touched: string[] = [];
    const hidden: AuthorizationPolicy = {
      authorize: async () => ({
        outcome: "deny",
        reason_code: "not_found",
        effective_scopes: [],
        policy_version: "test",
        decision_id: crypto.randomUUID(),
      }),
    };
    const store = new Proxy({} as PushRequestStore, {
      get: (_target, name) => async () => {
        touched.push(String(name));
        return null;
      },
    });
    const push = createPushRequestService({
      authorization: hidden,
      store,
      intents: {} as never,
      source: {
        readPushSource: async () => {
          touched.push("readPushSource");
          return { status: "none" };
        },
        readPushSourceAt: async () => {
          touched.push("readPushSourceAt");
          return { status: "none" };
        },
      },
      catalog: CATALOG,
    });
    const actor = {
      caller: testCaller(WORKSPACE),
      principal: {
        kind: "api_key",
        id: "key-1",
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:read", "sessions:write", "sessions:approve"],
      } as Principal,
      ownerId: WORKSPACE,
    };
    const attempts = [
      push.create(actor, SESSION, { idempotencyKey: "k-1" }),
      push.list(actor, SESSION),
      push.get(actor, SESSION, PUSH),
    ];
    for (const attempt of attempts) {
      const error = await attempt.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SessionServiceError);
      expect((error as SessionServiceError).code).toBe("NOT_FOUND");
    }
    expect(touched).toEqual([]);
  });
});

describe("a push to another repository", () => {
  const MULTI = {
    connections: {},
    repositories: {
      ...CATALOG.repositories,
      docs: {
        url: "https://git.example/acme/docs.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
      tools: {
        url: "https://git.example/acme/tools.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
  } satisfies SessionCatalog;

  const APPROVAL: PushPolicyApproval = {
    releaseId: "019a0000-0000-7000-8000-0000000000d1",
    source: "release",
    settingsRevision: null,
  };

  function pushing(
    attached: string[] | null,
    own: string | null = "sample-app",
    released = ["sample-app", "docs", "tools"],
    // The real store fills it whenever the session has a release.
    policyApproval: PushPolicyApproval | null = APPROVAL,
    pinned: PushSourceResult = {
      status: "ready",
      revision: 3,
      gitCommit: "a".repeat(40),
    },
    pushAttached: PushAttached = "allow",
    state: { stopped?: boolean; agentDeleted?: boolean } = {},
  ) {
    const created: CreatePushRequestInput[] = [];
    const refusals: PushRefusalRecord[] = [];
    const github = {
      repositories: released,
      features: GITHUB_FEATURES_NONE,
      actions_allow: [],
    };
    const push = createPushRequestService({
      authorization: createAuthorizationPolicy(),
      store: {
        replayCreate: async () => null,
        findSession: async () => ({
          ...state,
          repositoryId: own,
          attached,
          github,
          policySource: policyApproval?.source ?? "release",
          repositoryCeiling: {
            repository_ids: ["sample-app", "docs", "tools"],
            github_app_repositories: "listed",
          },
          githubEnabled: true,
          push: pushDecisionOf({ settings: github, pushAttached }),
          policyApproval,
          policyFields: { policy_source: "release" },
        }),
        recordRefusal: async (input: PushRefusalRecord) => {
          refusals.push(input);
          return "receipt-1";
        },
        create: async (input: CreatePushRequestInput) => {
          created.push(input);
          return { outcome: "written", request: {} as PushRequest };
        },
      } as unknown as PushRequestStore,
      catalog: MULTI,
      intents: {} as never,
      source: {
        readPushSource: async () => pinned,
        readPushSourceAt: async () => pinned,
      },
    });
    const actor = {
      caller: testCaller(WORKSPACE),
      principal: {
        kind: "api_key",
        id: WORKSPACE,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:write"],
      } as Principal,
      ownerId: WORKSPACE,
    };
    const to = (repository_id?: string) =>
      push
        .create(actor, SESSION, {
          idempotencyKey: `k-${repository_id}`,
          body: repository_id === undefined ? {} : { repository_id },
        })
        .then(
          () => null,
          (caught: unknown) => caught,
        );
    return { to, created, refusals };
  }

  test("is refused for a repository the release lists but the session did not attach", async () => {
    const { to, created, refusals } = pushing(["docs"]);
    const error = await to("tools");
    expect(error).toBeInstanceOf(SessionServiceError);
    expect((error as SessionServiceError).details).toEqual({
      refusal: "repository_not_allowed",
      receipt_id: "receipt-1",
    });
    expect(refusals.at(-1)?.result).toMatchObject({ repository_id: "tools" });
    expect(await to("docs")).toBeNull();
    expect(created.map((input) => input.repositoryId)).toEqual(["docs"]);
  });

  test("a push of a deleted agent's session is refused for the deletion, not for the stop it left", async () => {
    const { to, created, refusals } = pushing(
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { stopped: true, agentDeleted: true },
    );
    expect(await to()).toMatchObject({
      code: "GITHUB_REFUSED",
      message: AGENT_DELETED_REFUSAL,
      details: { refusal: "github_refused", reason_code: "agent_deleted" },
    });
    expect(refusals.at(-1)?.result).toMatchObject({
      reason_code: "agent_deleted",
    });
    expect(created).toEqual([]);
  });

  test("a checkpoint whose worker found wrongly attributed commits is refused", async () => {
    const mismatches = [
      { commit: "b".repeat(40), problems: ["author" as const] },
    ];
    const { to, created, refusals } = pushing(
      null,
      "sample-app",
      undefined,
      undefined,
      {
        status: "ready",
        revision: 3,
        gitCommit: "a".repeat(40),
        mismatches,
      },
    );
    const error = (await to()) as SessionServiceError;
    expect(error).toBeInstanceOf(SessionServiceError);
    expect(error.details).toEqual({
      refusal: "attribution_mismatch",
      receipt_id: "receipt-1",
      mismatches,
    });
    expect(refusals.at(-1)).toMatchObject({
      operation: "request_push",
      refusal: "attribution_mismatch",
      result: {
        verdict: "refuse",
        refusal: "attribution_mismatch",
        mismatches,
      },
    });
    expect(created).toEqual([]);
  });

  test("a checkpoint whose commit is the working-tree snapshot is refused as uncommitted changes", async () => {
    const snapshot = "c".repeat(40);
    const { to, created, refusals } = pushing(
      null,
      "sample-app",
      undefined,
      undefined,
      {
        status: "ready",
        revision: 4,
        gitCommit: snapshot,
        mismatches: [{ commit: snapshot, problems: [] }],
      },
    );
    const error = (await to()) as SessionServiceError;
    expect(error).toBeInstanceOf(SessionServiceError);
    expect(error.details).toEqual({
      refusal: "uncommitted_changes",
      receipt_id: "receipt-1",
    });
    expect(refusals.at(-1)).toMatchObject({
      operation: "request_push",
      refusal: "uncommitted_changes",
      result: { verdict: "refuse", refusal: "uncommitted_changes" },
    });
    expect(created).toEqual([]);
  });

  test("an empty mismatch for a commit other than the pinned one is not the snapshot signal", async () => {
    const { to, created } = pushing(null, "sample-app", undefined, undefined, {
      status: "ready",
      revision: 4,
      gitCommit: "a".repeat(40),
      mismatches: [{ commit: "c".repeat(40), problems: [] }],
    });
    const error = (await to()) as SessionServiceError;
    expect((error.details as { refusal: string }).refusal).toBe(
      "attribution_mismatch",
    );
    expect(created).toEqual([]);
  });

  test("a checkpoint from a worker that checked nothing passes here (the push checks it)", async () => {
    const { to, created } = pushing(null);
    expect(await to()).toBeNull();
    expect(created).toHaveLength(1);
  });

  test("push_attached allow approves every repository by policy", async () => {
    const approval: PushPolicyApproval = {
      releaseId: "019a0000-0000-7000-8000-0000000000d1",
      source: "release",
      settingsRevision: null,
    };
    const { to, created } = pushing(
      ["docs"],
      "sample-app",
      undefined,
      approval,
      undefined,
      "allow",
    );
    expect(await to()).toBeNull();
    expect(await to("sample-app")).toBeNull();
    expect(await to("docs")).toBeNull();
    expect(
      created.map((input) => [input.repositoryId, input.policyApproval]),
    ).toEqual([
      ["sample-app", approval],
      ["sample-app", approval],
      ["docs", approval],
    ]);
    expect(created[0]?.policyFields).toEqual({ policy_source: "release" });
  });

  test("an agent's settings approve the same way, carrying the settings revision", async () => {
    const approval: PushPolicyApproval = {
      releaseId: "019a0000-0000-7000-8000-0000000000d1",
      source: "agent",
      settingsRevision: 4,
    };
    const { to, created } = pushing(
      ["docs"],
      "sample-app",
      undefined,
      approval,
      undefined,
      "allow",
    );
    expect(await to()).toBeNull();
    expect(await to("docs")).toBeNull();
    expect(
      created.map((input) => [input.repositoryId, input.policyApproval]),
    ).toEqual([
      ["sample-app", approval],
      ["docs", approval],
    ]);
  });

  describe("push_attached decides alone: nobody is asked", () => {
    const own: PushPolicyApproval = {
      releaseId: "019a0000-0000-7000-8000-0000000000d1",
      source: "agent",
      settingsRevision: 4,
    };

    test("a session with no release to approve by refuses instead of waiting for a person", async () => {
      const { to, created, refusals } = pushing(
        ["docs"],
        "sample-app",
        undefined,
        null,
        undefined,
        "allow",
      );
      for (const repository of ["docs", "sample-app"]) {
        const error = (await to(repository)) as SessionServiceError;
        expect(error).toBeInstanceOf(SessionServiceError);
        expect(error.details).toMatchObject({
          refusal: "repository_not_allowed",
        });
      }
      expect(refusals).toHaveLength(2);
      expect(created).toEqual([]);
    });

    test("deny refuses every repository as repository_not_allowed and records the refusal", async () => {
      const { to, created, refusals } = pushing(
        ["docs"],
        "sample-app",
        undefined,
        own,
        undefined,
        "deny",
      );
      const error = (await to("docs")) as SessionServiceError;
      expect(error).toBeInstanceOf(SessionServiceError);
      expect(error.details).toEqual({
        refusal: "repository_not_allowed",
        receipt_id: "receipt-1",
      });
      expect(refusals.at(-1)?.result).toMatchObject({
        repository_id: "docs",
        refusal: "repository_not_allowed",
      });
      expect(created).toEqual([]);
      expect(await to("sample-app")).toBeInstanceOf(SessionServiceError);
      expect(created).toEqual([]);
    });

    test("with no repository of its own, deny refuses an attached one", async () => {
      const { to, created } = pushing(
        ["docs"],
        null,
        undefined,
        null,
        undefined,
        "deny",
      );
      expect(await to("docs")).toBeInstanceOf(SessionServiceError);
      expect(created).toEqual([]);
    });
  });

  test("without an attached list, every repository the release lists", async () => {
    const { to, created } = pushing(null);
    expect(await to("tools")).toBeNull();
    expect(created.map((input) => input.repositoryId)).toEqual(["tools"]);
  });

  test("from a session without a repository: an attached one in the release's list, never by omission", async () => {
    const { to, created, refusals } = pushing(["docs", "tools"], null, [
      "docs",
    ]);
    expect(await to("docs")).toBeNull();
    expect(created.map((input) => input.repositoryId)).toEqual(["docs"]);

    // Attached, but off the release's list.
    const outside = await to("tools");
    expect((outside as SessionServiceError).details).toEqual({
      refusal: "repository_not_allowed",
      receipt_id: "receipt-1",
    });
    expect(refusals.at(-1)?.result).toMatchObject({
      verdict: "refuse",
      repository_id: "tools",
    });

    const omitted = await to();
    expect((omitted as SessionServiceError).details).toEqual({
      refusal: "no_repository",
      receipt_id: "receipt-1",
    });
    expect(refusals.at(-1)?.result).toMatchObject({ repository_id: null });
    expect(created).toHaveLength(1);
  });
});

describe("a push request is approved by policy or refused", () => {
  const RELEASE = "019a0000-0000-7000-8000-0000000000d1";

  function creating(releaseId: string | null) {
    const created: CreatePushRequestInput[] = [];
    const push = createPushRequestService({
      authorization: createAuthorizationPolicy(),
      store: {
        replayCreate: async () => null,
        recordRefusal: async () => "receipt-1",
        findSession: async () => ({
          repositoryId: "sample-app",
          push: releaseId === null ? "deny" : "allow",
          policyApproval:
            releaseId === null
              ? null
              : { releaseId, source: "release", settingsRevision: null },
          policyFields: {},
        }),
        create: async (input: CreatePushRequestInput) => {
          created.push(input);
          const approved = input.policyApproval !== null;
          const resolution = {
            resolved_by:
              input.policyApproval === null
                ? null
                : {
                    kind: "policy" as const,
                    agent_release_id: input.policyApproval.releaseId,
                  },
            resolved_at: approved ? "2026-10-30T00:00:00.000Z" : null,
            resolution_reason: null,
            resolution_receipt_id: approved
              ? "019a0000-0000-7000-8000-0000000000e2"
              : null,
          };
          const request: PushRequest = {
            id: PUSH,
            session_id: input.sessionId,
            repository_id: input.repositoryId,
            checkpoint_revision: input.checkpointRevision,
            git_commit: input.gitCommit,
            target_branch: `agent/${input.sessionId}`,
            state: approved ? "approved" : "requested",
            requested_by: input.actor,
            requested_at: "2026-10-30T00:00:00.000Z",
            ...resolution,
            request_receipt_id: "019a0000-0000-7000-8000-0000000000e1",
            finished_at: null,
            push_receipt_id: null,
            push_error: null,
            origin: "direct" as const,
            flow: "legacy" as const,
            pr_state: null,
            pr_error: null,
            pr_number: null,
            pr_url: null,
          };
          return { outcome: "written", request };
        },
      } as unknown as PushRequestStore,
      catalog: CATALOG,
      intents: {} as never,
      source: {
        readPushSourceAt: async () => ({ status: "none" }),
        readPushSource: async () => ({
          status: "ready",
          revision: 3,
          gitCommit: "a".repeat(40),
        }),
      },
    });
    const actor = {
      caller: testCaller(WORKSPACE),
      principal: {
        kind: "api_key",
        id: WORKSPACE,
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:write"],
      } as Principal,
      ownerId: WORKSPACE,
    };
    return { push, actor, created };
  }

  test("creates a request already approved by the release's policy", async () => {
    const { push, actor, created } = creating(RELEASE);
    const request = await push.create(actor, SESSION, { idempotencyKey: "k" });
    expect(created[0]?.policyApproval?.releaseId).toBe(RELEASE);
    expect(request).toMatchObject({
      state: "approved",
      resolved_by: { kind: "policy", agent_release_id: RELEASE },
    });
  });

  test("a session the policy does not allow creates nothing: no request waits for a person", async () => {
    const { push, actor, created } = creating(null);
    const error = await push
      .create(actor, SESSION, { idempotencyKey: "k" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SessionServiceError);
    expect((error as SessionServiceError).details).toMatchObject({
      refusal: "repository_not_allowed",
    });
    expect(created).toEqual([]);
  });

  test("an omitted checkpoint_revision pins the latest one; a named one is read at that revision", async () => {
    const { push, actor, created } = creating(RELEASE);
    await push.create(actor, SESSION, { idempotencyKey: "latest", body: {} });
    expect(created).toMatchObject([{ checkpointRevision: 3 }]);
    // The stub's readPushSourceAt has no checkpoint, so only a named
    // revision reaches it.
    const named = await push
      .create(actor, SESSION, {
        idempotencyKey: "named",
        body: { checkpoint_revision: 2 },
      })
      .catch((caught: unknown) => caught);
    expect(named).toBeInstanceOf(SessionServiceError);
    expect((named as SessionServiceError).code).toBe("PUSH_SOURCE_MISSING");
    expect(created).toHaveLength(1);
  });
});
