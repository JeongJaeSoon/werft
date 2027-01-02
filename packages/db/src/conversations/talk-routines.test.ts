import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { answerAs, asks, PERMISSION } from "../testing/asking-session.ts";
import { emergencyStopOf } from "../testing/emergency-stops.ts";
import { hiddenBy } from "../testing/hiding.ts";
import { person } from "../testing/people.ts";
import { talkRoutineScene } from "../testing/talk-routines.ts";
import {
  threadIds as idsOf,
  talkLines as lines,
} from "../testing/team-talk.ts";

// A routine whose runs go to an agent's talk with its team, with no Slack.

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const scene = () => talkRoutineScene(db);
type Scene = Awaited<ReturnType<typeof scene>>;

const refusedAs = (work: Promise<unknown>) =>
  work.then(
    () => "allowed",
    (error: { code?: string; details?: { reason_code?: string } }) =>
      error.code === undefined
        ? String(error)
        : [error.code, error.details?.reason_code].filter(Boolean).join(":"),
  );

const runsOf = async (id: string) =>
  (
    await client.query<{
      state: string;
      reason: string | null;
      session_id: string | null;
    }>(
      `SELECT state, reason, session_id FROM routine_runs
       WHERE routine_id = $1 ORDER BY scheduled_at`,
      [id],
    )
  ).rows;

/** One run of a new routine of `who`'s, its session open. */
async function started(s: Scene, who: Parameters<Scene["routine"]>[0]) {
  const id = await s.routine(who);
  await s.due(id);
  const { logged } = await s.pass();
  const [run] = await runsOf(id);
  if (run?.session_id == null) {
    throw new Error(`no run started: ${JSON.stringify([run, logged])}`);
  }
  return { id, sessionId: run.session_id };
}

/** A new routine of `who`'s whose first run `close` comes in the middle of. */
async function closedAsItOpens(
  s: Scene,
  who: Parameters<Scene["routine"]>[0],
  close: () => Promise<unknown>,
) {
  const id = await s.routine(who);
  await s.due(id);
  const create = s.work.createSession;
  await s.pass({
    sessions: {
      createSession: async (...given: Parameters<typeof create>) => {
        await close();
        return create(...given);
      },
    },
  });
  return id;
}

describe("a routine of an agent's talk with its team", () => {
  test("opens each run as a thread of its own, and everyone in the talk reads its answer, with no Slack", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate();
    const { id, sessionId } = await started(s, mina);
    expect(await s.readAs(jun)).toMatchObject({
      items: [
        {
          kind: "routine_run",
          routine_id: id,
          name: "morning report",
          session_id: sessionId,
          state: "open",
        },
      ],
    });
    await s.work.ended(sessionId, 1, "All quiet.");
    expect(lines(await s.readAs(jun))).toEqual(["* morning report open"]);
    await s.pass();
    for (const reader of [mina, jun]) {
      expect(lines(await s.readAs(reader))).toEqual([
        "* morning report ended",
        "> All quiet.",
      ]);
      expect(idsOf(await s.threadsAs(reader))).toEqual([sessionId]);
    }
    expect((await s.detail(jun, id)).routine).toMatchObject({
      channel_id: null,
      talk: { team: { id: await s.teamId() } },
    });
  });

  test("opens one thread for a run, whatever pass it is taken up by again", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const id = await s.routine(mina);
    await s.due(id);
    const create = s.work.createSession;
    // The session and its thread were made, and the answer was lost.
    await s.pass({
      sessions: {
        createSession: async (...given: Parameters<typeof create>) => {
          await create(...given);
          throw new Error("the connection was lost");
        },
      },
    });
    expect((await runsOf(id))[0]).toMatchObject({
      state: "open",
      session_id: null,
    });
    await s.pass();
    await s.pass();
    const runs = await runsOf(id);
    expect(runs).toHaveLength(1);
    expect(idsOf(await s.threadsAs(mina))).toEqual([
      runs[0]?.session_id as string,
    ]);
  });

  test("is made there only by who is in the talk, only as a task, and by its own team's number", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const other = await s.anotherTeam();
    const outsider = await person(db, s.workspaceId, "member");
    const made = (who: typeof mina, over: Record<string, unknown>) =>
      refusedAs(s.routine(who, over));
    expect(await made(mina, {})).toBe("allowed");
    // Each as one that is not there.
    expect(await made(mina, { talk_team_id: other.teamId })).toBe("NOT_FOUND");
    expect(await made(mina, { talk_team_id: randomUUID() })).toBe("NOT_FOUND");
    expect(await made(outsider, {})).toBe("NOT_FOUND");
    expect(await made(other.lead, {})).toBe("NOT_FOUND");
    expect(
      await made(mina, {
        kind: "look_around",
        sources: [{ kind: "past_tasks" }],
      }),
    ).toContain("look_around_in_talk");
    expect(await made(mina, { thread_ts: "1700000000.000001" })).toContain(
      "slack_only",
    );
  });

  test("is not there for who is not in the talk", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const outsider = await person(db, s.workspaceId, "member");
    const id = await s.routine(mina);
    expect((await s.service.list(mina, s.agentId)).items).toHaveLength(1);
    for (const act of [
      () => s.service.list(outsider, s.agentId),
      () => s.detail(outsider, id),
      () => s.service.pause(outsider, id),
      () => s.resume(outsider, id),
      () => s.edit(outsider, id, { name: "mine" }),
      () => s.service.runNow(outsider, id),
      () => s.service.remove(outsider, id),
    ]) {
      expect(await refusedAs(act())).toBe("NOT_FOUND");
    }
    expect((await s.detail(mina, id)).routine.state).toBe("on");
  });
});

