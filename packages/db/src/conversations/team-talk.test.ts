import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  clientMessageIdSchema,
  parseUserId,
  SESSION_SCOPE_VALUES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { type Caller, callerFor, InvalidCursorError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresManagingTeamStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentAdminTeams,
  conversations,
  memberships,
  memberTeamMembers,
  users,
} from "../schema.ts";
import { asks, PERMISSION } from "../testing/asking-session.ts";
import { moveToChannel } from "../testing/channel-session.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { hiddenBy } from "../testing/hiding.ts";
import { leavesWork } from "../testing/left-work.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import {
  threadIds as idsOf,
  talkLines as lines,
  teamTalkScene,
} from "../testing/team-talk.ts";
import { createPostgresConversationInputStore } from "./conversation-inputs.ts";
import { teamTalkTurn, turnClosedToAsker } from "./turn-asker.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const NOTHING = { waiting: 0, working: 0, resting: 0, ended: 0 };

const close = (sessionId: string) =>
  client.query("UPDATE sessions SET admission_state = 'closed' WHERE id = $1", [
    sessionId,
  ]);

const scene = () => teamTalkScene(db);

const refusedAs = (work: Promise<unknown>) =>
  work.then(
    () => "allowed",
    (error: { code?: string }) => error.code,
  );

