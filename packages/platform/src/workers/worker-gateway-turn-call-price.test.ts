import { expect, test } from "bun:test";
import { calledModel } from "@werft-ai/contracts";
import type { CatalogConnection, ConnectionNetwork } from "../catalog/index.ts";
import { conversationCallGates } from "../conversations/conversation-call-gates.ts";
import { CONVERSATION_TURN_PERMIT_TOKEN_PREFIX } from "../conversations/conversation-calls.ts";
import type { ConversationCallStore } from "../conversations/ports/conversation-call-store.ts";
import { testConnection } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import type { WorkerUnitOfWork } from "./ports/worker-unit-of-work.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

/**
 * A conversation turn's call is priced by the connection it goes out on: on a
 * public endpoint a model nothing prices is refused before anything is held,
 * inside the operator's network the same model is issued as unmetered. The
 * store judges the price source the gateway hands it, so each case feeds the
 * gateway a connection of one network and reads what the store was given.
 */

const EXCHANGE = "5d0c9a8b-7e6f-4a3b-9c2d-1e0f9a8b7c6d";
const CALL = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
const UNPRICED = "gemma4-local";

function turnCall(
  network: ConnectionNetwork,
  connection: Partial<CatalogConnection> = {},
  model = UNPRICED,
) {
  const issued: { pricedBy: string; unmetered: boolean }[] = [];
  const held: unknown[] = [];
  const waits: unknown[] = [];
  const calls = {
    peekTurnCall: async () => ({ connectionId: "conn-1" }),
    async authorizeTurnCallAtomic(input: {
      waitsForBudget?: boolean;
      reserveFor: (permit: Record<string, unknown>) => {
        reserve: unknown;
        unmetered: boolean;
        pricedBy: string;
      } | null;
    }) {
      waits.push(input.waitsForBudget);
      const asked = input.reserveFor({
        connectionId: "conn-1",
        model,
        maxTokens: 1_000,
        maxRequestBytes: 100_000,
      });
      if (asked === null) return { outcome: "unavailable" };
      issued.push({ pricedBy: asked.pricedBy, unmetered: asked.unmetered });
      // As the store judges a reservation: a model of unknown price holds
      // nothing and the turn's permit keeps the refusal.
      if (asked.pricedBy === "unknown") {
        return {
          outcome: "refused",
          turnId: "turn-1",
          rootKind: "key",
          accountId: null,
          by: "unknown_price_tokens",
        };
      }
      held.push(asked.reserve);
      return {
        outcome: "ok",
        turnId: "turn-1",
        callId: CALL,
        connectionId: "conn-1",
        path: "/v1/messages",
        model,
        maxTokens: 1_000,
        maxRequestBytes: 100_000,
      };
    },
  } as unknown as ConversationCallStore;
  const instance = createWorkerGateway({
    work: {} as WorkerUnitOfWork,
    catalog: {
      connections: {
        "conn-1": testConnection({
          models: [model],
          network,
          ...connection,
        }),
      },
      repositories: {},
    },
    checkpoints: acceptAllCheckpoints,
    meteredCalls: conversationCallGates(calls),
    settingsCaughtUp: async () => {},
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
  const ask = (more: { waitsForBudget?: boolean } = {}) =>
    instance.authorizeMeteredCallEgress({
      ...more,
      token: `${CONVERSATION_TURN_PERMIT_TOKEN_PREFIX}${crypto.randomUUID()}`,
      exchange_id: EXCHANGE,
    });
  return { ask, issued, held, waits };
}

test("whether the proxy holds a turn's call for its budget reaches the store as it was said, and is no when it was not", async () => {
  const turn = turnCall("private");
  await turn.ask({ waitsForBudget: true });
  await turn.ask({ waitsForBudget: false });
  await turn.ask();
  expect(turn.waits).toEqual([true, undefined, undefined]);
});

test("on a public connection a turn's call for a model nothing prices is refused for its price, and nothing is held", async () => {
  const turn = turnCall("public");
  expect(await turn.ask()).toMatchObject({
    outcome: "refused",
    by: "unknown_price_tokens",
  });
  expect(turn.issued).toEqual([{ pricedBy: "unknown", unmetered: false }]);
  expect(turn.held).toEqual([]);
});

test("on a private connection a turn's call for a model nothing prices is issued as unmetered", async () => {
  const turn = turnCall("private");
  expect(await turn.ask()).toMatchObject({ call_id: CALL });
  expect(turn.issued).toEqual([{ pricedBy: "unmetered", unmetered: false }]);
  expect(turn.held).toHaveLength(1);
});

test("a turn's call of the one model its connection sets to none is issued as the operator's word, and one set back to per_token is not", async () => {
  const zeroed = turnCall("private", {
    billingOverrides: { [UNPRICED]: "none" },
  });
  expect(await zeroed.ask()).toMatchObject({ call_id: CALL });
  expect(zeroed.issued).toEqual([{ pricedBy: "unmetered", unmetered: true }]);
  const priced = turnCall("private", {
    provider: { ...testConnection().provider, billing: "none" },
    billingOverrides: { [UNPRICED]: "per_token" },
  });
  expect(await priced.ask()).toMatchObject({ call_id: CALL });
  expect(priced.issued).toEqual([{ pricedBy: "unmetered", unmetered: false }]);
});

test("a turn's call is issued with the word kept for its model, and not with one kept for another name the list calls it by", async () => {
  const model = calledModel("opus");
  for (const [listed, kept, unmetered] of [
    ["opus", model, true],
    [`${model}[1m]`, model, true],
    ["opus", "opus", false],
    [`${model}[1m]`, `${model}[1m]`, false],
  ] as const) {
    const turn = turnCall(
      "private",
      { models: [listed], billingOverrides: { [kept]: "none" } },
      model,
    );
    expect(await turn.ask()).toMatchObject({ call_id: CALL });
    expect(turn.issued).toEqual([
      { pricedBy: unmetered ? "unmetered" : "table", unmetered },
    ]);
  }
});

test("a turn's call of a model the operator gave rates is issued on a public connection, priced by them", async () => {
  const turn = turnCall("public", {
    billingOverrides: { [UNPRICED]: "per_token" },
    modelRates: {
      [UNPRICED]: { input: 0.5, output: 2, setAt: "2026-12-15T10:00:00Z" },
    },
  });
  expect(await turn.ask()).toMatchObject({ call_id: CALL });
  expect(turn.issued).toEqual([{ pricedBy: "admin", unmetered: false }]);
  // 100,000 prompt tokens as long-lived writes at $1.25 and 1,000 out at $2,
  // at the dearest speed (6×) and region (1.1×), as a snapshot model's are.
  expect(turn.held).toEqual([{ costUsd: 0.8382, tokens: 101_000 }]);
});
