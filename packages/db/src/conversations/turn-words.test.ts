import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { auditReadResponseSchema } from "@werft-ai/contracts";
import {
  CARD_DONE_WHEN,
  createSessionService,
  draftBlock,
  PROPOSAL_READS_LABEL,
  PROPOSED_TASK_LINE,
  STARTER_WORDS_LABEL,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";

const draft = {
  goal: "find the cause",
  doneWhen: "written up in the thread",
  repository: null,
};
const second = { ...draft, goal: "add a test for it" };
const brief = { goal: draft.goal, done_when: draft.doneWhen };
const block = (of: typeof draft) =>
  `${PROPOSED_TASK_LINE}\n${draftBlock({ goal: of.goal, doneWhen: of.doneWhen })}`;
const TS = "1700000000.000200";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  await client.query("SET session_replication_role = replica");
});
afterAll(async () => {
  await client.close();
});

async function newSession(requestText: string | null) {
  const id = randomUUID();
  const workspaceId = randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, workspace_id,
       channel, task_request, task_interpretation)
     VALUES ($1, $2::text, 'https://github.com/acme/app.git', 'main',
       $2::uuid, 'slack', $3::jsonb, $4::jsonb)`,
    [
      id,
      workspaceId,
      requestText === null
        ? null
        : JSON.stringify({ inputId: randomUUID(), text: requestText }),
      requestText === null
        ? null
        : JSON.stringify({
            goal: draft.goal,
            doneWhen: draft.doneWhen,
            limits: { turns: 30, hours: 8 },
          }),
    ],
  );
  return { id, workspaceId };
}

const newTurn = (sessionId: string, sequence: number, message: string) =>
  client.query(
    `INSERT INTO turns (session_id, sequence, message, status, channel,
       slack_message)
     VALUES ($1, $2, $3, 'completed', 'slack', $4::jsonb)`,
    [
      sessionId,
      sequence,
      message,
      JSON.stringify({ team_id: "T0WORDS", channel_id: "C0WORDS", ts: TS }),
    ],
  );

async function newProposal(
  session: { id: string; workspaceId: string },
  of: typeof draft,
  seq: number,
  turnId: string,
  replyTs: string | null = null,
) {
  await client.query(
    `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
       topic_id, turn_id, seq, source_ts, draft, state, expires_at,
       started_by_user_id, started_at, started_session_id, start_reply_ts)
     VALUES (gen_random_uuid(), $1, gen_random_uuid(), gen_random_uuid(),
       gen_random_uuid(), $2, $3, $4, $5::jsonb, 'started',
       now() + interval '1 day', gen_random_uuid(), now(), $6, $7)`,
    [
      session.workspaceId,
      turnId,
      seq,
      TS,
      JSON.stringify(of),
      session.id,
      replyTs,
    ],
  );
}

async function turnsOf(session: { id: string; workspaceId: string }) {
  const page = await createPostgresSessionReader(db).listTurns(
    session.workspaceId,
    session.id,
    { limit: 50 },
  );
  return (page?.items ?? []).map(({ message, person_message, brief }) => ({
    message,
    person_message,
    brief,
  }));
}

describe("what a person wrote of a session's turns", () => {
  test("a request handed over from a conversation, and a later message a person wrote", async () => {
    const session = await newSession("why is the build red?");
    const message = `why is the build red?\n\nHow the conversation read it:\n${draftBlock(draft)}`;
    await newTurn(session.id, 1, message);
    await newTurn(session.id, 2, "and the other one?");
    expect(await turnsOf(session)).toEqual([
      { message, person_message: "why is the build red?", brief },
      {
        message: "and the other one?",
        person_message: undefined,
        brief: undefined,
      },
    ]);
  });

  test("a started proposal's reply without the places it read, and the sibling proposal added after it", async () => {
    const commit = randomBytes(20).toString("hex");
    const places = `\n\n${PROPOSAL_READS_LABEL}\n- pull_request app #12\n- file app a.ts at ${commit}`;
    const first = `${block(draft)}\n\n${STARTER_WORDS_LABEL}\ncheck the cache${places}`;
    const session = await newSession(first);
    const turnId = randomUUID();
    await newTurn(session.id, 1, first);
    await newTurn(session.id, 2, `${block(second)}${places}`);
    await client.query(
      `INSERT INTO conversation_turn_repository_reads
         (turn_id, repository, kind, path, number, commit_sha, read_at)
       VALUES ($1, 'app', 'file', 'a.ts', NULL, $2, now()),
         ($1, 'app', 'pull_request', NULL, 12, NULL, now() - interval '1 minute')`,
      [turnId, commit],
    );
    await newProposal(session, draft, 0, turnId, "1700000000.000300");
    await newProposal(session, second, 1, turnId);
    expect(await turnsOf(session)).toEqual([
      { message: first, person_message: "check the cache", brief },
      {
        message: `${block(second)}${places}`,
        person_message: null,
        brief: { goal: second.goal, done_when: second.doneWhen },
      },
    ]);
    expect(
      await createPostgresSessionReader(db).getTurn(
        session.workspaceId,
        session.id,
        "1",
      ),
    ).toMatchObject({ person_message: "check the cache", brief });
  });

  test("a proposal whose thread was told only what its card shows, of a turn and of a look-around", async () => {
    const card = (goal: string) =>
      `${PROPOSED_TASK_LINE}\n${draftBlock({ goal, doneWhen: CARD_DONE_WHEN })}`;
    const told = (goal: string) => ({
      message: card(goal),
      person_message: null,
      brief: { goal, done_when: CARD_DONE_WHEN },
    });
    const turnId = randomUUID();
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind,
         requester_id, decision, decision_reason, answer_text, ended_at)
       VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), 'm2', 'decided', 'slack_user', 'U0ASKER',
         'propose_task', 'asked', 'I can look into it.', now())`,
      [turnId],
    );
    const asked = await newSession(card("I can look into it."));
    await newTurn(asked.id, 1, card("I can look into it."));
    await newProposal(asked, draft, 0, turnId);
    expect(await turnsOf(asked)).toEqual([told("I can look into it.")]);

    const found = await newSession(card("tidy the logs"));
    await newTurn(found.id, 1, card("tidy the logs"));
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
         routine_run_id, target_key, seq, draft, state, expires_at,
         started_by_user_id, started_at, started_session_id)
       VALUES (gen_random_uuid(), $1, gen_random_uuid(), 'look_around',
         gen_random_uuid(), 'logs', 0, $2::jsonb, 'started',
         now() + interval '1 day', gen_random_uuid(), now(), $3)`,
      [
        found.workspaceId,
        JSON.stringify({ ...draft, offer: "tidy the logs" }),
        found.id,
      ],
    );
    expect(await turnsOf(found)).toEqual([told("tidy the logs")]);
  });

  test("a turn whose source was deleted says neither the words nor the goal", async () => {
    const session = await newSession(block(draft));
    await newTurn(session.id, 1, block(draft));
    await newProposal(session, draft, 0, randomUUID());
    expect((await turnsOf(session))[0]?.brief).toEqual(brief);
    await client.query(
      `UPDATE turns SET sources = $2::jsonb WHERE session_id = $1`,
      [
        session.id,
        JSON.stringify({
          direct: [{ team_id: "T0WORDS", channel_id: "C0WORDS", ts: TS }],
          inherited: [],
        }),
      ],
    );
    await client.query(
      `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
       VALUES ($1, 'T0WORDS', 'C0WORDS', $2, now())`,
      [session.workspaceId, TS],
    );
    expect(await turnsOf(session)).toEqual([
      { message: "", person_message: undefined, brief: undefined },
    ]);
  });
});

