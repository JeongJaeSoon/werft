import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_TURN_LEASE_MS,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationRuntimeTokensSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  type Principal,
  revokeConversationRuntimeTokenResponseSchema,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type ConversationRuntimeRevokeAudit,
  type ConversationTurnQueue,
  callerFor,
  createAuthorizationPolicy,
  createConversationRuntimeEnrollment,
  createMemoryConversationRuntimeTokenStore,
  createMemoryConversationTurnQueue,
  hashToken,
} from "@werft-ai/platform";
import {
  createConversationRuntimeTokensAdmin,
  operatorRuntimeTokenRequests,
} from "./conversation-runtime-tokens-admin.ts";

const WORKSPACE = crypto.randomUUID();
const NOW = new Date("2026-12-16T09:00:00.000Z");

const principal = (role: "admin" | "member"): Principal => ({
  kind: "user",
  id: crypto.randomUUID(),
  workspace_id: WORKSPACE,
  role,
  scopes: [...scopesForRole(role)],
});
const signedIn = (role: "admin" | "member" = "admin") =>
  callerFor(principal(role), { kind: "web" }, crypto.randomUUID());
// The admin's own key, with every scope the admin has.
const apiKey = () =>
  callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      workspace_id: WORKSPACE,
      scopes: [...scopesForRole("admin")],
    } as Principal,
    { kind: "api" },
    crypto.randomUUID(),
  );

function harness() {
  const lines: { message: string; fields: unknown }[] = [];
  const logger = {
    info: (message: string, fields?: unknown) =>
      void lines.push({ message, fields }),
    warn: (message: string, fields?: unknown) =>
      void lines.push({ message, fields }),
  };
  const queue: ConversationTurnQueue = createMemoryConversationTurnQueue();
  const audits: ConversationRuntimeRevokeAudit[] = [];
  const store = createMemoryConversationRuntimeTokenStore({ queue });
  // The memory store keeps no receipts: what it was handed stands for them.
  const tokens: typeof store = {
    ...store,
    revoke: (input) => {
      if (input.audit !== undefined) audits.push(input.audit);
      return store.revoke(input);
    },
    remove: (input) => {
      audits.push(input.audit);
      return store.remove(input);
    },
  };
  const enrollment = createConversationRuntimeEnrollment({
    tokens,
    logger,
    now: () => NOW,
  });
  const state = {
    runtimes: 1,
    reportedAt: null as Date | null,
    agents: [{ id: crypto.randomUUID(), name: "Helper" }],
    askedFor: [] as string[],
  };
  const deps = {
    live: async () => ({ runtimes: state.runtimes }),
    lastReport: async () =>
      state.reportedAt === null ? null : { reportedAt: state.reportedAt },
    answeringAgents: async (workspaceId: string) => {
      state.askedFor.push(workspaceId);
      return state.agents;
    },
    now: () => NOW,
    authorization: createAuthorizationPolicy({
      agents: { agentOf: async () => null, isAdmin: async () => false },
      decisions: { record: async () => {} },
    }),
    tokens,
    enrollment,
    held: () => queue.heldByToken(),
  };
  async function enrolled(seat: string) {
    const runtimeId = crypto.randomUUID();
    const given = await enrollment.enroll({
      proof: { kind: "socket" },
      runtimeId,
      seat,
    });
    if (given === null) throw new Error("not enrolled");
    return { ...given, runtimeId };
  }
  /** Queues a turn and leases it under the token. */
  async function hold(runtime: {
    tokenId: string;
    seat: string;
    runtimeId: string;
  }) {
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    await queue.enqueue(
      {
        turn_id: turnId,
        scope: {
          workspace_id: crypto.randomUUID(),
          agent_id: crypto.randomUUID(),
          conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
          topic_id: conversationTopicIdSchema.parse(crypto.randomUUID()),
        },
        model: "claude-haiku-5",
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "egress_token", token: ["wec", "one-call"].join("_") },
        },
        call: { max_tokens: 1_024 },
        input: { id: crypto.randomUUID(), text: "hello" },
        fresh_input: { id: crypto.randomUUID(), text: "hello" },
      },
      {
        inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
        attempt: 1,
        priorityClass: "called",
        requester: { kind: "user", id: "U0ADMIN" },
        takeBy: new Date(NOW.getTime() + 30_000),
        now: NOW,
      },
    );
    await queue.lease({
      runtimeId: conversationRuntimeIdSchema.parse(runtime.runtimeId),
      now: NOW,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      token: { id: runtime.tokenId, seat: runtime.seat, origin: "enrolled" },
    });
    return turnId;
  }
  return {
    admin: createConversationRuntimeTokensAdmin(deps),
    operator: operatorRuntimeTokenRequests(deps),
    tokens,
    queue,
    audits,
    lines,
    enrolled,
    hold,
    state,
  };
}

const refusalOf = (thrown: unknown) => {
  const error = thrown as { code?: string; details?: unknown };
  return { code: error.code, details: error.details ?? null };
};

