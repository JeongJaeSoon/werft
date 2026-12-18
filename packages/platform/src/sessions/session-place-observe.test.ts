import { describe, expect, test } from "bun:test";
import type { AuthorizationPolicy } from "../access-control/policy.ts";
import { testCatalog } from "../testing/catalog-fakes.ts";
import type { SessionPlaceObserver } from "./ports/session-place-observer.ts";
import { createSessionService } from "./session-service.ts";

const OWNER = "019a0000-0000-7000-8000-0000000000f1";
const SESSION = "019a0000-0000-7000-8000-00000000e0a1";
const AGENT = "019a0000-0000-7000-8000-00000000b0a1";
const CONVERSATION = "019a0000-0000-7000-8000-0000000000c1";

const caller = (surface: "web" | "api" | "slack") =>
  ({
    ownerId: OWNER,
    subject: {
      principal: {
        kind: "api_key",
        id: OWNER,
        owner_id: OWNER,
        workspace_id: OWNER,
        scopes: [],
      },
      surface: { kind: surface },
    },
    requestId: "req-1",
  }) as never;

function setup(options: { deny?: boolean; failAsk?: boolean } = {}) {
  const steps: unknown[] = [];
  const authorization: AuthorizationPolicy = {
    async authorize() {
      return (
        options.deny
          ? { outcome: "deny", reason_code: "not_permitted" }
          : { outcome: "allow" }
      ) as never;
    },
  };
  const place: SessionPlaceObserver = {
    async observe(of, input) {
      // Answers a tick later: a caller that does not wait for it queues first.
      await new Promise((resolve) => setTimeout(resolve, 0));
      steps.push({ observe: "sessionId" in of ? of.sessionId : of, ...input });
      if (options.failAsk) throw new Error("slack down");
    },
  };
  const service = createSessionService({
    authorization,
    catalog: testCatalog({ repositories: {} }),
    reader: { getSession: async () => null } as never,
    limits: {
      storageLimitBytes: 1e9,
      sessionCostLimitUsd: 100,
      sessionTokenLimit: null,
    },
    releases: {
      async resolveRelease(_workspaceId: string, releaseId: string) {
        return {
          id: releaseId,
          agent_id: AGENT,
          approved_at: "2026-01-01T00:00:00.000Z",
          connection_id: "test-connection",
          repository_id: null,
          effective_tools: { tools: [], mcp: [] },
          runtime_config_snapshot: {},
          policy_pins: {},
        };
      },
      activeReleaseOf: async (_workspaceId: string, releaseId: string) =>
        releaseId,
      notRunnableReason: async () => null,
      agentGitHubSettings: async () => null,
      repositoryCeiling: async () => null,
    } as never,
    controls: {
      async decideRecoveryAtomic(input: { decision: { decision: string } }) {
        steps.push({ decided: input.decision.decision });
        return { outcome: "accepted", response: {} };
      },
    } as never,
    place,
    inputs: {
      async acceptInputAtomic(input) {
        steps.push({ started: input.parentConversationId ?? null });
        return {
          outcome: "accepted",
          response: {
            session_id: SESSION,
            turn_id: "1",
            receipt_id: "019a0000-0000-7000-8000-00000000c0a1",
            receipt_status: "accepted",
            status: "queued",
          },
        };
      },
      async appendInputAtomic(input) {
        steps.push({ queued: input.sessionId });
        return {
          outcome: "accepted",
          response: {
            turn_id: "4",
            receipt_id: "019a0000-0000-7000-8000-00000000c0a1",
            receipt_status: "accepted",
          },
        };
      },
    },
  });
  return { service, steps };
}

const message = { message: "go on", mode: "enqueue" as const };