describe("a change of the agent's team", () => {
  test("stops its talk's routines, and neither the change back nor turning one on with no place puts it in another talk", async () => {
    const s = await scene();
    const mina = await s.teammate("manager");
    const first = await s.teamId();
    const id = await s.routine(mina);
    const other = await s.anotherTeam("night shift");
    await s.goesTo(other.teamId);
    await s.due(id);
    await s.pass();
    expect(await runsOf(id)).toEqual([]);

    // The new team reads that it is there, and not whose talk it was in.
    const told = await s.detail(other.lead, id);
    expect(told.routine).toMatchObject({
      state: "paused",
      paused_reason: "managing_team_changed",
      talk: { team: null },
    });
    expect(JSON.stringify(told)).not.toContain(first);
    expect(await refusedAs(s.resume(other.lead, id))).toBe(
      "REVISION_CONFLICT:routine_place_needed",
    );
    expect(
      await refusedAs(s.resume(other.lead, id, { talk_team_id: first })),
    ).toBe("NOT_FOUND");

    await s.goesTo(first);
    await s.pass();
    expect(await runsOf(id)).toEqual([]);
    expect((await s.detail(mina, id)).routine).toMatchObject({
      state: "paused",
      talk: { team: { id: first } },
    });
    await s.resume(mina, id);
    await s.due(id);
    await s.pass();
    expect(await runsOf(id)).toHaveLength(1);
  });

  test("puts it in the new team's talk once one of them turns it on there, and no earlier run with it", async () => {
    const s = await scene();
    const mina = await s.teammate("manager");
    const { id, sessionId } = await started(s, mina);
    await s.work.ended(sessionId, 1, "Ours alone.");
    await s.pass();
    const other = await s.anotherTeam();
    await s.goesTo(other.teamId);
    await s.resume(other.lead, id, { talk_team_id: other.teamId });
    await s.due(id);
    await s.pass();
    const [, run] = await runsOf(id);
    const read = await s.readAs(other.lead);
    expect(lines(read)).toEqual(["* morning report open"]);
    expect(idsOf(await s.threadsAs(other.lead))).toEqual([
      run?.session_id as string,
    ]);
    expect(JSON.stringify(read)).not.toContain(sessionId);
    expect(await refusedAs(s.detail(mina, id))).toBe("NOT_FOUND");
  });

  test("leaves the earlier team's maker to stop and delete it", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const id = await s.routine(mina);
    await s.goesTo((await s.anotherTeam()).teamId);
    expect(await refusedAs(s.resume(mina, id))).toBe("NOT_FOUND");
    expect(await refusedAs(s.edit(mina, id, { name: "mine" }))).toBe(
      "NOT_FOUND",
    );
    expect(await refusedAs(s.service.pause(mina, id))).toBe("allowed");
    expect(await refusedAs(s.service.remove(mina, id))).toBe("allowed");
  });

  test("that comes as a run opens leaves no thread in either talk", async () => {
    const s = await scene();
    await s.teammate("manager");
    const mina = await s.teammate();
    const other = await s.anotherTeam();
    const id = await closedAsItOpens(s, mina, () => s.goesTo(other.teamId));
    expect(await runsOf(id)).toMatchObject([
      { state: "failed", session_id: null },
    ]);
    expect(await s.readAs(other.lead)).toMatchObject({ items: [] });
    expect(idsOf(await s.threadsAs(other.lead))).toEqual([]);
  });
});