describe("the agents nobody can answer for", () => {
  const ago = (ms: number) => new Date(NOW.getTime() - ms);
  const listed = async (h: ReturnType<typeof harness>) =>
    conversationRuntimeTokensSchema.parse(await h.admin.list(signedIn()))
      .unanswered;

  test("are told once no server has been there for two minutes, and no longer when one is back", async () => {
    const h = harness();
    h.state.runtimes = 0;
    h.state.reportedAt = ago(119_999);
    expect(await listed(h)).toBeUndefined();

    h.state.reportedAt = ago(120_000);
    expect(await listed(h)).toEqual({
      since: ago(120_000).toISOString(),
      agents: h.state.agents,
    });
    expect(h.state.askedFor).toEqual([WORKSPACE]);

    h.state.runtimes = 1;
    expect(await listed(h)).toBeUndefined();
  });

  test("carry no time when no server ever asked, and are left out when none is on", async () => {
    const h = harness();
    h.state.runtimes = 0;
    expect(await listed(h)).toEqual({ since: null, agents: h.state.agents });
    h.state.agents = [];
    expect(await listed(h)).toBeUndefined();
  });
});

describe("the admins' runtime tokens", () => {
  test("are listed with the turns each holds, never a token's text or hash", async () => {
    const h = harness();
    const runtime = await h.enrolled("werft-conversation-runtime-0");
    await h.hold(runtime);

    const listed = conversationRuntimeTokensSchema.parse(
      await h.admin.list(signedIn()),
    );

    expect(listed.tokens).toEqual([
      {
        id: runtime.tokenId,
        seat: "werft-conversation-runtime-0",
        origin: "enrolled",
        enrolled_via: "socket",
        pod_uid: null,
        runtime_id: runtime.runtimeId,
        created_at: NOW.toISOString(),
        first_used_at: null,
        turns_at_once: null,
        reported_at: null,
        revoked_at: null,
        revoke_reason: null,
        held_turns: 1,
        responding: true,
      },
    ]);
    const written = JSON.stringify(listed);
    expect(written.includes(runtime.token)).toBe(false);
    expect(
      written.includes(Buffer.from(hashToken(runtime.token)).toString("hex")),
    ).toBe(false);
  });

  test("say a server that holds no turn and never asked is not responding", async () => {
    const h = harness();
    await h.enrolled("werft-conversation-runtime-0");

    const listed = conversationRuntimeTokensSchema.parse(
      await h.admin.list(signedIn()),
    );

    expect(listed.tokens.map((token) => token.responding)).toEqual([false]);
  });

  test("are a signed-in admin's alone: a member and an admin's API key are refused, and nothing changes", async () => {
    const h = harness();
    const runtime = await h.enrolled("werft-conversation-runtime-0");
    await h.tokens.revoke({ id: runtime.tokenId, reason: "left", now: NOW });
    const live = await h.enrolled("werft-conversation-runtime-1");
    const before = await h.tokens.list();

    for (const caller of [signedIn("member"), apiKey()]) {
      for (const act of [
        () => h.admin.list(caller),
        () => h.admin.revoke(caller, live.tokenId),
        () => h.admin.remove(caller, runtime.tokenId),
      ]) {
        expect(refusalOf(await act().catch((error) => error)).code).toBe(
          "FORBIDDEN",
        );
      }
    }
    expect(await h.tokens.list()).toEqual(before);
    expect(h.audits).toEqual([]);
  });

  test("revoking one ends its turns and leaves a receipt in the admin's name, under the workspace they signed in to", async () => {
    const h = harness();
    const runtime = await h.enrolled("werft-conversation-runtime-0");
    const other = await h.enrolled("werft-conversation-runtime-1");
    const turnId = await h.hold(runtime);
    const kept = await h.hold(other);
    const admin = signedIn();

    const revoked = revokeConversationRuntimeTokenResponseSchema.parse(
      await h.admin.revoke(admin, runtime.tokenId),
    );

    expect(revoked.ended_turn_ids).toEqual([turnId]);
    expect(revoked.token).toMatchObject({
      id: runtime.tokenId,
      revoke_reason: "operator",
      revoked_at: NOW.toISOString(),
      held_turns: 0,
    });
    expect(h.audits).toEqual([
      {
        userId: admin.actor?.userId as string,
        workspaceId: WORKSPACE,
        receiptId: revoked.receipt_id,
        requestId: admin.requestId,
      },
    ]);
    expect(await h.queue.outcome(kept, NOW)).toBe("pending");
    // The record is the receipt: no log line stands in for it.
    expect(h.lines.filter((line) => line.message.includes("revoked"))).toEqual(
      [],
    );

    // Taken back already, and one that never was: both are no live token.
    for (const id of [runtime.tokenId, crypto.randomUUID()]) {
      expect(
        refusalOf(await h.admin.revoke(admin, id).catch((error) => error)),
      ).toEqual({ code: "NOT_FOUND", details: null });
    }
  });

  test("forgetting one takes a token taken back that holds no turn: a live one and one whose turn still runs are refused", async () => {
    const h = harness();
    const admin = signedIn();
    const live = await h.enrolled("werft-conversation-runtime-0");
    expect(
      refusalOf(await h.admin.remove(admin, live.tokenId).catch((e) => e)),
    ).toEqual({
      code: "REQUEST_STALE",
      details: { reason_code: "runtime_token_live" },
    });

    // An env token the environment stopped naming keeps its turn until the
    // lease runs out.
    const text = ["runtime", "bearer", crypto.randomUUID()].join("-");
    await h.tokens.adoptEnv([hashToken(text)], NOW);
    const env = await h.tokens.byHash(hashToken(text));
    if (env === null) throw new Error("the env token was not adopted");
    await h.hold({
      tokenId: env.id,
      seat: env.seat,
      runtimeId: crypto.randomUUID(),
    });
    await h.tokens.adoptEnv([], NOW);
    expect(
      refusalOf(await h.admin.remove(admin, env.id).catch((e) => e)),
    ).toEqual({
      code: "REQUEST_STALE",
      details: { reason_code: "runtime_token_holds_turns" },
    });
    expect(
      refusalOf(
        await h.admin.remove(admin, crypto.randomUUID()).catch((e) => e),
      ),
    ).toEqual({ code: "NOT_FOUND", details: null });
    expect((await h.tokens.list()).map((token) => token.id).sort()).toEqual(
      [live.tokenId, env.id].sort(),
    );

    await h.queue.endHeldByToken({ tokenId: env.id, now: NOW });
    const removed = await h.admin.remove(admin, env.id);
    expect(removed).toEqual({ receipt_id: h.audits.at(-1)?.receiptId ?? "" });
    expect(h.audits.at(-1)).toMatchObject({
      userId: admin.actor?.userId as string,
      workspaceId: WORKSPACE,
    });
    expect((await h.tokens.list()).map((token) => token.id)).toEqual([
      live.tokenId,
    ]);
  });
});