describe("an agent's talk with its team", () => {
  test("is one talk of everyone in it: each message with who wrote it, the work asked for a thread they all see", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate();
    const asked = await s.work.askedFor(await s.write(mina), "sort tickets");
    await s.work.ended(asked.sessionId, 1, "Sorted.");
    const { turnId } = await (await s.write(jun)).writeOnWeb("how many?");
    await (await s.write(jun)).decided(turnId, "Twelve.");
    for (const reader of [mina, jun]) {
      const read = await s.readAs(reader);
      expect(lines(read)).toEqual(["sort tickets", "> Sorted.", "how many?"]);
      expect(
        read.items.flatMap((item) =>
          item.kind === "message"
            ? [[item.author.id, item.threads, item.turns[0]?.answer]]
            : [],
        ),
      ).toEqual([
        [
          idOf(mina),
          [{ topic_id: asked.topicId, session_id: asked.sessionId }],
          null,
        ],
        [idOf(jun), [], "Twelve."],
      ]);
      const threads = await s.threadsAs(reader);
      expect(idsOf(threads)).toEqual([asked.sessionId]);
      expect(threads.items[0]).toMatchObject({
        group: "resting",
        asked_by: { id: idOf(mina) },
        place: { kind: "talk", topic_id: asked.topicId },
      });
      expect(threads.counts).toEqual({ ...NOTHING, resting: 1 });
    }
  });

  test("tells everyone in it of work left running once it ended, whoever asked, and never news on the way", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate();
    const { sessionId } = await s.work.askedFor(await s.write(mina), "build");
    await s.work.ended(sessionId, 1, "Building.");
    await leavesWork(db, sessionId);
    await client.query(
      `UPDATE events e SET attempt_id = t.attempt_id FROM turns t
       WHERE t.id = e.turn_id AND e.session_id = $1`,
      [sessionId],
    );
    const seen = async (who: Caller) => ({
      lines: lines(await s.readAs(who)),
      group: (await s.threadsAs(who)).items[0]?.group,
    });
    await s.work.saidAfter(sessionId, 1, "Halfway.", {
      running: true,
      failed: false,
    });
    for (const who of [mina, jun]) {
      expect(await seen(who)).toEqual({
        lines: ["build", "> Building."],
        group: "working",
      });
    }
    await s.work.saidAfter(sessionId, 1, "Built.", {
      running: false,
      failed: false,
    });
    await client.query(
      `UPDATE sessions SET checkpoint_pending_reason = NULL,
         checkpoint_pending_attempt_id = NULL WHERE id = $1`,
      [sessionId],
    );
    for (const who of [mina, jun]) {
      expect(await seen(who)).toEqual({
        lines: ["build", "> Building.", "> Built."],
        group: "resting",
      });
    }
  });

  test("is open to those inside the agent alone, and to no key", async () => {
    const s = await scene();
    const { workspaceId, agentId } = s;
    const mina = await s.teammate();
    await (await s.write(mina)).writeOnWeb("hello");
    const inWorkspace = (role: WorkspaceRole) => person(db, workspaceId, role);
    const added = await s.anotherTeam();
    await db
      .insert(agentAdminTeams)
      .values({ workspaceId, agentId, teamId: added.teamId });
    const named = await inWorkspace("member");
    await db
      .insert(agentAdmins)
      .values({ workspaceId, agentId, userId: idOf(named) });
    const left = await s.teammate();
    await db
      .update(memberTeamMembers)
      .set({ removedAt: new Date() })
      .where(eq(memberTeamMembers.userId, idOf(left)));
    const key = callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      randomUUID(),
    );
    const seen = async (who: Caller) => [
      await refusedAs(s.readAs(who)),
      await refusedAs(s.threadsAs(who)),
      await refusedAs(s.postAs(who, "me too")),
    ];
    const everything = (answer: string) => [answer, answer, answer];
    expect(await seen(await s.teammate("manager"))).toEqual(
      everything("allowed"),
    );
    expect(await seen(added.lead)).toEqual(everything("allowed"));
    expect(await seen(named)).toEqual(everything("allowed"));
    expect(await seen(await inWorkspace("owner"))).toEqual(
      everything("allowed"),
    );
    expect(await seen(await inWorkspace("member"))).toEqual(
      everything("NOT_FOUND"),
    );
    expect(await seen(left)).toEqual(everything("NOT_FOUND"));
    expect(await seen(key)).toEqual(everything("FORBIDDEN"));
  });

  test("is none of the assistant's, which is in no team", async () => {
    const s = await teamTalkScene(db, { kind: "assistant" });
    for (const who of [
      await s.teammate("manager"),
      await person(db, s.workspaceId, "owner"),
    ]) {
      expect(await refusedAs(s.readAs(who))).toBe("NOT_FOUND");
      expect(await refusedAs(s.postAs(who, "hello"))).toBe("NOT_FOUND");
    }
  });

  test("answers who is outside the same before the first message", async () => {
    const s = await scene();
    const outsider = await person(db, s.workspaceId, "member");
    const mina = await s.teammate();
    expect(await refusedAs(s.readAs(outsider))).toBe("NOT_FOUND");
    expect(await refusedAs(s.threadsAs(outsider))).toBe("NOT_FOUND");
    expect(await refusedAs(s.postAs(outsider, "hello"))).toBe("NOT_FOUND");
    const read = await s.readAs(mina);
    expect(read).toMatchObject({
      team: { id: await fixtureTeam(db, s.workspaceId) },
      topic_id: null,
      items: [],
      open: false,
      next_cursor: null,
    });
    expect(await s.threadsAs(mina)).toEqual({
      items: [],
      next_cursor: null,
      counts: NOTHING,
    });
    expect(
      await db.$count(
        conversations,
        and(
          eq(conversations.agentId, s.agentId),
          eq(conversations.kind, "team"),
        ),
      ),
    ).toBe(0);
  });

  test("is another talk for another team, and the one before again once its team is back", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const { receipt } = await (await s.write(mina)).writeOnWeb("ours alone");
    expect((await s.readAs(mina)).topic_id).toBe(receipt.topicId);
    const others = await s.anotherTeam();
    await s.manage(others.teamId);
    expect(await refusedAs(s.readAs(mina))).toBe("NOT_FOUND");
    expect(await refusedAs(s.threadsAs(mina))).toBe("NOT_FOUND");
    expect(await refusedAs(s.postAs(mina, "still me"))).toBe("NOT_FOUND");
    expect(await s.readAs(others.lead)).toMatchObject({
      team: { id: others.teamId },
      topic_id: null,
      items: [],
    });
    await (await s.write(others.lead)).writeOnWeb("a new start");
    expect(lines(await s.readAs(others.lead))).toEqual(["a new start"]);
    await s.manage(await fixtureTeam(db, s.workspaceId));
    expect(lines(await s.readAs(mina))).toEqual(["ours alone"]);
    expect(await refusedAs(s.readAs(others.lead))).toBe("NOT_FOUND");
  });

  test("is told of before the team changes to those who may read it, and to a guest the same whatever it holds", async () => {
    const s = await scene();
    const mina = await s.teammate("manager");
    const owner = await person(db, s.workspaceId, "owner");
    const first = await fixtureTeam(db, s.workspaceId);
    const others = await s.anotherTeam();
    const member = { agentIds: [], privateChannels: [] };
    const guest = { ...member, guest: { publicIn: [], dms: true } };
    const told = async (
      teamId: string,
      sees: typeof member | typeof guest | null = member,
      agentId: string = s.agentId,
    ) => {
      const seen = await createPostgresManagingTeamStore(db).preview({
        actor: acting(owner),
        agentId,
        teamId,
        ...(sees && { sees }),
      });
      if (seen.outcome !== "preview") throw new Error(seen.outcome);
      return seen.preview;
    };
    const toGuest = await told(others.teamId, guest);
    expect("team_talks" in toGuest).toBe(false);
    expect((await told(others.teamId)).team_talks).toEqual({
      from: false,
      to: false,
    });

    const { receipt } = await (await s.write(mina)).writeOnWeb("ours");
    expect((await told(others.teamId)).team_talks).toEqual({
      from: true,
      to: false,
    });
    await s.manage(others.teamId);
    expect((await told(first)).team_talks).toEqual({ from: false, to: true });
    const theirs = await s.work.askedFor(
      await s.write(others.lead),
      "a new start",
    );
    expect((await told(first)).team_talks).toEqual({ from: true, to: true });
    const beside = await releaseAgent(
      db,
      await makeFixtureRelease(db, { workspaceId: s.workspaceId }),
    );
    expect(
      (await told(others.teamId, member, beside.agentId)).team_talks,
    ).toEqual({ from: false, to: false });

    await s.manage(first);
    for (const unread of [guest, null]) {
      expect(await told(others.teamId, unread)).toStrictEqual(toGuest);
    }
    await hiddenBy(db, s, owner, receipt.topicId);
    expect((await told(others.teamId)).team_talks).toEqual({
      from: false,
      to: true,
    });
    // Its one message went to a thread that is hidden since.
    await hiddenBy(db, s, owner, theirs.topicId);
    expect((await told(others.teamId)).team_talks).toEqual({
      from: false,
      to: false,
    });
  });

  test("tells nothing of a thread the reader may no longer see", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate();
    const asked = await s.work.askedFor(await s.write(mina), "sort tickets");
    await s.work.ended(asked.sessionId, 1, "Sorted.");
    const before = await s.readAs(jun);
    expect(lines(before)).toEqual(["sort tickets", "> Sorted."]);
    await s.keepToSelf(mina, asked.sessionId);
    const read = await s.readAs(jun);
    expect(lines(read)).toEqual(["sort tickets"]);
    expect(read.items[0]).toMatchObject({ threads: [] });
    expect(JSON.stringify(read)).not.toContain(asked.sessionId);
    expect(JSON.stringify(read)).not.toContain(asked.topicId);
    expect(await s.threadsAs(jun)).toEqual({
      items: [],
      next_cursor: null,
      counts: NOTHING,
    });
    expect(idsOf(await s.threadsAs(mina))).toEqual([asked.sessionId]);
    expect(lines(await s.readAs(mina))).toEqual(["sort tickets", "> Sorted."]);
  });

  test("fills each page with what the reader sees, however much lies between that they do not", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate();
    const talk = await s.write(mina);
    const said: string[] = [];
    for (const name of ["a", "b", "c", "d", "e", "f"]) {
      const asked = await s.work.askedFor(talk, name);
      await s.work.ended(asked.sessionId, 1, `${name} is done.`);
      said.push(name);
      if (name === "a" || name === "f") said.push(`> ${name} is done.`);
      else await s.keepToSelf(mina, asked.sessionId);
    }
    const pages: (string | null)[][] = [];
    let cursor: string | undefined;
    do {
      const page = await s.readAs(jun, { limit: 3, ...(cursor && { cursor }) });
      pages.unshift(lines(page));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    expect(pages.flat()).toEqual(said);
    expect(pages.map((page) => page.length)).toEqual([2, 3, 3]);
  });
});