describe("a run under way as the agent's team changes", () => {
  test("goes on to its end, for the earlier team alone to read", async () => {
    const s = await scene();
    const mina = await s.teammate("manager");
    const first = await s.teamId();
    const { id, sessionId } = await started(s, mina);
    const other = await s.anotherTeam();
    await s.goesTo(other.teamId);
    await s.pass();
    expect(await runsOf(id)).toMatchObject([{ state: "open" }]);
    await s.work.ended(sessionId, 1, "Ours alone.");
    await s.pass();
    const [run] = await runsOf(id);
    expect(run?.state).not.toBe("open");
    expect(await s.readAs(other.lead)).toMatchObject({ items: [] });
    expect(JSON.stringify(await s.detail(other.lead, id))).not.toContain(
      sessionId,
    );
    await s.goesTo(first);
    expect(lines(await s.readAs(mina))[0]).toStartWith("* morning report");
    expect(idsOf(await s.threadsAs(mina))).toEqual([sessionId]);
  });
});

describe("a routine asked for in words", () => {
  const WORDS = {
    name: "weekly notes",
    instructions: "sum up the week",
    schedule: { kind: "daily" as const, time: "10:00" },
    timeZone: "UTC",
  };
  const asked = async () => {
    const s = await scene();
    const mina = await s.teammate("manager");
    const { id, sessionId } = await started(s, mina);
    const place = { sessionId, turnSequence: 1 };
    const make = async () => ({
      act: "make" as const,
      place,
      agentId: s.agentId,
      words: WORDS,
      target: { talkTeamId: await s.teamId(), runTokenMax: null },
    });
    return { s, mina, id, place, make };
  };
  const routinesOf = async (s: Scene) =>
    (
      await client.query(
        "SELECT name, talk_team_id, channel_id FROM routines WHERE agent_id = $1 AND name = $2",
        [s.agentId, WORDS.name],
      )
    ).rows;

  test("[보안] goes to the talk for who is in it as it is pressed, and to nobody else's", async () => {
    const { s, mina, make } = await asked();
    const other = await s.anotherTeam();
    const request = await make();
    expect(await s.cards.offer(other.lead, request)).toEqual({
      outcome: "refused",
      reason: "no_right",
    });
    const times = { schedule: WORDS.schedule, timeZone: WORDS.timeZone };
    const makes = (who: typeof mina) =>
      s.cards.makesInTalk(who, s.agentId, request.target.talkTeamId, times);
    expect([await makes(mina), await makes(other.lead)]).toEqual([true, false]);
    const offer = await s.cards.offer(mina, request);
    if (offer.outcome !== "shown") throw new Error(offer.reason);
    const { card } = offer;
    expect(card).toMatchObject({
      channelId: null,
      talkTeamId: await s.teamId(),
    });
    for (const press of [
      () => s.cards.press(other.lead, card.id, card.version),
      async () => {
        const first = await s.teamId();
        await s.goesTo(other.teamId);
        try {
          await s.cards.press(other.lead, card.id, card.version);
        } finally {
          await s.goesTo(first);
        }
      },
    ]) {
      expect(await refusedAs(press())).toBe("NOT_FOUND");
      expect(await routinesOf(s)).toEqual([]);
    }
    expect(await s.cards.press(mina, card.id, card.version)).toMatchObject({
      outcome: "done",
    });
    expect(await routinesOf(s)).toEqual([
      { name: WORDS.name, talk_team_id: await s.teamId(), channel_id: null },
    ]);
  });

  test("of the earlier team's talk is turned on once its results are to go to the new one's", async () => {
    const { s, id, place } = await asked();
    const other = await s.anotherTeam();
    await s.goesTo(other.teamId);
    const resume = { act: "resume" as const, place, routineId: id };
    expect(await s.cards.offer(other.lead, resume)).toEqual({
      outcome: "refused",
      reason: "place_needed",
    });
    const moved = await s.cards.offer(other.lead, {
      act: "change",
      place,
      routineId: id,
      changes: { talkTeamId: other.teamId },
    });
    if (moved.outcome !== "shown") throw new Error(moved.reason);
    await s.cards.press(other.lead, moved.card.id, moved.card.version);
    expect((await s.detail(other.lead, id)).routine).toMatchObject({
      state: "paused",
      talk: { team: { id: other.teamId } },
    });
    const on = await s.cards.offer(other.lead, resume);
    if (on.outcome !== "shown") throw new Error(on.reason);
    await s.cards.press(other.lead, on.card.id, on.card.version);
    expect((await s.detail(other.lead, id)).routine.state).toBe("on");
  });
});

