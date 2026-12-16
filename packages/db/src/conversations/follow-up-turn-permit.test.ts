import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import {
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  conversationCallGates,
  conversationCallReserve,
  createConversationCalls,
  type FollowUpRecord,
  followUpTurnIssues,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import {
  type FollowUpWorld,
  followUpArmInput,
  followUpDueSince,
  followUpPlace,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import {
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresFollowUpStore } from "./follow-ups.ts";

/**
 * The token a woken turn is given, asked for a call at the gate the proxy's
 * grant goes through: the store over a migrated database.
 */

const MINUTE = 60_000;
const LIMITS = { model: TEST_MODEL, maxTokens: 128, maxRequestBytes: 2_048 };
const RESERVE = conversationCallReserve(LIMITS);

describe("the permit of a turn a follow-up woke", () => {
  let client: PGlite;
  let db: Database;
  let world: FollowUpWorld;
  let threads = 0;
  const catalog = testSessionCatalog();
  const callStore = () => createPostgresConversationCalls(db);

  /** A follow-up its decided arming turn set in a thread of its own, due a minute ago. */
  async function due(): Promise<FollowUpRecord> {
    threads += 1;
    const topicId: ConversationTopicId = await followUpThread(
      db,
      world,
      `1700000000.000${100 + threads}`,
    );
    const turnId = await followUpTurn(db, world, topicId);
    const armed = await createPostgresFollowUpStore(db).armAtomic(
      followUpArmInput(world, turnId),
    );
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    await endedConversationTurn(db, {
      turnId,
      end: {
        state: "decided",
        decision: "no_reply",
        reason: null,
        answer: null,
      },
    });
    await followUpDueSince(db, armed.followUp.id, MINUTE);
    return armed.followUp;
  }

  const issue = (followUp: FollowUpRecord, model: string = TEST_MODEL) =>
    followUpTurnIssues({
      followUps: createPostgresFollowUpStore(db),
      calls: callStore(),
      catalog,
    })({
      followUp,
      block: null,
      asker: null,
      claimMs: MINUTE,
      turnId: randomUUID() as ConversationTurnId,
      releaseId: null,
      connectionId: TEST_CONNECTION_ID,
      ...LIMITS,
      model,
      ttlMs: 180_000,
    });

  async function woken(followUp: FollowUpRecord) {
    const issued = await issue(followUp);
    if (issued.outcome !== "issued") throw new Error(issued.outcome);
    return issued;
  }

  /** The gate that answers for the token, picked by how the token starts. */
  const gateOf = (token: string) => {
    const gate = conversationCallGates(callStore()).gates.find((one) =>
      token.startsWith(one.prefix),
    );
    if (gate === undefined) throw new Error("no gate answers for the token");
    return gate;
  };

  const ask = (token: string) =>
    gateOf(token).authorize({
      token,
      exchangeId: randomUUID(),
      reserveFor: () => ({
        reserve: RESERVE,
        unmetered: false,
        pricedBy: "table",
      }),
    });

  const callsOf = async (turnId: string) =>
    (
      await client.query<{ id: string }>(
        "SELECT id FROM conversation_calls WHERE conversation_turn_id = $1",
        [turnId],
      )
    ).rows.map((row) => row.id);

  const ownTurns = async () =>
    (
      await client.query<{ id: string }>(
        "SELECT id FROM conversation_turns WHERE requester_kind = 'agent'",
      )
    ).rows.map((row) => row.id);

  const stateOf = async (id: string) =>
    (
      await client.query<{
        state: string;
        end_reason: string | null;
        woken_turn_id: string | null;
      }>(
        "SELECT state, end_reason, woken_turn_id FROM conversation_follow_ups WHERE id = $1",
        [id],
      )
    ).rows[0];

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await followUpWorld(db);
    await followUpPlace(db, world);
    const team = await client.query<{ managing_team_id: string }>(
      "SELECT managing_team_id FROM agents WHERE id = $1",
      [world.agentId],
    );
    await saveBudgetLimit(
      db,
      world.workspaceId,
      { kind: "team", teamId: team.rows[0]?.managing_team_id ?? "" },
      { costUsd: null, tokens: RESERVE.tokens * 100 },
    );
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  test("the token a woken turn is given is granted a call of that turn at the proxy's gate", async () => {
    const followUp = await due();
    const { token, turnId } = await woken(followUp);
    expect(await stateOf(followUp.id)).toEqual({
      state: "pending",
      end_reason: null,
      woken_turn_id: turnId,
    });

    const gate = gateOf(token);
    expect(gate.prefix).toBe(CONVERSATION_TURN_PERMIT_TOKEN_PREFIX);
    expect(await gate.peek(token)).toEqual({
      connectionId: TEST_CONNECTION_ID,
    });
    const granted = await ask(token);
    expect(granted).toMatchObject({
      outcome: "ok",
      connectionId: TEST_CONNECTION_ID,
      model: TEST_MODEL,
      maxTokens: 128,
      maxRequestBytes: 2_048,
    });
    if (granted.outcome !== "ok") throw new Error(granted.outcome);
    expect(await callsOf(turnId)).toEqual([granted.callId]);
  });

  test("another woken turn's token is granted no call of this turn, and this turn's opens nothing once the turn ends", async () => {
    const first = await woken(await due());
    const second = await woken(await due());
    expect(second.turnId).not.toBe(first.turnId);

    const granted = await ask(second.token);
    if (granted.outcome !== "ok") throw new Error(granted.outcome);
    expect(await callsOf(second.turnId)).toEqual([granted.callId]);
    expect(await callsOf(first.turnId)).toEqual([]);

    await createConversationCalls({ store: callStore(), catalog }).endTurn(
      first.turnId,
    );
    expect((await ask(first.token)).outcome).toBe("invalid_token");
    expect(await callsOf(first.turnId)).toEqual([]);
    expect(await callsOf(second.turnId)).toEqual([granted.callId]);
  });

  test("a token of a turn's kind that no turn was given is granted nothing", async () => {
    await woken(await due());
    const never = [CONVERSATION_TURN_PERMIT_TOKEN_PREFIX, randomUUID()].join(
      "",
    );
    expect(await gateOf(never).peek(never)).toBeNull();
    expect((await ask(never)).outcome).toBe("invalid_token");
  });

  test("a turn taken over from a writer that never queued it: the writer's token opens nothing, the taker's a call of the same turn", async () => {
    const followUp = await due();
    const writer = await woken(followUp);
    // Its writer's claim is out.
    await client.query(
      "UPDATE conversation_turns SET slack_status_claimed_at = now() - interval '1 hour' WHERE id = $1",
      [writer.turnId],
    );
    const taker = await woken(followUp);
    expect(taker.turnId).toBe(writer.turnId);
    expect(await ownTurns()).toEqual([writer.turnId]);

    expect((await ask(writer.token)).outcome).toBe("invalid_token");
    const granted = await ask(taker.token);
    if (granted.outcome !== "ok") throw new Error(granted.outcome);
    expect(await callsOf(writer.turnId)).toEqual([granted.callId]);
  });

  test("a follow-up that does not wake is answered as its wake judged it: no turn, no token", async () => {
    const followUp = await due();
    await client.query("UPDATE agents SET status = 'paused' WHERE id = $1", [
      world.agentId,
    ]);
    expect(await issue(followUp)).toEqual({
      outcome: "dropped",
      reason: "agent_stopped",
      line: null,
    });
    expect(await ownTurns()).toEqual([]);
    expect(await stateOf(followUp.id)).toEqual({
      state: "dropped",
      end_reason: "agent_stopped",
      woken_turn_id: null,
    });
  });

  test("a model off its connection's list: unavailable, the follow-up not judged and no turn written", async () => {
    const followUp = await due();
    await client.query("UPDATE agents SET status = 'paused' WHERE id = $1", [
      world.agentId,
    ]);
    expect(await issue(followUp, "a-model-of-no-list")).toEqual({
      outcome: "unavailable",
    });
    expect(await ownTurns()).toEqual([]);
    expect(await stateOf(followUp.id)).toEqual({
      state: "pending",
      end_reason: null,
      woken_turn_id: null,
    });
  });
});