describe("the threads of an agent's talk with its team", () => {
  test("wait for who may answer first, then are worked on, then rest, then are over", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const talk = await s.write(mina);
    const rests = await s.work.askedFor(talk, "one");
    await s.work.ended(rests.sessionId, 1, "Done.");
    const over = await s.work.askedFor(talk, "over");
    await s.work.ended(over.sessionId, 1, "Done.");
    await close(over.sessionId);
    const waits = await s.work.askedFor(talk, "two");
    await asks(db, waits.sessionId, PERMISSION);
    const queued = await s.work.askedFor(talk, "three");
    const threads = await s.threadsAs(mina);
    expect(
      threads.items.map(({ session, group }) => [session.id, group]),
    ).toEqual([
      [waits.sessionId, "waiting"],
      [queued.sessionId, "working"],
      [rests.sessionId, "resting"],
      [over.sessionId, "ended"],
    ]);
    expect(threads.counts).toEqual({
      waiting: 1,
      working: 1,
      resting: 1,
      ended: 1,
    });
    for (const [group, id] of [
      ["waiting", waits.sessionId],
      ["working", queued.sessionId],
      ["resting", rests.sessionId],
      ["ended", over.sessionId],
    ] as const) {
      const alone = await s.threadsAs(mina, { group });
      expect(idsOf(alone)).toEqual([id]);
      expect(alone.counts).toEqual(threads.counts);
    }
    // Whoever is of the team may answer it, so it waits for each of them.
    expect((await s.threadsAs(await s.teammate())).counts).toEqual(
      threads.counts,
    );
  });

  test("hold the work of a public channel by its name, and none of a private one, a DM, or no conversation", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate();
    const inPublic = await s.session(mina, "workspace");
    await moveToChannel(db, inPublic, "public_channel");
    const inPrivate = await s.session(mina, "workspace");
    await moveToChannel(db, inPrivate, null);
    await s.session(mina, "workspace");
    const dm = await s.person({
      linked: false,
      userId: parseUserId(idOf(jun)),
    });
    await s.work.askedFor(dm, "mine alone");
    for (const who of [mina, jun]) {
      const threads = await s.threadsAs(who);
      expect(idsOf(threads)).toEqual([inPublic]);
      expect(threads.items[0]?.place).toMatchObject({
        kind: "channel",
        name: "deploys",
      });
      expect(threads.counts).toEqual({ ...NOTHING, working: 1 });
      expect(JSON.stringify(threads)).not.toContain(inPrivate);
    }
  });

  test("are paged over every group, with no page, count or end that tells of one left out", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate();
    const talk = await s.write(mina);
    const shown: string[] = [];
    for (const name of ["a", "b", "c", "d", "e"]) {
      const asked = await s.work.askedFor(talk, name);
      if (name !== "e") await s.work.ended(asked.sessionId, 1, "Done.");
      if (name === "a" || name === "b") await close(asked.sessionId);
      if (name === "b" || name === "d") {
        await s.keepToSelf(mina, asked.sessionId);
      } else {
        shown.unshift(asked.sessionId);
      }
    }
    const read: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await s.threadsAs(jun, { limit: 1, cursor });
      expect(page.counts).toEqual({
        waiting: 0,
        working: 1,
        resting: 1,
        ended: 1,
      });
      read.push(...idsOf(page));
      cursor = page.next_cursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined);
    expect(read).toEqual(shown);
    expect(pages).toBe(3);
    // Full, though one left out lies between the two.
    expect(idsOf(await s.threadsAs(jun, { limit: 2 }))).toEqual(
      shown.slice(0, 2),
    );
    expect(
      await s.threadsAs(jun, { cursor: "not one" }).catch((error) => error),
    ).toBeInstanceOf(InvalidCursorError);
  });
});

