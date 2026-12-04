import { expect, test } from "bun:test";
import { conversationCallGates } from "../conversations/conversation-call-gates.ts";
import { CONVERSATION_TURN_PERMIT_TOKEN_PREFIX } from "../conversations/conversation-calls.ts";
import type { ConversationCallStore } from "../conversations/ports/conversation-call-store.ts";
import type { WorkerUnitOfWork } from "../ports/worker-unit-of-work.ts";
import { testConnection } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

/**
 * A conversation turn's call is reserved on the release its permit was
 * issued for: an older replica's permit for a Codex release reaches no
 * connection that took its id since, and a Claude release's still does.
 */

const EXCHANGE = "5d0c9a8b-7e6f-4a3b-9c2d-1e0f9a8b7c6d";
const CALL = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";

function gateway(runtime: string) {
  const reserved: unknown[] = [];
  const calls = {
    peekTurnCall: async () => ({ connectionId: "conn-1" }),
    async authorizeTurnCallAtomic(input: {
      reserveFor: (permit: Record<string, unknown>) => unknown;
    }) {
      const held = input.reserveFor({
        connectionId: "conn-1",
        model: "claude-sonnet-5",
        maxTokens: 1_000,
        maxRequestBytes: 100_000,
        releaseSnapshot: {
          model: "claude-sonnet-5",
          runtime: { kind: runtime, version: "0.9.0" },
        },
      });
      if (held === null) return { outcome: "unavailable" };
      reserved.push(held);
      return {
        outcome: "ok",
        turnId: "turn-1",
        callId: CALL,
        connectionId: "conn-1",
        path: "/v1/messages",
        model: "claude-sonnet-5",
        maxTokens: 1_000,
        maxRequestBytes: 100_000,
      };
    },
  } as unknown as ConversationCallStore;
  const instance = createWorkerGateway({
    work: {} as WorkerUnitOfWork,
    catalog: { connections: { "conn-1": testConnection() }, repositories: {} },
    engines: [{ engine: "claude", runtime: "claude_agent_sdk" }],
    checkpoints: acceptAllCheckpoints,
    meteredCalls: conversationCallGates(calls),
    settingsCaughtUp: async () => {},
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
  const ask = () =>
    instance.authorizeMeteredCallEgress({
      token: `${CONVERSATION_TURN_PERMIT_TOKEN_PREFIX}permit`,
      exchange_id: EXCHANGE,
    });
  return { ask, reserved };
}

test("a turn's call on a release a removed runtime made is reserved nothing and granted no upstream", async () => {
  const codex = gateway("codex_app_server");
  expect(await codex.ask().catch((error: unknown) => error)).toMatchObject({
    status: 409,
    code: "CATALOG_MISMATCH",
  });
  expect(codex.reserved).toEqual([]);
});

test("a turn's call on a Claude release is granted its connection", async () => {
  const claude = gateway("claude_agent_sdk");
  expect(await claude.ask()).toMatchObject({ call_id: CALL });
  expect(claude.reserved).toHaveLength(1);
});
