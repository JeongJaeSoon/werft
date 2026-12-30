import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTurnId } from "@werft-ai/contracts";
import { sourceSetOf, storedSourceSet } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sessionVisibleTo } from "../access-control/index.ts";
import { createPostgresWebTaskDrafts } from "../conversations/web-task-drafts.ts";
import { createPostgresTalkToldStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";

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

type Dm = Awaited<ReturnType<typeof world.person>>;

/** The work a turn opened: whose it stays, and what it was told, from where. */
async function opened(turnId: ConversationTurnId) {
  const { rows } = await client.query<{
    message: string;
    talk: string | null;
    stays_private: boolean;
    sources: unknown;
  }>(
    `SELECT t.message, t.talk_before ->> 'text' AS talk, s.stays_private,
       t.sources
     FROM conversation_turn_sessions l
     JOIN sessions s ON s.id = l.session_id
     JOIN turns t ON t.session_id = s.id AND t.sequence = 1
     WHERE l.turn_id = $1`,
    [turnId],
  );
  const [row] = rows;
  if (row === undefined) throw new Error("nothing opened");
  const { direct, inherited } = sourceSetOf(row.sources);
  return {
    message: row.message,
    talk: row.talk,
    staysPrivate: row.stays_private,
    from: [...direct, ...inherited].map(({ place }) => place?.ts),
  };
}

/** What is kept of what a turn held, set to `told`. */
const heldAs = (turnId: ConversationTurnId, told: unknown) =>
  client.query("UPDATE conversation_turns SET told = $2 WHERE id = $1", [
    turnId,
    told as never,
  ]);

/** A turn that kept no telling of all it held. */
const UNTOLD: readonly [string, unknown][] = [
  ["nothing is kept of", null],
  [
    "more posts than are kept made up",
    { sources: { direct: [], inherited: [], overflow: true }, notes: false },
  ],
];

/**
 * Work asked for on the web and started from the draft its person accepts;
 * `told` is what is kept of what the draft's turn held.
 */
async function fromDraft(dm: Dm, goal: string, told?: unknown) {
  const { turnId } = await dm.writeOnWeb("go ahead with it");
  await dm.askedForWork(turnId);
  if (told !== undefined) await heldAs(turnId, told);
  await client.query(
    "UPDATE conversation_turns SET task_draft = $2 WHERE id = $1",
    [
      turnId,
      { goal, doneWhen: "planned", repository: null, unclear: true } as never,
    ],
  );
  expect(await work.effects(dm).spawn(turnId)).toBe("offered");
  const { rows } = await client.query<{ body: string }>(
    "SELECT body FROM web_task_drafts WHERE turn_id = $1",
    [turnId],
  );
  const draft = rows[0]?.body as string;
  expect(
    await createPostgresWebTaskDrafts(db).start({
      turnId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      conversationId: dm.conversationId,
      requesterUserId: dm.userId,
      draft,
      text: draft,
    }),
  ).toBe("started");
  expect(await work.effects(dm).spawn(turnId)).toBe("opened");
  return opened(turnId);
}

describe("[보안] who sees the work the talk opens", () => {
  const people: readonly [string, (userId: string) => Promise<unknown>][] = [
    [
      "a team member of the agent's team",
      (userId) => joinFixtureTeam(db, world.workspaceId, userId, "member"),
    ],
    [
      "a team manager of it",
      (userId) => joinFixtureTeam(db, world.workspaceId, userId, "manager"),
    ],
    [
      "a workspace owner",
      (userId) =>
        client.query(
          "UPDATE memberships SET role = 'owner' WHERE user_id = $1",
          [userId],
        ),
    ],
  ];

  test.each(people)("%s sees none of another's", async (_who, become) => {
    const dm = await world.person({ linked: false });
    const { sessionId } = await work.askedFor(dm, "look into it");
    const other = await world.person({ linked: false });
    await become(other.userId);
    const seenBy = async (userId: string) =>
      (
        await db
          .select({ id: schema.sessions.id })
          .from(schema.sessions)
          .where(
            sessionVisibleTo(db, {
              userId,
              apiKeyId: null,
              agentIds: [world.agentId],
            }),
          )
      ).map(({ id }) => id);
    expect(await seenBy(dm.userId)).toEqual([sessionId]);
    expect(await seenBy(other.userId)).toEqual([]);
  });
});

describe("[보안] work the talk opens stays its person's own", () => {
  test("where an answer it was told was given from the notes, whether or not they are there still", async () => {
    const dm = await world.person({ linked: false });
    await work.answeredFromNotes(dm, "as I said, in May");
    const { turnId } = await work.askedFor(dm, "go ahead with it");
    const made = await opened(turnId);
    expect(made.talk).toContain("as I said, in May");
    expect(made.staysPrivate).toBe(true);
  });

  test("where an answer it was told was made of a post that answer's own turn alone names", async () => {
    const dm = await world.person({ linked: false });
    const { turnId } = await dm.writeOnWeb("say it again?");
    await client.query(
      "UPDATE conversation_turns SET told = $2 WHERE id = $1",
      [
        turnId,
        {
          sources: storedSourceSet({
            direct: [],
            inherited: [
              {
                inputId: null,
                place: {
                  teamId: world.teamId,
                  channelId: "C0ELSEWHERE",
                  ts: world.nextTs(),
                },
              },
            ],
            overflow: false,
          }),
          notes: false,
        } as never,
      ],
    );
    await dm.decided(turnId, "as I said, in May");
    const next = await work.askedFor(dm, "go ahead with it");
    expect((await opened(next.turnId)).staysPrivate).toBe(true);
  });

  test.each([
    ["stays its person's", "stays_private = true", true],
    ["is as any other", "title = 'the report'", false],
  ])(
    "where it was told the result of work that %s",
    async (_name, set, staysPrivate) => {
      const dm = await world.person({ linked: false });
      const first = await work.askedFor(dm, "look into it");
      await client.query(`UPDATE sessions SET ${set} WHERE id = $1`, [
        first.sessionId,
      ]);
      await work.ended(first.sessionId, 1, "in May");
      const next = await work.askedFor(dm, "make a plan of that");
      expect((await opened(next.turnId)).staysPrivate).toBe(staysPrivate);
    },
  );

  test("where the turn was woken by what an earlier one left", async () => {
    const dm = await world.person({ linked: false });
    const armed = await dm.writeOnWeb("look again tomorrow");
    await dm.decided(armed.turnId, "I will.");
    const woken = await dm.writeOnWeb("it is time");
    await client.query(
      `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
         conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
         source_ts, due_at, state, woken_turn_id, ended_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'user', $7, '1.1',
         now() + interval '1 hour', 'woken', $8, now())`,
      [
        randomUUID(),
        world.workspaceId,
        world.agentId,
        dm.conversationId,
        armed.receipt.topicId,
        armed.turnId,
        dm.userId,
        woken.turnId,
      ],
    );
    await dm.askedForWork(woken.turnId);
    expect(await work.effects(dm).spawn(woken.turnId)).toBe("opened");
    expect((await opened(woken.turnId)).staysPrivate).toBe(true);
  });

  test("started from a draft its person accepts too", async () => {
    const dm = await world.person({ linked: false });
    await work.answeredFromNotes(dm, "as I said, in May", { notesKept: true });
    expect(await fromDraft(dm, "plan for May")).toMatchObject({
      staysPrivate: true,
    });
  });

  test.each(UNTOLD)(
    "where %s what an answer it was told was given from",
    async (_name, told) => {
      const dm = await world.person({ linked: false });
      const { turnId } = await dm.writeOnWeb("when?");
      await dm.decided(turnId, "in May");
      await heldAs(turnId, told);
      const next = await work.askedFor(dm, "go ahead with it");
      const made = await opened(next.turnId);
      expect(made.talk).toContain("in May");
      expect(made.staysPrivate).toBe(true);
    },
  );

  test.each(UNTOLD)(
    "where %s what the draft it was started from was made of",
    async (_name, told) => {
      const dm = await world.person({ linked: false });
      const made = await fromDraft(dm, "plan for May", told);
      expect(made.message).toContain("plan for May");
      expect(made.staysPrivate).toBe(true);
    },
  );
});

test("[보안] an answer made of the agent's work in another channel, or closed to guests, stays in the talk, and is judged with the thread opened after it", async () => {
  for (const [channels, closed, goes] of [
    ["{}", false, true],
    ["{}", true, false],
    ["{C0ELSEWHERE}", false, false],
    [null, false, false],
  ] as const) {
    const dm = await world.person({ linked: false });
    const told = await work.askedFor(dm, "look into it");
    await client.query(
      "UPDATE sessions SET closed_to_guests = $2, told_channel_ids = '{}' WHERE id = $1",
      [told.sessionId, closed],
    );
    const { turnId } = await dm.writeOnWeb("what did you do?");
    await client.query(
      `INSERT INTO agent_work_reads (turn_id, work_id, channel_ids)
       VALUES ($1, $2, $3)`,
      [turnId, told.sessionId, channels],
    );
    await dm.decided(turnId, "the merger plan");
    const next = await work.askedFor(dm, "go ahead with it");
    const { talk } = await opened(next.turnId);
    expect(talk?.includes("the merger plan")).toBe(goes);
    expect(
      (await createPostgresTalkToldStore(db).told(next.turnId))?.readIn,
    ).toEqual([turnId]);
  }
});

test("[보안] a draft is started with every post the turn that wrote it was told of", async () => {
  const dm = await world.person({ linked: false });
  const first = await work.askedFor(dm, "look into it");
  await work.ended(first.sessionId, 1, "in May");
  const ts = world.nextTs();
  await client.query("UPDATE turns SET sources = $2 WHERE session_id = $1", [
    first.sessionId,
    storedSourceSet({
      direct: [
        {
          inputId: null,
          place: { teamId: world.teamId, channelId: "C0ELSEWHERE", ts },
        },
      ],
      inherited: [],
      overflow: false,
    }),
  ]);
  const made = await fromDraft(dm, "plan for May");
  expect(made.staysPrivate).toBe(false);
  expect(made.from).toContain(ts);
});