describe("a turn queued on a session asks Slack again about its channels first", () => {
  test("a message from the web or an API key asks about every channel, before its turn is queued", async () => {
    for (const surface of ["web", "api"] as const) {
      const { service, steps } = setup();
      await service.appendMessage(caller(surface), SESSION, {
        idempotencyKey: "k-1",
        body: message,
      });
      expect(steps).toEqual([
        { observe: SESSION, asked: [], staleOnly: false },
        { queued: SESSION },
      ]);
    }
  });

  test("a Slack input names the channel its own decision asked about, so it is not asked twice", async () => {
    const { service, steps } = setup();
    await service.appendMessage(caller("slack"), SESSION, {
      idempotencyKey: "k-1",
      body: message,
      placeObserved: ["C0SHARED"],
    });
    expect(steps[0]).toEqual({
      observe: SESSION,
      asked: ["C0SHARED"],
      staleOnly: false,
    });
  });

  test("going on from a lost turn, and a push decision's follow-up, ask too", async () => {
    const lost = setup();
    await lost.service.continueTurn(caller("web"), SESSION, { turnId: 3 });
    const push = setup();
    await push.service.queuePushFollowUp(OWNER, SESSION, {
      idempotencyKey: "push-1",
      message: "approved",
      pushRequestId: "019a0000-0000-7000-8000-00000000d0a1",
      decision: "approve",
    });
    for (const { steps } of [lost, push]) {
      expect(steps).toEqual([
        { observe: SESSION, asked: [], staleOnly: false },
        { queued: SESSION },
      ]);
    }
  });

  test("a fresh start of a recovering session asks before its turn is queued again; giving it up asks nothing", async () => {
    const fresh = setup();
    await fresh.service.decideRecovery(caller("api"), SESSION, {
      idempotencyKey: "k-1",
      body: { decision: "start_fresh" } as never,
    });
    expect(fresh.steps).toEqual([
      { observe: SESSION, asked: [], staleOnly: false },
      { decided: "start_fresh" },
    ]);
    const abandon = setup();
    await abandon.service.decideRecovery(caller("api"), SESSION, {
      idempotencyKey: "k-1",
      body: { decision: "abandon" } as never,
    });
    expect(abandon.steps).toEqual([{ decided: "abandon" }]);
  });

  test("[Continue in a new context] on a Slack notice asks before the turn is queued again", async () => {
    const { service, steps } = setup();
    await service.startFreshTurn(caller("slack"), SESSION, { turnId: 3 });
    expect(steps).toEqual([
      { observe: SESSION, asked: [], staleOnly: false },
      { decided: "start_fresh" },
    ]);
  });

  test("a session made under a conversation, as a task the agent spawns, asks about the conversation's channel before its first turn is queued", async () => {
    const start = {
      idempotencyKey: "k-1",
      body: { agent_release_id: "rel-1", message: "hello" },
    };
    const spawned = setup();
    await spawned.service.createSession(caller("api"), {
      ...start,
      parentConversationId: CONVERSATION,
    } as never);
    expect(spawned.steps).toEqual([
      {
        observe: { agentId: AGENT, parentConversationId: CONVERSATION },
        asked: [],
        staleOnly: false,
      },
      { started: CONVERSATION },
    ]);
    // A Slack mention's own decision asked about its channel already.
    const mentioned = setup();
    await mentioned.service.createSession(caller("slack"), {
      ...start,
      parentConversationId: CONVERSATION,
      placeObserved: ["C0SHARED"],
    } as never);
    expect(mentioned.steps[0]).toMatchObject({ asked: ["C0SHARED"] });
    // Without a conversation there is no channel yet to ask about.
    const plain = setup();
    await plain.service.createSession(caller("api"), start as never);
    expect(plain.steps).toEqual([{ started: null }]);
  });

  test("Slack not answering refuses no input: the turn is queued, and its MCP calls are judged on what the binding now says", async () => {
    const { service, steps } = setup({ failAsk: true });
    const response = await service.appendMessage(caller("web"), SESSION, {
      idempotencyKey: "k-1",
      body: message,
    });
    expect(response.turn_id).toBe("4");
    expect(steps).toHaveLength(2);
  });

  test("a caller refused the session asks Slack nothing", async () => {
    const { service, steps } = setup({ deny: true });
    await service
      .appendMessage(caller("web"), SESSION, {
        idempotencyKey: "k-1",
        body: message,
      })
      .catch(() => undefined);
    expect(steps).toEqual([]);
  });
});