describe("an audit read of a session's Slack turns", () => {
  /** Its turns, read by the service over the store. */
  async function audited(session: { id: string; workspaceId: string }) {
    const answer = await createSessionService({
      place: { observe: async () => {} },
      authorization: { authorize: async () => ({ outcome: "allow" }) } as never,
      inputs: {} as never,
      controls: {} as never,
      reader: createPostgresSessionReader(db),
      catalog: testSessionCatalog({ repositories: {} }),
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
    }).auditRead(testCaller(session.workspaceId), session.id, { limit: 50 });
    return auditReadResponseSchema.parse(JSON.parse(JSON.stringify(answer)))
      .turns.items;
  }
  const hideSlackText = (workspaceId: string) =>
    client.query(
      `INSERT INTO workspaces (id, slug, name, settings)
       VALUES ($1::uuid, $2, 'ws', '{"audit_slack_text_hidden": true}')`,
      [workspaceId, `ws-${workspaceId}`],
    );

  test.each(["a request handed over", "a proposal started by a reply"])(
    "%s: all of its instruction or none, as the setting says",
    async (from) => {
      const words = `words ${randomUUID()}`;
      const proposed = from !== "a request handed over";
      const message = proposed
        ? `${block(draft)}\n\n${STARTER_WORDS_LABEL}\n${words}`
        : `${words}\n\n${draftBlock(draft)}`;
      const session = await newSession(proposed ? message : words);
      await newTurn(session.id, 1, message);
      if (proposed) {
        await newProposal(session, draft, 0, randomUUID(), "1700000000.000300");
      }
      expect(await audited(session)).toMatchObject([
        { message, message_hidden: false, person_message: words, brief },
      ]);

      await hideSlackText(session.workspaceId);
      const [turn] = await audited(session);
      expect(turn).toMatchObject({
        turn_id: "1",
        status: "completed",
        message: "",
        message_hidden: true,
      });
      const said = JSON.stringify(turn);
      for (const text of [words, draft.goal, draft.doneWhen]) {
        expect(said).not.toContain(text);
      }
    },
  );
});

test("the detail says when the cleanup deletes a session it told, and not once the session is kept", async () => {
  const session = await newSession(null);
  const detail = () =>
    createPostgresSessionReader(db).getSession(session.workspaceId, session.id);
  expect((await detail())?.deleted_after).toBeNull();
  await client.query(
    `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
       last_used_at, notified_at, slack_notice, delete_after)
     VALUES ($1, 'notified', gen_random_uuid(), 90, now() - interval '90 days',
       now(), 'sent', '2027-01-05T00:00:00Z')`,
    [session.id],
  );
  expect((await detail())?.deleted_after).toBe("2027-01-05T00:00:00.000Z");
  await client.query(
    `UPDATE session_cleanups SET state = 'restored', restored_at = now()
     WHERE session_id = $1`,
    [session.id],
  );
  expect((await detail())?.deleted_after).toBeNull();
});