describe("what was asked in a talk that closed to its writer since", () => {
  const closings: [
    string,
    /** What they are told when they write again. */
    string,
    (s: Awaited<ReturnType<typeof scene>>, who: Caller) => Promise<unknown>,
  ][] = [
    [
      "as another team has the agent",
      "talk_closed",
      async (s) => s.manage((await s.anotherTeam()).teamId),
    ],
    [
      "as they left the team",
      "talk_closed",
      (_, who) =>
        db
          .update(memberTeamMembers)
          .set({ removedAt: new Date() })
          .where(eq(memberTeamMembers.userId, idOf(who))),
    ],
    [
      "as their account was turned off",
      "not_member",
      (_, who) =>
        db
          .update(users)
          .set({ disabledAt: new Date() })
          .where(eq(users.id, idOf(who))),
    ],
    [
      "as they lost the workspace",
      "not_member",
      (_, who) =>
        db
          .update(memberships)
          .set({ disabledAt: new Date() })
          .where(eq(memberships.userId, idOf(who))),
    ],
  ];

  test.each(closings)(
    "%s, gets no turn, runs none that waits, and starts no work",
    async (_, told, close) => {
      const s = await scene();
      await s.teammate("manager");
      const mina = await s.teammate();
      const talk = await s.write(mina);
      const waiting = await talk.writeOnWeb("sort tickets");
      const asking = await talk.writeOnWeb("and label them");
      await talk.askedForWork(asking.turnId);
      expect(await turnClosedToAsker(db, waiting.turnId)).toBe(false);

      await close(s, mina);
      expect(await turnClosedToAsker(db, waiting.turnId)).toBe(true);
      expect(await talk.writeOnWeb("hello?").catch(String)).toContain(told);
      expect(
        await s.work.effects(talk).spawn(asking.turnId).catch(String),
      ).toContain(told === "talk_closed" ? told : "refused");
      expect(await s.work.threadsOf(talk)).toEqual([]);
    },
  );
});

