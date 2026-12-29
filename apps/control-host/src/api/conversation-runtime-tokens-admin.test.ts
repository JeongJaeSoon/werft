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
import { createConversationRuntimeTokensAdmin } from "./conversation-runtime-tokens-admin.ts";

const WORKSPACE = crypto.randomUUID();
const NOW = new Date("2026-12-16T09:00:00.000Z");

const principal = (role: "owner" | "member"): Principal => ({
  kind: "user",
  id: crypto.randomUUID(),
  workspace_id: WORKSPACE,
  role,
  scopes: [...scopesForRole(role)],
});
const signedIn = (role: "owner" | "member" = "owner") =>
  callerFor(principal(role), { kind: "web" }, crypto.randomUUID());
// The owner's own key, with every scope the owner has.
const apiKey = () =>
  callerFor(
    {
      kind: "api_key",
      id: crypto.randomUUID(),
      workspace_id: WORKSPACE,
      scopes: [...scopesForRole("owner")],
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
      agents: { agentOf: async () => null, relationTo: async () => null },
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
          auth: { kind: "egress_token", token: `wec_${crypto.randomUUID()}` },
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

describe("the owners' runtime tokens", () => {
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

  test("leave out only a server that left and holds no turn: every token that opens the api is listed and can be revoked", async () => {
    const h = harness();
    // None of these ever asked again; each enrolled after the one before it.
    const silent = await h.enrolled("werft-conversation-runtime-0");
    const holding = await h.enrolled("werft-conversation-runtime-1");
    const gone = await h.enrolled("werft-conversation-runtime-2");
    const latest = await h.enrolled("werft-conversation-runtime-3");
    await h.tokens.revoke({ id: holding.tokenId, reason: "left", now: NOW });
    await h.hold(holding);
    await h.tokens.revoke({ id: gone.tokenId, reason: "left", now: NOW });

    const { tokens } = await h.admin.list(signedIn());
    expect(tokens.map((token) => [token.id, token.held_turns]).sort()).toEqual(
      [
        [silent.tokenId, 0],
        [holding.tokenId, 1],
        [latest.tokenId, 0],
      ].sort(),
    );
    const { token } = await h.admin.revoke(signedIn(), silent.tokenId);
    expect(token.revoke_reason).toBe("operator");
  });

  test("are a signed-in owner's alone: a member and an owner's API key are refused, and nothing changes", async () => {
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

  test("revoking one ends its turns and leaves a receipt in the owner's name, under the workspace they signed in to", async () => {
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

    // One whose turn has not ended with it yet.
    const holding = await h.enrolled("werft-conversation-runtime-1");
    await h.admin.revoke(admin, holding.tokenId);
    await h.hold(holding);
    expect(
      refusalOf(await h.admin.remove(admin, holding.tokenId).catch((e) => e)),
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
      [live.tokenId, holding.tokenId].sort(),
    );

    await h.queue.endHeldByToken({ tokenId: holding.tokenId, now: NOW });
    const removed = await h.admin.remove(admin, holding.tokenId);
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
