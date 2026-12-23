import { describe, expect, test } from "bun:test";
import type { PushRequest } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import type { AuthorizationPolicy } from "../access-control/policy.ts";
import type { SessionCatalog } from "../catalog/catalog.ts";
import { createPushRequestService } from "./change-request/push-request-service.ts";
import { createGitHubMcpServer } from "./github/github-mcp-server.ts";
import type { PushRequestStore } from "./ports/push-requests.ts";
import { refusalFromServiceError } from "./refusal.ts";
import type { GitHubMcpServices } from "./tools/handler.ts";
import { sessionBoundAuthorization } from "./tools/session-bound.ts";

const err = (code: string, details: unknown = null) =>
  new SessionServiceError(
    code as never,
    "text a model could read",
    undefined,
    details,
  );

describe("refusalFromServiceError, in the order of catalog 5.7", () => {
  test("1. the service's refusal the tool lists wins, with its table row", () => {
    expect(
      refusalFromServiceError(
        "request_push",
        err("PUSH_REQUEST_OPEN", { refusal: "request_open", receipt_id: "r" }),
      ),
    ).toEqual({
      code: "request_open",
      by: "platform",
      retryable: true,
      details: { receipt_id: "r" },
    });
  });

  test("1b. a push refused for a commit's attribution keeps its code and the commits to repair", () => {
    const mismatches = [{ commit: "a".repeat(40), problems: ["author"] }];
    expect(
      refusalFromServiceError(
        "request_push",
        err("FORBIDDEN", {
          refusal: "attribution_mismatch",
          receipt_id: "r",
          mismatches,
        }),
      ),
    ).toEqual({
      code: "attribution_mismatch",
      by: "platform",
      retryable: false,
      details: { receipt_id: "r", mismatches },
    });
  });

  test("2. else details.reason_code, when the tool lists it", () => {
    expect(
      refusalFromServiceError(
        "attach_repository",
        err("GITHUB_REFUSED", { reason_code: "repository_not_allowed" }),
      ),
    ).toEqual({
      code: "repository_not_allowed",
      by: "policy",
      retryable: false,
      details: { reason_code: "repository_not_allowed" },
    });
    // The pull request's forge failure is GitHub's and can be tried again.
    expect(
      refusalFromServiceError(
        "open_pull_request",
        err("BACKEND_UNAVAILABLE", { refusal: "forge_failed" }),
      ),
    ).toMatchObject({ code: "forge_failed", by: "github", retryable: true });
  });

  test("3. else the service code in lower case", () => {
    expect(
      refusalFromServiceError(
        "dispatch_workflow",
        err("GITHUB_REFUSED", { reason_code: "workflow_not_allowed" }),
      ),
    ).toEqual({
      code: "github_refused",
      by: "github",
      retryable: false,
      details: { reason_code: "workflow_not_allowed" },
    });
    expect(
      refusalFromServiceError("dispatch_workflow", err("BACKEND_UNAVAILABLE")),
    ).toEqual({ code: "backend_unavailable", by: "github", retryable: true });
    expect(
      refusalFromServiceError("dispatch_workflow", err("SESSION_STOPPED")),
    ).toEqual({ code: "session_stopped", by: "platform", retryable: false });
  });

  test("a refusal never carries the service's message", () => {
    const refusal = refusalFromServiceError(
      "request_push",
      err("PUSH_SOURCE_MISSING", { refusal: "no_checkpoint" }),
    );
    expect(JSON.stringify(refusal)).not.toContain("text a model could read");
    expect(refusal).not.toHaveProperty("message");
  });
});