describe("whose message a turn in the talk answers", () => {
  test("is its writer by the name they go by now, and nobody's for a turn of a one-to-one talk", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const { turnId } = await (await s.write(mina)).writeOnWeb("hello");
    const named = (displayName: string) =>
      db
        .update(users)
        .set({ displayName })
        .where(eq(users.id, idOf(mina)));
    await named("Mina");
    expect(await teamTalkTurn(db, turnId)).toEqual({ writer: "Mina" });
    await named("Mina Kim");
    expect(await teamTalkTurn(db, turnId)).toEqual({ writer: "Mina Kim" });

    const dm = await s.person({ linked: false });
    const alone = await dm.writeOnWeb("hello");
    expect(await teamTalkTurn(db, alone.turnId)).toBeNull();
    expect(await teamTalkTurn(db, randomUUID())).toBeNull();
  });
});

describe("a message to an agent in its talk with its team", () => {
  test("is kept once under its key and starts one turn, whatever the agent's one-to-one setting", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const key = randomUUID();
    const first = await s.postAs(mina, "hello", key);
    expect(first.not_started).toBeNull();
    expect(await s.postAs(mina, "hello", key)).toEqual(first);
    expect(await refusedAs(s.postAs(mina, "another", key))).toBe(
      "IDEMPOTENCY_CONFLICT",
    );
    expect(s.started.map(({ inputId }) => inputId)).toEqual([
      first.id,
      first.id,
    ]);
    expect(s.started[0]).toMatchObject({
      conversationKind: "team",
      requesterUserId: idOf(mina),
    });
    const read = await s.readAs(mina);
    expect(lines(read)).toEqual(["hello"]);
    // Never the one-to-one setting, which says nothing of this talk.
    expect(read.items[0]).toMatchObject({
      not_started: { reason: "no_active_settings" },
    });
  });

  test("is refused under a key its writer used in another conversation with the agent", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const inputs = createPostgresConversationInputStore(db);
    const dm = await s.person({
      linked: false,
      userId: parseUserId(idOf(mina)),
    });
    const inDm = (key: string) =>
      inputs.takeWebInput({
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        requesterUserId: idOf(mina),
        conversationId: dm.conversationId,
        topicId: null,
        clientMessageId: clientMessageIdSchema.parse(key),
        body: "hello",
      });
    const key = randomUUID();
    const taken = await inDm(key);
    if (taken.outcome !== "taken") throw new Error(taken.outcome);
    const refused = await s.postAs(mina, "hello", key).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    const { message, details } = refused as Error & { details?: unknown };
    const told = JSON.stringify([message, details]);
    for (const of of [taken.receipt.inputId, taken.receipt.topicId, "hello"]) {
      expect(told).not.toContain(of);
    }
    expect((await s.readAs(mina)).items).toEqual([]);
    expect(s.started).toEqual([]);
    // Each conversation answers the key it took, and the DM none of the talk's.
    expect((await inDm(key)).outcome).toBe("replayed");
    const ours = randomUUID();
    await s.postAs(mina, "hello", ours);
    expect(await inDm(ours)).toEqual({ outcome: "topic_mismatch" });
  });
});
