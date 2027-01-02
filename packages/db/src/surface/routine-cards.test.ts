import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  RoutineLocalTime,
  SessionId,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  callerFor,
  createRoutineCards,
  createRoutineCardViews,
  createRoutineService,
  type RoutineCard,
  type RoutineCardStore,
  type RoutineRecord,
  type RoutineRequest,
  type SurfaceRoutineCard,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { takeWords } from "../conversations/index.ts";
import { createPostgresTeamTalkReadStore } from "../conversations/team-talk-reads.ts";
import {
  createPostgresAgentBudgetStore,
  createPostgresAgentGitHubStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresSurfaceBindingStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/index.ts";
import * as schema from "../schema.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import {
  createPostgresRoutineCardStore,
  routineCardDedupeKey,
} from "./routine-cards.ts";

// What a person asks for in words goes up as a card and nothing else happens;
// whoever presses it is judged by the console's own service, and what is done
// settles the card in the same transaction.

const DAY = 24 * 60 * 60 * 1000;

describe("a routine's card", () => {
  let client: PGlite;
  let db: Database;
  let world: RoutineWorld;
  let cards: RoutineCardStore;
  let allowed: Set<string>;
  let user: string;
  const binding = crypto.randomUUID();

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await routineWorld(db);
    cards = createPostgresRoutineCardStore(db);
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO users (id, email, display_name) VALUES (gen_random_uuid(), 'ada@example.com', 'Ada') RETURNING id",
    );
    user = rows[0]?.id as string;
    // A manager of the team that manages the agent, as a save asks once more.
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [world.workspaceId, user],
    );
    await client.query(
      `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
       SELECT gen_random_uuid(), $1, managing_team_id, $2, 'manager' FROM agents WHERE id = $3`,
      [world.workspaceId, user, world.agentId],
    );
  }, 60_000);
  afterAll(() => client.close());
  beforeEach(async () => {
    allowed = new Set([
      "agent.read",
      "routine.resume",
      "routine.pause",
      "session.submit",
    ]);
    await client.exec("DELETE FROM slack_outbox; DELETE FROM routine_cards;");
  });

  const authorization: AuthorizationPolicy = {
    authorize: async ({ action }: AuthorizationRequest) =>
      (allowed.has(action)
        ? { outcome: "allow", reason_code: "ok", effective_scopes: [] }
        : {
            outcome: "deny",
            reason_code: "role",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision,
    conversationViewerOf: async (subject, _ownerScope, agentIds) => ({
      userId: subject.principal?.id ?? null,
      agentIds: [...agentIds],
      presentIn: [],
    }),
  };

  const console_ = (store: ReturnType<typeof createPostgresRoutineStore>) =>
    createRoutineService({
      authorization,
      store,
      bindings: {
        ...createPostgresSurfaceBindingStore(db),
        findBinding: async (workspaceId: string, id: string) =>
          workspaceId === world.workspaceId && id === binding
            ? {
                id,
                agentId: world.agentId,
                installationId: world.installationId,
                channelId: "C1",
                channelKind: "public_channel",
                revokedAt: null,
              }
            : null,
      },
      github: createPostgresAgentGitHubStore(db),
      workspaceMcp: createPostgresAgentWorkspaceMcpStore(db),
      budgets: createPostgresAgentBudgetStore(db),
      members: {
        answerMembership: async () => "member",
        cachedMembership: async () => "member",
        forOneRead: () => ({
          answerMembership: async () => "member",
          cachedMembership: async () => "member",
        }),
      },
      channelNames: async () => new Set<string>(),
      threads: { find: async () => "found" },
      sharingOf: async () => null,
      guestsIn: async () => "absent",
      teamTalk: createPostgresTeamTalkReadStore(db).teamTalk,
      watchChannel: async () => "not_in_channel",
      runs: {
        placeOf: async () => ({ block: null }),
        watched: async () => ({ unreadable: [] }),
        packageUpdates: async () => ({ block: "unchanged" }),
      },
    } as unknown as Parameters<typeof createRoutineService>[0]);

  const parts = () => {
    const routines = createPostgresRoutineStore(db);
    return {
      cards,
      routines,
      consoleOver: console_,
      console: console_(routines),
    };
  };
  const service = () => createRoutineCards(parts());

  const caller = () =>
    callerFor(
      userPrincipal(user, world.workspaceId, "member"),
      { kind: "web" },
      crypto.randomUUID(),
    );

  const routineOf = (overrides: Parameters<typeof routineInput>[1] = {}) =>
    createPostgresRoutineStore(db).create(
      routineInput(world, { nextRunAt: Date.now() + DAY, ...overrides }),
    );
  const now = async (routine: RoutineRecord) => {
    const found = await createPostgresRoutineStore(db).find(
      world.workspaceId,
      routine.id,
    );
    if (found === null) throw new Error("no routine");
    return found;
  };

  const place = (turnSequence = 1) => ({
    sessionId: world.sessionId,
    turnSequence,
  });
  const offered = async (request: RoutineRequest) => {
    const offer = await service().offer(caller(), request);
    if (offer.outcome !== "shown") throw new Error(offer.reason);
    return offer;
  };
  const press = (card: RoutineCard, version = card.version) =>
    service().press(caller(), card.id, version);

  const posts = async (card: RoutineCard) =>
    (
      await client.query<{
        kind: string;
        settle_state: string | null;
        card: SurfaceRoutineCard;
      }>(
        `SELECT kind, settle_state, body -> 'routine_card' AS card
         FROM slack_outbox WHERE dedupe_key = $1`,
        [routineCardDedupeKey(card.id)],
      )
    ).rows;
  const receipts = async (routine: RoutineRecord) =>
    (
      await client.query<{ operation: string; result: unknown }>(
        `SELECT operation, result FROM receipts
         WHERE target_ref->'resource'->>'id' = $1 ORDER BY operation`,
        [routine.id],
      )
    ).rows;

  const TEN = { kind: "daily" as const, time: "10:00" as RoutineLocalTime };

  test("goes up in the thread it was asked for in, with the routine as it is and as it would be, and changes nothing", async () => {
    const routine = await routineOf();
    const { card, edited } = await offered({
      act: "change",
      place: place(),
      routineId: routine.id,
      changes: { schedule: TEN },
    });
    expect(edited).toBe(false);
    expect(await now(routine)).toEqual(routine);
    expect(await posts(card)).toMatchObject([
      {
        kind: "routine_notice",
        card: {
          act: "change",
          version: 1,
          before: { schedule: { time: "09:00" } },
          after: {
            name: routine.name,
            instructions: routine.instructions,
            schedule: { time: "10:00" },
          },
          // The card is already where its results go.
          channel_id: null,
        },
      },
    ]);
  });

  test.each([
    ["name", { name: "weekly" }],
    ["instructions", { instructions: "list this week's" }],
    ["schedule", { schedule: TEN }],
    ["time zone", { timeZone: "UTC" }],
  ] as const)(
    "pressed, saves the %s it shows and leaves the rest",
    async (_, changes) => {
      const routine = await routineOf();
      const { card } = await offered({
        act: "change",
        place: place(),
        routineId: routine.id,
        changes,
      });
      expect((await press(card)).outcome).toBe("done");
      const { name, instructions, schedule, timeZone } = { ...routine };
      expect(await now(routine)).toMatchObject({
        name,
        instructions,
        schedule,
        timeZone,
        ...changes,
        revision: 1,
      });
    },
  );

  test("asked for again, is the one card changed: what it changed before stays, and the button seen first does nothing", async () => {
    const routine = await routineOf();
    const change = (
      changes: Extract<RoutineRequest, { act: "change" }>["changes"],
      turn: number,
    ) =>
      offered({
        act: "change",
        place: place(turn),
        routineId: routine.id,
        changes,
      });
    const first = await change({ schedule: TEN }, 1);
    const second = await change({ name: "weekly" }, 2);
    expect([second.edited, second.card.id]).toEqual([true, first.card.id]);
    expect(
      await cards.listOf(world.workspaceId, { sessionId: world.sessionId }),
    ).toHaveLength(1);
    expect(await posts(first.card)).toMatchObject([
      { settle_state: "due", card: { version: 2, after: { name: "weekly" } } },
    ]);
    expect((await press(first.card)).outcome).toBe("changed");
    expect((await now(routine)).revision).toBe(0);
    expect((await press(second.card)).outcome).toBe("done");
    expect(await now(routine)).toMatchObject({ name: "weekly", schedule: TEN });
  });

  test("is told of under its session's own number for the turn, listed and pressed, not under the turn's row id", async () => {
    await client.query(
      `INSERT INTO turns (id, session_id, sequence, message, status)
       OVERRIDING SYSTEM VALUE VALUES (2387, $1, 3, 'every week', 'completed')`,
      [world.sessionId],
    );
    const views = createRoutineCardViews({
      cards,
      press: service().press,
      readable: async () => {},
      isGuest: async () => false,
      channelNamed: async () => null,
    });
    const { card } = await offered({
      act: "run_now",
      place: place(3),
      routineId: (await routineOf()).id,
    });
    const { items } = await views.list(caller(), {
      session_id: world.sessionId as SessionId,
    });
    expect(items.map(({ id, turn_id }) => [id, turn_id])).toEqual([
      [card.id, "3"],
    ]);
    expect(
      (await views.press(caller(), card.id, card.version)).card,
    ).toMatchObject({ turn_id: "3", state: "done" });
  });

  const making = (): RoutineRequest => ({
    act: "make",
    agentId: world.agentId,
    place: place(),
    words: {
      name: "morning summary",
      instructions: "sum up yesterday",
      schedule: TEN,
      timeZone: "Asia/Seoul",
    },
    target: {
      bindingId: binding,
      channelId: "C1",
      threadTs: null,
      runTokenMax: null,
    },
  });
  const made = async () =>
    (
      await createPostgresRoutineStore(db).list(
        world.workspaceId,
        world.agentId,
      )
    ).filter(({ name }) => name === "morning summary");

  test("makes a routine when it is pressed, once for two presses at once, as whoever pressed", async () => {
    const { card } = await offered(making());
    expect(await made()).toEqual([]);
    const outcomes = await Promise.all([press(card), press(card)]);
    expect(outcomes.map(({ outcome }) => outcome).sort()).toEqual([
      "done",
      "over",
    ]);
    const [routine, ...more] = await made();
    expect(more).toEqual([]);
    expect(routine).toMatchObject({
      createdByUserId: user,
      instructions: "sum up yesterday",
      schedule: TEN,
      channelId: "C1",
    });
    expect(await cards.find(world.workspaceId, card.id)).toMatchObject({
      state: "done",
      routineId: routine?.id,
      decidedByUserId: user,
    });
  });

  test("[보안] of a new routine is not put up for one who could not make it, and makes none for a presser who could not", async () => {
    const before = await made();
    const { card } = await offered(making());
    allowed.delete("session.submit");
    expect(await service().offer(caller(), making())).toEqual({
      outcome: "refused",
      reason: "no_right",
    });
    await expect(press(card)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await made()).toEqual(before);
    expect((await cards.find(world.workspaceId, card.id))?.state).toBe("open");
  });

  const UPDATE = {
    work_id: crypto.randomUUID(),
    channel_ids: ["C1"],
    told_words: true,
  };

  test("[보안] of a routine no guest is to know of goes up for members alone, and no other card does", async () => {
    for (const toldUpdates of [[UPDATE], []]) {
      const routine = await routineOf({ toldUpdates });
      const { card } = await offered({
        act: "stop",
        place: place(),
        routineId: routine.id,
      });
      const closed = toldUpdates.length > 0;
      expect(card.closedToGuests).toBe(closed);
      const { rows } = await client.query<{ alone: boolean | null }>(
        "SELECT (body -> 'members_only')::boolean AS alone FROM slack_outbox WHERE dedupe_key = $1",
        [routineCardDedupeKey(card.id)],
      );
      expect(rows).toEqual([{ alone: closed || null }]);
    }
  });

  test.each(["conversation", "session"])(
    "[보안] asked for in a %s told of a package update, puts no new words into a routine guests may read, and still changes its times",
    async (where) => {
      // Neither the talk nor the work told of has rows of its own here.
      await client.exec("SET session_replication_role = replica");
      try {
        const turnId = crypto.randomUUID();
        const told =
          where === "session"
            ? place()
            : { topicId: crypto.randomUUID(), turnId };
        const routine = await routineOf();
        const closed = await routineOf({ toldUpdates: [UPDATE] });
        const outcomes = async () => {
          const offers: RoutineRequest[] = [
            { ...making(), place: told },
            ...(
              [
                [routine, { name: "weekly" }],
                [routine, { instructions: "other" }],
                [routine, { schedule: TEN }],
                [closed, { name: "weekly" }],
              ] as const
            ).map(([{ id }, changes]) => ({
              act: "change" as const,
              place: told,
              routineId: id,
              changes,
            })),
          ];
          const said: string[] = [];
          for (const request of offers) {
            const offer = await service().offer(caller(), request);
            said.push(
              offer.outcome === "refused" ? offer.reason : offer.outcome,
            );
          }
          return said;
        };
        expect(await outcomes()).toEqual(Array(5).fill("shown"));
        await takeWords(
          db,
          where === "session" ? { sessionId: world.sessionId } : { turnId },
          { sessions: [], routines: [closed.id] },
        );
        expect(await outcomes()).toEqual([
          "holds_update",
          "holds_update",
          "holds_update",
          "shown",
          "shown",
        ]);
      } finally {
        await client.exec(`DELETE FROM agent_work_reads;
          UPDATE sessions SET closed_to_guests = false, told_channel_ids = NULL;
          SET session_replication_role = origin;`);
      }
    },
  );

  test("pressed twice at once, is done once", async () => {
    const routine = await routineOf();
    const { card } = await offered({
      act: "change",
      place: place(),
      routineId: routine.id,
      changes: { name: "weekly" },
    });
    const outcomes = await Promise.all([press(card), press(card)]);
    expect(outcomes.map(({ outcome }) => outcome).sort()).toEqual([
      "done",
      "over",
    ]);
    expect((await now(routine)).revision).toBe(1);
    expect(await receipts(routine)).toHaveLength(1);
  });

  test("of a routine saved elsewhere since, saves nothing and shows it as it is now, to be pressed again", async () => {
    const routine = await routineOf();
    const { card } = await offered({
      act: "change",
      place: place(),
      routineId: routine.id,
      changes: { schedule: TEN },
    });
    await console_(createPostgresRoutineStore(db)).edit(caller(), routine.id, {
      name: "renamed",
      instructions: routine.instructions,
      schedule: { kind: "daily", time: "09:00" },
      time_zone: routine.timeZone,
      revision: 0,
    });
    const pressed = await press(card);
    expect(pressed).toMatchObject({
      outcome: "changed",
      card: { version: 2, state: "open", before: { name: "renamed" } },
    });
    expect((await now(routine)).schedule.time).toBe("09:00" as never);
    expect((await press(pressed.card)).outcome).toBe("done");
    expect(await now(routine)).toMatchObject({
      name: "renamed",
      schedule: TEN,
    });
  });

  test.each(["run_now", "resume"] as const)(
    "to %s a routine saved elsewhere since does not, and shows it anew",
    async (act) => {
      const routine = await routineOf();
      if (act === "resume") {
        const store = createPostgresRoutineStore(db);
        await console_(store).pause(caller(), routine.id);
      }
      const before = await receipts(routine);
      const { card } = await offered({
        act,
        place: place(),
        routineId: routine.id,
      });
      await client.query(
        "UPDATE routines SET name = 'renamed', revision = revision + 1 WHERE id = $1",
        [routine.id],
      );
      expect(await press(card)).toMatchObject({
        outcome: "changed",
        card: { state: "open", version: 2, before: { name: "renamed" } },
      });
      expect(await receipts(routine)).toEqual(before);
    },
  );

  test("takes a channel's routine to the agent's talk with its team, and says so where it was asked for", async () => {
    const routine = await routineOf();
    const { rows } = await client.query<{ id: string }>(
      "SELECT managing_team_id AS id FROM agents WHERE id = $1",
      [world.agentId],
    );
    const talkTeamId = rows[0]?.id as string;
    const change = (team: string): RoutineRequest => ({
      act: "change",
      place: place(),
      routineId: routine.id,
      changes: { talkTeamId: team },
    });
    expect(
      await service().offer(caller(), change(crypto.randomUUID())),
    ).toEqual({ outcome: "refused", reason: "no_right" });
    const { card } = await offered(change(talkTeamId));
    expect((await posts(card))[0]?.card).toMatchObject({ in_team_talk: true });
    expect((await now(routine)).channelId).toBe("C1");
    expect((await press(card)).outcome).toBe("done");
    expect(await now(routine)).toMatchObject({
      channelId: null,
      threadTs: null,
      talk: { teamId: talkTeamId, byUserId: user },
      state: "on",
    });
  });

  test("asked for again as it is pressed, does not do what it said before", async () => {
    const routine = await routineOf();
    const asked = (name: string) =>
      offered({
        act: "change",
        place: place(),
        routineId: routine.id,
        changes: { name },
      });
    const first = await asked("weekly");
    await asked("monthly");
    let reads = 0;
    const pressing = createRoutineCards({
      ...parts(),
      cards: {
        ...cards,
        find: async (workspaceId, id) =>
          reads++ === 0 ? first.card : cards.find(workspaceId, id),
      },
    });
    const { outcome } = await pressing.press(
      caller(),
      first.card.id,
      first.card.version,
    );
    expect(outcome).toBe("changed");
    expect(await now(routine)).toEqual(routine);
  });

  test("[보안] pressed by one the console refuses, changes nothing and stays up for one it does not", async () => {
    const routine = await routineOf();
    const { card } = await offered({
      act: "change",
      place: place(),
      routineId: routine.id,
      changes: { name: "weekly" },
    });
    allowed.delete("routine.resume");
    await expect(press(card)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await now(routine)).toEqual(routine);
    expect((await cards.find(world.workspaceId, card.id))?.state).toBe("open");
    allowed.add("routine.resume");
    expect((await press(card)).outcome).toBe("done");
  });

  test("[보안] pressed by one who holds the right no more as it is saved, changes nothing and stays up", async () => {
    const routine = await routineOf();
    const { card } = await offered({
      act: "change",
      place: place(),
      routineId: routine.id,
      changes: { name: "weekly" },
    });
    const become = (role: "member" | "manager") =>
      client.query(
        "UPDATE member_team_members SET role = $1 WHERE user_id = $2",
        [role, user],
      );
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL session_replication_role = replica");
      await become("member");
      await client.query("COMMIT");
      await expect(press(card)).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await become("manager");
    }
    expect(await now(routine)).toEqual(routine);
    expect((await cards.find(world.workspaceId, card.id))?.state).toBe("open");
    expect((await press(card)).outcome).toBe("done");
  });

  test("[보안] is not put up for one who could not do it in the console", async () => {
    const routine = await routineOf();
    allowed.delete("routine.resume");
    allowed.delete("routine.pause");
    allowed.delete("session.submit");
    const acts = ["stop", "run_now", "resume"] as const;
    const requests: RoutineRequest[] = [
      ...acts.map((act) => ({ act, place: place(), routineId: routine.id })),
      {
        act: "change",
        place: place(),
        routineId: routine.id,
        changes: { name: "weekly" },
      },
    ];
    for (const request of requests) {
      expect(await service().offer(caller(), request)).toEqual({
        outcome: "refused",
        reason: "no_right",
      });
    }
    expect(
      await cards.listOf(world.workspaceId, { sessionId: world.sessionId }),
    ).toEqual([]);
  });

  test("one card stops a routine, one turns it back on and one runs it once; each receipt says it was a button, where it was asked for and by whom it was pressed", async () => {
    const routine = await routineOf();
    for (const act of ["stop", "resume", "run_now"] as const) {
      const { card } = await offered({
        act,
        place: place(),
        routineId: routine.id,
      });
      expect((await press(card)).outcome).toBe("done");
      expect(await cards.find(world.workspaceId, card.id)).toMatchObject({
        state: "done",
        decidedByUserId: user,
      });
    }
    const asked = {
      how: "button",
      agent_id: world.agentId,
      session_id: world.sessionId,
      card_id: expect.any(String),
    };
    expect(await receipts(routine)).toMatchObject([
      { operation: "pause_routine", result: { asked } },
      { operation: "resume_routine", result: { asked } },
      { operation: "run_routine", result: { asked } },
    ]);
  });

  test("an edit's receipt has the times as they were and are, and says the name and instructions changed without a word of them", async () => {
    const routine = await routineOf();
    const { card } = await offered({
      act: "change",
      place: place(),
      routineId: routine.id,
      changes: { name: "weekly", instructions: "other words", schedule: TEN },
    });
    await press(card);
    const [receipt] = await receipts(routine);
    expect(receipt).toMatchObject({
      operation: "edit_routine",
      result: {
        changed: ["name", "instructions", "schedule"],
        before: { schedule: { time: "09:00" } },
        after: { schedule: { time: "10:00" } },
      },
    });
    for (const words of [routine.name, "weekly", "other words"]) {
      expect(JSON.stringify(receipt)).not.toContain(words);
    }
  });

  test("said, not pressed: done at once, no card, and the receipt says so", async () => {
    const routine = await routineOf();
    const asked = { agentId: world.agentId, place: place() };
    for (const act of ["run_now", "stop"] as const) {
      expect(await service().doNow(caller(), act, routine.id, asked)).toEqual({
        outcome: "done",
      });
    }
    expect((await now(routine)).state).toBe("paused");
    expect(await service().doNow(caller(), "stop", routine.id, asked)).toEqual({
      outcome: "refused",
      reason: "already_stopped",
    });
    expect(await receipts(routine)).toMatchObject([
      { operation: "pause_routine", result: { asked: { how: "said" } } },
      { operation: "run_routine", result: { asked: { how: "said" } } },
    ]);
    expect(
      await cards.listOf(world.workspaceId, { sessionId: world.sessionId }),
    ).toEqual([]);
  });

  test("[보안] a card of another workspace is not found", async () => {
    const routine = await routineOf();
    const { card } = await offered({
      act: "stop",
      place: place(),
      routineId: routine.id,
    });
    const other = crypto.randomUUID();
    expect(await cards.find(other, card.id)).toBeNull();
    expect(await cards.listOf(other, { sessionId: world.sessionId })).toEqual(
      [],
    );
    const elsewhere = callerFor(
      userPrincipal(user, other, "member"),
      { kind: "web" },
      crypto.randomUUID(),
    );
    await expect(
      service().press(elsewhere, card.id, card.version),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await now(routine)).state).toBe("on");
  });
});
