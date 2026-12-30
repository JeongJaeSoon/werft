import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  TASK_PROPOSAL_OPEN_FOR_MS,
} from "@werft-ai/contracts";
import type { ConversationRoutineDraft } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { personPostedAt } from "../conversations/follow-up-chain.ts";
import { ownAccountsReadIn } from "../handoffs/own-account-reads.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineProposalStarts } from "../routines/routine-proposal-starts.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { createPostgresConversationRoutineProposals } from "./routine-proposals.ts";

// What finds its way by a Slack thread, for a DM's own talk, which is in none.

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
}, 60_000);

afterAll(() => client.close());

async function routineAsked(
  turnId: ConversationTurnId,
  schedule: ConversationRoutineDraft["schedule"],
) {
  const draft: ConversationRoutineDraft = {
    name: "Report",
    instructions: "Sum up the day.",
    schedule,
    timeZone: "Asia/Seoul",
    runTokenMax: 50_000,
  };
  await client.query(
    `UPDATE conversation_turns SET state = 'decided',
       decision = 'propose_routine', decision_reason = 'asked',
       answer_text = 'Here it is.', routine_draft = $2::jsonb, ended_at = now()
     WHERE id = $1`,
    [turnId, JSON.stringify(draft)],
  );
  return createPostgresConversationRoutineProposals(db, {
    openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
    now: () => Date.parse("2026-12-17T03:00:00.000Z"),
  }).propose(turnId);
}

test("a routine asked for in the talk is proposed in the talk: its runs in the DM, or under the message for one that runs once", async () => {
  const dm = await world.person();
  const daily = await dm.writeInSlack("every morning");
  const once = await dm.writeInSlack("tomorrow at ten");
  expect(
    await routineAsked(daily.turnId, { kind: "daily", time: "09:00" }),
  ).toBe("proposed");
  expect(
    await routineAsked(once.turnId, {
      kind: "once",
      date: "2026-12-18",
      time: "10:00",
    }),
  ).toBe("proposed");
  const cards = await dm.posted();
  expect(cards).toMatchObject([
    {
      kind: "routine_proposal",
      thread_ts: "",
      body: { in_talk: true, routine_proposal: { thread_ts: null } },
    },
    {
      kind: "routine_proposal",
      thread_ts: "",
      body: { in_talk: true, routine_proposal: { thread_ts: once.ts } },
    },
  ]);
  // Its [Start] is pressed on the card itself, which is in no thread.
  const { rows } = await client.query<{ id: string; ts: string }>(
    `UPDATE slack_outbox o SET status = 'sent', slack_ts = $2
     FROM routine_proposals p
     WHERE o.conversation_turn_id = $1 AND p.turn_id = $1
     RETURNING p.id, o.slack_ts AS ts`,
    [daily.turnId, world.nextTs()],
  );
  const proposal = await createPostgresRoutineProposalStarts(db).startable(
    world.workspaceId,
    rows[0]?.id as string,
  );
  expect(proposal?.cardThreadTs).toBe(rows[0]?.ts as string);
});

test("its person last wrote there when they last wrote, on the web or in Slack", async () => {
  const wrote = async (topicId: string) =>
    rowsOf<{ us: string | null }>(
      await db.execute(sql`
        SELECT (extract(epoch FROM ${personPostedAt(
          sql`${world.agentId}::uuid`,
          sql`${topicId}::uuid`,
        )}) * 1000000)::bigint::text AS us`),
    )[0]?.us;
  const dm = await world.person();
  const { ts, topicId } = await dm.writeInSlack("hello");
  expect(await wrote(topicId)).toBe(ts.replace(".", ""));
  const { receipt } = await dm.writeOnWeb("and again");
  const { rows } = await client.query<{ us: string }>(
    `SELECT (extract(epoch FROM received_at) * 1000000)::bigint::text AS us
     FROM conversation_inputs WHERE id = $1`,
    [receipt.inputId],
  );
  expect(await wrote(topicId)).toBe(rows[0]?.us as string);
});

test("[보안] the talk holds what the work of its threads did with a person's own account, and no other DM's does", async () => {
  const [dm, other] = [
    await world.person({ linked: false }),
    await world.person({ linked: false }),
  ];
  const asked = await work.askedFor(dm, "look at my calendar");
  const plain = await work.askedFor(other, "look at the repository");
  await client.query(
    `INSERT INTO receipts (id, owner_id, operation, status, target_ref, result)
     SELECT $1, s.owner_id, 'call_mcp', 'accepted',
       jsonb_build_object('session_id', s.id),
       jsonb_build_object('connection_owner', 'user', 'connection_user_id', $3::text)
     FROM sessions s WHERE s.id = $2`,
    [randomUUID(), asked.sessionId, dm.userId],
  );
  const floorOf = async (messageId: string) =>
    (
      await client.query<{ id: string }>(
        "SELECT floor_topic_id AS id FROM conversation_message_threads WHERE message_id = $1",
        [messageId],
      )
    ).rows.map(({ id }) => id);
  expect(await ownAccountsReadIn(db, await floorOf(asked.messageId))).toEqual([
    dm.userId,
  ]);
  expect(await ownAccountsReadIn(db, await floorOf(plain.messageId))).toEqual(
    [],
  );
});
