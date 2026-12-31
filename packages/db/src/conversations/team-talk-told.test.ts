import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTurnId } from "@werft-ai/contracts";
import {
  type Caller,
  type ConversationToolTurn,
  type SessionViewer,
  wouldAllow,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresConversationReadToolStore,
  createPostgresTopicTurnContexts,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { linkSlackAccount, withGuestUseOpen } from "../testing/linked-slack.ts";
import { idOf } from "../testing/people.ts";
import { teamTalkScene } from "../testing/team-talk.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const refusedAs = (work: Promise<unknown>) =>
  work.then(
    () => "allowed",
    (error: { code?: string }) => error.code,
  );

async function talking() {
  const s = await teamTalkScene(db);
  const mina = await s.teammate();
  const jun = await s.teammate();
  return { ...s, mina, jun, talk: await s.write(mina) };
}
type Talking = Awaited<ReturnType<typeof talking>>;

/** What the turn that answers `who`'s next message is told before it. */
async function toldNext(s: Talking, who: Caller) {
  const { receipt, turnId } = await (await s.write(who)).writeOnWeb("and now?");
  const context = await createPostgresTopicTurnContexts(
    db,
    async () => null,
  ).assemble(
    {
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      conversationId: s.talk.conversationId,
      topicId: receipt.topicId,
    },
    {
      instructions: "",
      turnId,
      current: {
        inputId: null,
        body: "and now?",
        sources: [],
        receivedAt: new Date(),
      },
    },
  );
  if (context.outcome !== "assembled") throw new Error(context.outcome);
  return context;
}

/** The talk's work a turn asked for by `who` finds, and what it may not name. */
async function workFor(s: Talking, who: Caller) {
  const { receipt, turnId } = await (await s.write(who)).writeOnWeb("status?");
  const turn: ConversationToolTurn = {
    turnId,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    conversationId: s.talk.conversationId,
    topicId: receipt.topicId,
    requester: { kind: "user", id: idOf(who) },
    installationId: null,
    place: {
      kind: "team",
      managingTeamId: await fixtureTeam(db, s.workspaceId),
    },
    thread: null,
  };
  const viewer: SessionViewer = {
    userId: idOf(who),
    apiKeyId: null,
    agentIds: [s.agentId],
  };
  const store = createPostgresConversationReadToolStore(db);
  const idsOf = (found: { sessionId: string }[]) =>
    found.map(({ sessionId }) => sessionId).sort();
  return {
    found: idsOf(await store.openTasks({ turn, viewer, limit: 20 })),
    unseen: idsOf(
      await store.unseenTasks({ turn, people: [viewer], since: new Date(0) }),
    ),
  };
}

describe("a turn of a team's talk", () => {
  test("is told who said what there, and nothing of what the threads hold", async () => {
    const s = await talking();
    const { sessionId } = await s.work.askedFor(s.talk, "sort the tickets");
    await db
      .update(sessions)
      .set({ title: "the ledger" })
      .where(eq(sessions.id, sessionId));
    await s.work.ended(sessionId, 1, "Forty are overdue.");
    const { text, talk } = await toldNext(s, s.jun);
    expect(text).toContain("member: sort the tickets");
    expect(text).not.toContain("the ledger");
    expect(text).not.toContain("Forty");
    expect(talk?.work).toEqual([]);
  });

  test("finds the work everyone there sees, and no other, whoever asks", async () => {
    const s = await talking();
    const open = await s.work.askedFor(s.talk, "sort the tickets");
    const kept = await s.work.askedFor(s.talk, "draft my review");
    await s.keepToSelf(s.mina, kept.sessionId);
    for (const who of [s.mina, s.jun]) {
      expect(await workFor(s, who)).toEqual({
        found: [open.sessionId],
        unseen: [kept.sessionId],
      });
    }
  });

  test("finds no work of before another team had the agent, nor any a code channel took", async () => {
    const s = await talking();
    const before = await s.work.askedFor(s.talk, "sort the tickets");
    await s.manage((await s.anotherTeam()).teamId);
    // The clock counts milliseconds, and a period is one at least.
    await Bun.sleep(2);
    await s.manage(await fixtureTeam(db, s.workspaceId));
    await Bun.sleep(2);
    const open = await s.work.askedFor(s.talk, "label them");
    const moved = await s.work.askedFor(s.talk, "fix the form");
    await client.exec(`
      SET session_replication_role = replica;
      INSERT INTO code_channels (id, workspace_id, agent_id, session_id,
        installation_id, origin_link_id, origin_channel_id, origin_thread_ts,
        origin_private, requested_slack_user_id, locale)
      VALUES (gen_random_uuid(), '${s.workspaceId}', '${s.agentId}',
        '${moved.sessionId}', '${s.installationId}', gen_random_uuid(),
        'C0ORIGIN', '900.1', false, 'U0MINA', 'en');
      SET session_replication_role = origin;`);
    const unseen = [before.sessionId, moved.sessionId].sort();
    expect(await workFor(s, s.mina)).toEqual({
      found: [open.sessionId],
      unseen,
    });
  });
});

/** The turn read what the work made of it is kept to its person for. */
const heldNotes = (turnId: ConversationTurnId) =>
  db.execute(sql`
    UPDATE conversation_turns SET told = ${JSON.stringify({
      sources: { direct: [], inherited: [] },
      notes: true,
    })}::jsonb WHERE id = ${turnId}::uuid`);

test("work asked for in a team's talk is its team's, and is told its request alone where more would keep it to one person", async () => {
  const s = await talking();
  await s.talk.writeOnWeb("the form is broken");
  const { turnId } = await s.talk.writeOnWeb("sort the tickets");
  await s.talk.askedForWork(turnId);
  await heldNotes(turnId);
  expect(await s.work.effects(s.talk).spawn(turnId)).toBe("opened");
  const { rows } = await client.query<{ alone: boolean; talk: unknown }>(
    `SELECT s.stays_private AS alone, t.talk_before AS talk
     FROM conversation_turn_sessions l JOIN sessions s ON s.id = l.session_id
     JOIN turns t ON t.session_id = s.id AND t.sequence = 1
     WHERE l.turn_id = $1`,
    [turnId],
  );
  expect(rows).toEqual([{ alone: false, talk: null }]);
  expect((await s.threadsAs(s.jun)).items).toHaveLength(1);
});

describe("a draft of work in a team's talk", () => {
  async function drafted(s: Talking) {
    const { turnId } = await s.talk.writeOnWeb("sort the tickets");
    await s.talk.askedForWork(turnId);
    await db.execute(sql`
      UPDATE conversation_turns SET task_draft = ${JSON.stringify({
        goal: "Sort them",
        doneWhen: "sorted",
        repository: null,
        unclear: true,
      })}::jsonb WHERE id = ${turnId}::uuid`);
    expect(await s.work.effects(s.talk).spawn(turnId)).toBe("offered");
    const { rows } = await client.query<{ body: string }>(
      "SELECT body FROM web_task_drafts WHERE turn_id = $1",
      [turnId],
    );
    return { turnId, body: rows[0]?.body ?? "" };
  }
  const start = (
    s: Talking,
    who: Caller,
    { turnId, body }: { turnId: ConversationTurnId; body: string },
  ) =>
    refusedAs(
      s.service.startTaskDraft(who, s.agentId, turnId, async () => ({
        draft: body,
        text: body,
      })),
    );

  test("is started by who asked for it alone, as a thread the team sees", async () => {
    const s = await talking();
    const draft = await drafted(s);
    expect(await start(s, s.jun, draft)).toBe("NOT_FOUND");
    expect(await start(s, s.mina, draft)).toBe("allowed");
    expect(await s.work.effects(s.talk).spawn(draft.turnId)).toBe("opened");
    expect((await s.threadsAs(s.jun)).items).toHaveLength(1);
  });

  test("starts nothing where it was made of what keeps work to one person", async () => {
    const s = await talking();
    const draft = await drafted(s);
    expect(await start(s, s.mina, draft)).toBe("allowed");
    await heldNotes(draft.turnId);
    expect(await s.work.effects(s.talk).spawn(draft.turnId)).not.toBe("opened");
    expect((await s.threadsAs(s.mina)).items).toEqual([]);
  });

  test("is started by no one once the team no longer has the agent", async () => {
    const s = await talking();
    const draft = await drafted(s);
    await s.manage((await s.anotherTeam()).teamId);
    expect(await start(s, s.mina, draft)).toBe("NOT_FOUND");
  });
});

test("a Slack guest does not open a team's talk before its first message", async () => {
  const s = await teamTalkScene(db);
  const guest = await s.teammate();
  await linkSlackAccount(db, {
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    userId: idOf(guest),
    kind: "guest",
  });
  await withGuestUseOpen(async () => {
    expect(await refusedAs(s.readAs(await s.teammate()))).toBe("allowed");
    expect(await refusedAs(s.readAs(guest))).toBe("NOT_FOUND");
    expect(await refusedAs(s.threadsAs(guest))).toBe("NOT_FOUND");
    expect(await refusedAs(s.postAs(guest, "me too"))).toBe("NOT_FOUND");
  });
});

test("a Slack guest is in no team's talk, though guests may use agents", async () => {
  const s = await talking();
  await s.talk.writeOnWeb("hello");
  await linkSlackAccount(db, {
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    userId: idOf(s.jun),
    kind: "guest",
  });
  const all = (who: Caller) =>
    withGuestUseOpen(async () => [
      await refusedAs(s.readAs(who)),
      await refusedAs(s.threadsAs(who)),
      await refusedAs(s.postAs(who, "me too")),
    ]);
  expect(await all(s.mina)).toEqual(["allowed", "allowed", "allowed"]);
  expect(await all(s.jun)).toEqual(["NOT_FOUND", "NOT_FOUND", "NOT_FOUND"]);
  // As a session's conversation and going on from it ask, past the talk's API.
  const decided = (who: Caller) =>
    withGuestUseOpen(() =>
      Promise.all(
        (["conversation.view", "conversation.post"] as const).map((action) =>
          wouldAllow(s.authorization, who, action, {
            kind: "conversation",
            id: s.talk.conversationId,
          }),
        ),
      ),
    );
  expect(await decided(s.mina)).toEqual([true, true]);
  expect(await decided(s.jun)).toEqual([false, false]);
});
