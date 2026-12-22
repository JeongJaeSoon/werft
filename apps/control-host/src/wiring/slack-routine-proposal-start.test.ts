import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationDecision,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  type ProposalPressStage,
  proposalPressStage,
  wiredProposalPresses,
} from "../testing/proposal-press.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const DRAFT = {
  name: "Nightly report",
  instructions: "Sum up the day's failed builds.",
  schedule: { kind: "daily", time: "09:00" },
  timeZone: "Asia/Seoul",
  runTokenMax: 50_000,
};

/**
 * A routine draft's proposal open in the stage's thread, on a turn of its
 * own, and its card sent there beside the task proposal's.
 */
async function routineCard(stage: ProposalPressStage) {
  const turnId = randomUUID();
  const proposalId = randomUUID();
  const cardTs = `${1792900000 + Math.floor(Math.random() * 1e6)}.000500`;
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id)
    SELECT ${turnId}::uuid, t.workspace_id, t.agent_id, t.conversation_id,
      t.id, 'm2', 'running', 'agent', t.agent_id::text
    FROM conversation_topics t WHERE t.id = ${stage.topicId}::uuid`);
  await db.execute(sql`
    INSERT INTO routine_proposals (id, workspace_id, agent_id,
      conversation_id, topic_id, turn_id, installation_id, channel_id,
      thread_ts, draft, state, expires_at)
    SELECT ${proposalId}::uuid, t.workspace_id, t.agent_id, t.conversation_id,
      t.id, ${turnId}::uuid, ${stage.installationId}::uuid, t.slack_channel_id,
      t.slack_thread_ts, ${JSON.stringify(DRAFT)}::jsonb, 'open',
      now() + interval '1 hour'
    FROM conversation_topics t WHERE t.id = ${stage.topicId}::uuid`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key,
      conversation_turn_id, status, slack_ts)
    SELECT ${randomUUID()}::uuid, o.workspace_id, o.agent_id, o.slack_app_id,
      o.installation_id, 'routine_proposal', o.channel_id, o.thread_ts,
      ${JSON.stringify({ text: "I can post it nightly.", proposal_id: proposalId, locale: "en" })}::jsonb,
      ${`routine_proposal:${turnId}`}, ${turnId}::uuid, 'sent', ${cardTs}
    FROM slack_outbox o
    WHERE o.workspace_id = ${stage.workspaceId}::uuid
      AND o.kind = 'task_proposal'`);
  return {
    proposalId,
    press: {
      actionId: SLACK_INTERACTION_ACTIONS.routineProposalStart,
      proposalId,
      ts: cardTs,
    },
  };
}

async function proposalOf(proposalId: string) {
  const { rows } = await client.query<{
    state: string;
    started_by_user_id: string | null;
    routine_id: string | null;
  }>(
    "SELECT state, started_by_user_id, routine_id FROM routine_proposals WHERE id = $1",
    [proposalId],
  );
  return rows[0];
}

async function routinesOf(workspaceId: string) {
  const { rows } = await client.query<{
    id: string;
    created_by_user_id: string;
    name: string;
  }>(
    "SELECT id, created_by_user_id, name FROM routines WHERE workspace_id = $1",
    [workspaceId],
  );
  return rows;
}

async function cardOf(proposalId: string) {
  const { rows } = await client.query<{ settle_state: string | null }>(
    `SELECT o.settle_state FROM slack_outbox o
     JOIN routine_proposals p ON p.turn_id = o.conversation_turn_id
     WHERE p.id = $1 AND o.kind = 'routine_proposal'`,
    [proposalId],
  );
  return rows[0];
}

// The API role's interactions as wireSlackInteractions builds them: a signed
// press of a routine draft's [Start] reaches its starter over the database.
describe("a routine draft's [Start] through the API role's interactions", () => {
  test("a linked member's press turns the routine on as theirs, judged as a message of theirs in the channel, and sets its card to be redrawn", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:started"]);

    const judged = wired.asked.filter(
      (request) => request.action === "session.submit",
    );
    expect(judged).toHaveLength(1);
    // On the channel's binding, as a routine's: each run it opens later is
    // judged when it runs.
    expect(judged[0]?.resource).toMatchObject({
      kind: "surface_binding",
      routine: true,
    });
    const made = await routinesOf(stage.workspaceId);
    expect(made).toEqual([
      { id: expect.any(String), created_by_user_id: userId, name: DRAFT.name },
    ]);
    expect(await proposalOf(card.proposalId)).toEqual({
      state: "started",
      started_by_user_id: userId,
      routine_id: made[0]?.id ?? "none",
    });
    expect(await cardOf(card.proposalId)).toEqual({ settle_state: "due" });
    expect(wired.created).toEqual([]);
    expect(wired.ephemerals).toEqual([]);
  });

  test("a presser a message of theirs in the channel would refuse turns nothing on and is told they have no right here", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(
      db,
      stage,
      (request) =>
        ({
          outcome: request.action === "session.submit" ? "deny" : "allow",
          reason_code: "role",
          effective_scopes: [],
        }) as unknown as AuthorizationDecision,
    );

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);

    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
    expect((await cardOf(card.proposalId))?.settle_state).toBeNull();
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.routineProposalNoRight,
      },
    ]);
  });

  test("a presser a message of theirs would only bring an approval ask for turns nothing on: only an allow turns a routine on", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(
      db,
      stage,
      (request) =>
        ({
          outcome:
            request.action === "session.submit" ? "require_approval" : "allow",
          reason_code: "role",
          effective_scopes: [],
        }) as unknown as AuthorizationDecision,
    );

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);

    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
  });

  test("a presser who may use the agent but not turn its routines on is sent to the managing team, and still starts a task", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage);
    // The policy's answers for someone outside the managing team who may use
    // the agent: a start is theirs, a routine is not.
    const wired = wiredProposalPresses(
      db,
      stage,
      (request) =>
        ({
          outcome:
            request.action === "session.submit" &&
            "routine" in request.resource
              ? "deny"
              : "allow",
          reason_code: "role",
          effective_scopes: [],
        }) as unknown as AuthorizationDecision,
    );

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);
    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.routineProposalNoRight,
      },
    ]);

    await wired.press(slackUserId);
    expect(await wired.results(2)).toEqual([
      "proposal:refused",
      "proposal:started",
    ]);
    expect(wired.created).toHaveLength(1);
  });

  test("a presser whose Slack account links to no one turns nothing on and is told they have no right here", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member(null);
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.routineProposalNoRight,
      },
    ]);

    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
  });

  test("another member pressing after it turned on makes no second routine and is told it is already on", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const second = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(first.slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    await wired.press(second.slackUserId, card.press);
    expect(await wired.results(2)).toEqual([
      "proposal:already_started",
      "proposal:started",
    ]);

    expect(await routinesOf(stage.workspaceId)).toHaveLength(1);
    expect((await proposalOf(card.proposalId))?.started_by_user_id).toBe(
      first.userId,
    );
    expect(wired.ephemerals).toEqual([
      {
        userId: second.slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.routineProposalAlreadyStarted,
      },
    ]);
  });

  test("the task proposal's [Start] in the same thread starts the task, not the routine", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);

    expect(wired.created).toHaveLength(1);
    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
  });
});