describe("the operator's errand at the API's own socket", () => {
  const ask = (
    h: ReturnType<typeof harness>,
    method: string,
    path: string,
    body?: unknown,
  ) =>
    h.operator(
      new Request(`http://conversation-turns${path}`, {
        method,
        ...(body === undefined
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
      }),
      path,
    );

  test("lists the tokens and revokes one, leaving a log line that names who ran it and no receipt", async () => {
    const h = harness();
    const runtime = await h.enrolled("3f2a9c1d7b44");
    const turnId = await h.hold(runtime);

    const listed = await ask(h, "GET", "/conversation-runtime-tokens");
    expect(listed.status).toBe(200);
    expect(
      conversationRuntimeTokensSchema.parse(await listed.json()).tokens,
    ).toMatchObject([{ id: runtime.tokenId, held_turns: 1 }]);

    const revoked = await ask(
      h,
      "POST",
      "/conversation-runtime-tokens/revoke",
      {
        id: runtime.tokenId,
        operator: { user: "root", host: "werft-api-0" },
      },
    );
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toMatchObject({
      outcome: "revoked",
      token: { id: runtime.tokenId, revoke_reason: "operator" },
      ended_turn_ids: [turnId],
    });
    expect(h.audits).toEqual([]);
    expect(
      h.lines.filter(
        (line) => line.message === "conversation_runtime.revoked_by_operator",
      ),
    ).toEqual([
      {
        message: "conversation_runtime.revoked_by_operator",
        fields: {
          runtime_token_id: runtime.tokenId,
          seat: "3f2a9c1d7b44",
          operator_user: "root",
          operator_host: "werft-api-0",
          ended_turn_ids: [turnId],
        },
      },
    ]);
  });

  test("answers anything else, and a revoke that names no one or no live token, with a refusal", async () => {
    const h = harness();
    const runtime = await h.enrolled("3f2a9c1d7b44");
    const operator = { user: "root", host: "werft-api-0" };
    const cases: [string, string, unknown, number, string][] = [
      ["POST", "/conversation-runtime-tokens", {}, 404, "invalid_request"],
      [
        "DELETE",
        "/conversation-runtime-tokens",
        undefined,
        404,
        "invalid_request",
      ],
      [
        "GET",
        "/conversation-runtime-tokens/revoke",
        undefined,
        404,
        "invalid_request",
      ],
      [
        "POST",
        "/conversation-runtime-tokens/enroll",
        {},
        404,
        "invalid_request",
      ],
      [
        "POST",
        "/conversation-runtime-tokens/revoke",
        { id: runtime.tokenId },
        400,
        "invalid_request",
      ],
      [
        "POST",
        "/conversation-runtime-tokens/revoke",
        { id: "nope", operator },
        400,
        "invalid_request",
      ],
      [
        "POST",
        "/conversation-runtime-tokens/revoke",
        { id: crypto.randomUUID(), operator },
        404,
        "not_found",
      ],
    ];
    for (const [method, path, body, status, outcome] of cases) {
      const answered = await ask(h, method, path, body);
      expect([path, method, answered.status, await answered.json()]).toEqual([
        path,
        method,
        status,
        { outcome },
      ]);
    }
    expect((await h.tokens.list())[0]?.revokedAt).toBeNull();
  });
});