describe("a person's reason survives the tool answer", () => {
  const SESSION = "11111111-1111-4111-8111-111111111111";
  const PUSH = "22222222-2222-4222-8222-222222222222";
  const COMMIT = "a".repeat(40);
  const CATALOG = {
    connections: {},
    repositories: {},
  } satisfies SessionCatalog;

  function row(overrides: Partial<PushRequest>): PushRequest {
    return {
      id: PUSH,
      session_id: SESSION,
      repository_id: "app",
      checkpoint_revision: 1,
      git_commit: COMMIT,
      target_branch: "agent/x",
      state: "requested",
      requested_by: {
        principal: { kind: "user", id: "u" },
        actor_user_id: null,
        agent_id: null,
      },
      requested_at: "2026-11-05T00:00:00.000Z",
      resolved_by: null,
      resolved_at: null,
      resolution_reason: null,
      request_receipt_id: "66666666-6666-4666-8666-666666666666",
      resolution_receipt_id: null,
      finished_at: null,
      push_receipt_id: null,
      ...overrides,
    } as PushRequest;
  }

  /**
   * The push request service over a store holding one request, rejected by a
   * person before push approval was removed.
   */
  function world(resolution_reason: string | null) {
    const stored = row({ state: "rejected", resolution_reason });
    const store = { get: async () => stored } as unknown as PushRequestStore;
    const pushesWith = (authorization: AuthorizationPolicy) =>
      createPushRequestService({
        authorization,
        store,
        catalog: CATALOG,
        intents: {} as never,
        source: {
          readPushSource: async () => ({ status: "none" }),
          readPushSourceAt: async () => ({ status: "none" }),
        },
      });
    // The MCP side runs under the session-bound authorization, as in production.
    const services = (
      authorization: AuthorizationPolicy,
    ): GitHubMcpServices => ({
      pushRequests: pushesWith(authorization),
      pullRequests: {
        // `open_pull_request` goes through the schedule; this fake refuses it
        // the way the open path does.
        schedule(actor, sessionId, ref, input) {
          return this.open(
            actor,
            sessionId,
            ref.pushRequestId as string,
            input,
          );
        },
        open: async () => {
          throw new SessionServiceError("PUSH_NOT_PUSHED", "x", undefined, {
            refusal: "not_pushed",
            receipt_id: "receipt-pr",
            push_request_state: stored.state,
          });
        },
        read: async () => {
          throw new Error("not used");
        },
        update: async () => {
          throw new Error("not used");
        },
        comment: async () => {
          throw new Error("not used");
        },
        setState: async () => {
          throw new Error("not used");
        },
        merge: async () => {
          throw new Error("not used");
        },
      },
      githubWork: {} as never,
      attachments: {} as never,
    });
    const handle = createGitHubMcpServer({
      store: {
        sessionState: async () => ({
          ownerId: "owner-a",
          agentId: "agent-1",
          releaseId: "release-1",
          source: "release",
          github: {
            repositories: ["app"],
            features: {
              workflows: false,
              actions: false,
              checks: false,
              issues: false,
              review: false,
            },
            actions_allow: [],
          },
          enabled: true,
          actor: stored.requested_by,
          readsOnly: false,
          requesterRefusal: null,
          turnId: null,
        }),
        recordRequesterRefusal: async () => {},
        runningTurn: async () => null,
        recordToolCall: async () => ({
          outcome: "recorded",
          receiptId: "receipt-call",
        }),
        spendApproval: async () => ({ kind: "not_needed" }),
      },
      authorization: sessionBoundAuthorization("unused"),
      services,
    });
    return handle;
  }

  const openPullRequest = async (handle: ReturnType<typeof world>) => {
    const answer = (await handle(
      { sessionId: SESSION, attemptId: "att_1" },
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "open_pull_request",
          arguments: { push_request_id: PUSH },
        },
      },
      "req-1",
    )) as unknown as { result: { structuredContent: unknown } };
    return answer.result.structuredContent;
  };

  test("the web's reason comes back word for word under by: person", async () => {
    const words = "Not this way.\nUse the `v2` API — 한국어 <b>그대로</b>";
    const handle = world(words);
    expect(await openPullRequest(handle)).toMatchObject({
      ok: false,
      refusal: {
        code: "push_rejected",
        by: "person",
        retryable: false,
        details: { push_request_id: PUSH, reason: words },
      },
    });
  });

  test("a rejection with no reason (a Slack button) carries none either", async () => {
    const handle = world(null);
    const answer = (await openPullRequest(handle)) as {
      refusal: { code: string; by: string; details: Record<string, unknown> };
    };
    expect(answer.refusal).toMatchObject({
      code: "push_rejected",
      by: "person",
    });
    expect(answer.refusal.details).not.toHaveProperty("reason");
  });
});