describe("whose word a run opens on", () => {
  test("is no one's once who made it may not write in the talk: it stops, and someone there turns it on", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate("manager");
    const id = await s.routine(mina);
    await s.leaves(mina);
    await s.due(id);
    await s.pass();
    expect(await runsOf(id)).toMatchObject([
      { state: "skipped", reason: "place_unreachable" },
    ]);
    expect((await s.detail(jun, id)).routine.state).toBe("paused");
    expect(lines(await s.readAs(jun))).toEqual([
      "* morning report skipped place_unreachable",
    ]);
    await s.resume(jun, id);
    await s.due(id);
    await s.pass();
    expect((await runsOf(id))[1]).toMatchObject({ state: "open" });
  });

  test("is asked again as the run opens", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate("manager");
    const id = await closedAsItOpens(s, mina, () => s.leaves(mina));
    expect(await runsOf(id)).toMatchObject([
      { state: "failed", reason: "place_unreachable", session_id: null },
    ]);
    expect(idsOf(await s.threadsAs(jun))).toEqual([]);
  });

  test("is asked again before what the run said stands in the talk", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const jun = await s.teammate("manager");
    const { id, sessionId } = await started(s, mina);
    await s.work.ended(sessionId, 1, "All quiet.");
    await s.leaves(mina);
    await s.pass();
    expect(await runsOf(id)).toMatchObject([
      { state: "failed", reason: "place_unreachable" },
    ]);
    expect(lines(await s.readAs(jun))).toEqual([
      "* morning report failed place_unreachable",
    ]);
  });
});

describe("a run that does not go", () => {
  test("for the budget, or as the agent is stopped in an emergency, says so and opens nothing", async () => {
    const s = await scene();
    const mina = await s.teammate("manager");
    const id = await s.routine(mina);
    await s.budget(0);
    await s.due(id, 3);
    await s.pass();
    expect(lines(await s.readAs(mina))).toEqual([
      "* morning report skipped budget_zero",
    ]);
    await s.budget(100);
    const owner = await person(db, s.workspaceId, "owner");
    await (await emergencyStopOf(db, { ...s, asker: owner }, "agent")).stop();
    await s.due(id);
    await s.pass();
    expect((await runsOf(id))[1]).toMatchObject({
      state: "skipped",
      reason: "agent_stopped",
      session_id: null,
    });
    expect(idsOf(await s.threadsAs(mina))).toEqual([]);
  });
});

describe("what a run asks", () => {
  test("is in the talk, and answered by who may there", async () => {
    const s = await scene();
    const mina = await s.teammate("manager");
    const outsider = await person(db, s.workspaceId, "member");
    const { sessionId } = await started(s, mina);
    const { requestId } = await asks(db, sessionId, PERMISSION);
    expect(lines(await s.readAs(mina))).toEqual([
      "* morning report open",
      "? permission",
    ]);
    const allow = {
      request_id: requestId,
      kind: "permission" as const,
      decision: "allow" as const,
    };
    expect(await answerAs(db, outsider, sessionId, allow)).not.toBe("ok");
    expect(await answerAs(db, mina, sessionId, allow)).toBe("ok");
  });
});

describe("a run's thread that was hidden", () => {
  test("is no more in the talk, and its run tells nothing of it", async () => {
    const s = await scene();
    const mina = await s.teammate();
    const { sessionId } = await started(s, mina);
    await s.work.ended(sessionId, 1, "All quiet.");
    await s.pass();
    const owner = await person(db, s.workspaceId, "owner");
    await hiddenBy(db, s, owner, sessionId);
    const read = await s.readAs(mina);
    expect(lines(read)).toEqual([]);
    expect(idsOf(await s.threadsAs(mina))).toEqual([]);
  });
});
