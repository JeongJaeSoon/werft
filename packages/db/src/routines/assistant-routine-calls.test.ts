import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomInt, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createAssistantRoutines,
  type OwnRoutineWords,
  type WorkerGateway,
} from "@werft-ai/platform";
import { checkedWith } from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { personRoutines as routinesTable, sessions, turns } from "../schema.ts";
import { callGateway } from "../testing/assistant-calls.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { personRoutines } from "../testing/person-routines.ts";
import { claimLaunch } from "../testing/sessions.ts";
import { createPostgresAssistantRoutineCalls } from "./assistant-routine-calls.ts";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let tools: ReturnType<typeof createAssistantRoutines>;
let mine: Awaited<ReturnType<typeof working>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = callGateway(db);
  tools = createAssistantRoutines({
    calls: createPostgresAssistantRoutineCalls(db),
    consoleOrigin: "https://werft.example.com",
    checked: (_owner, run) => checkedWith({ rules: RULES }, run),
  });
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  mine = await working("assistant");
});

const WORDS: OwnRoutineWords = {
  name: "Morning",
  instructions: "Read https://example.com/today and say what is new.",
  schedule: { kind: "daily", time: "09:00" },
  time_zone: "Asia/Seoul",
};
const RULES = companyRules({ name: "Customer", regex: /C-\d+/g });
const LATER = { nextRunAt: Date.now() + 86_400_000 };

/** A worker answering a message its person wrote, signed in on the web. */
async function working(kind: "assistant" | "agent") {
  const world = await dmTalkWorld(db, { kind });
  const dm = await world.person({ linked: false });
  const { sessionId } = await dmWork(db, world).askedFor(dm, "a routine");
  const { worker } = await claimLaunch(db, gateway, sessionId, {});
  await gateway.nextInput(worker.principal, worker.scope);
  const call = { sessionId, attemptId: worker.scope.attempt_id };
  const asked = (over: Partial<typeof turns.$inferInsert> = {}) =>
    db
      .update(turns)
      .set({
        status: "running",
        attemptId: call.attemptId,
        startedAt: new Date(),
        requesterKind: "user",
        requesterId: dm.userId,
        requesterAuth: { method: "web_session", web_session_id: randomUUID() },
        ...over,
      })
      .where(and(eq(turns.sessionId, sessionId)));
  await asked();
  return { world, dm, call, asked, routines: personRoutines(db, world) };
}

const own = async () =>
  (await tools.list(mine.call)).map(({ name, state }) => [name, state]);

describe("the assistant's tools for its person's routines", () => {
  test("write a draft, which nothing runs before its person starts it", async () => {
    const drafted = await tools.draft(mine.call, WORDS, null);
    expect(drafted).toMatchObject({
      outcome: "done",
      routine: {
        name: "Morning",
        instructions: WORDS.instructions,
        state: "draft",
        next_run_at: null,
      },
      startAt: `https://werft.example.com/dm/${mine.world.agentId}?view=routines`,
    });
    expect(await own()).toEqual([["Morning", "draft"]]);
    expect(await mine.routines.store.due(10)).toEqual([]);
  });

  test("leave a routine as it was while a draft waits to take its place, one at a time", async () => {
    const { id } = await mine.routines.made(mine.dm, {
      ...LATER,
      name: "Old",
    });
    const first = await tools.draft(mine.call, { ...WORDS, name: "A" }, id);
    if (first.outcome !== "done") throw new Error(first.outcome);
    await tools.draft(mine.call, { ...WORDS, name: "B" }, id);
    expect(await own()).toEqual([
      ["B", "draft"],
      ["Old", "on"],
    ]);
    const [draft] = await tools.list(mine.call);
    await tools.draft(mine.call, { ...WORDS, name: "C" }, draft?.id ?? "");
    expect(await own()).toEqual([
      ["C", "draft"],
      ["Old", "on"],
    ]);
    const [last] = await db
      .select({ replacesId: routinesTable.replacesId })
      .from(routinesTable)
      .where(eq(routinesTable.name, "C"));
    expect(last?.replacesId).toBe(id);
  });

  test("change when one runs, and pause it, at once", async () => {
    const { id, instructions } = await mine.routines.made(mine.dm, LATER);
    const moved = await tools.reschedule(mine.call, id, {
      schedule: { kind: "weekdays", time: "10:00" },
      time_zone: "Asia/Seoul",
    });
    expect(moved).toMatchObject({
      outcome: "done",
      routine: {
        instructions,
        state: "on",
        runs: expect.stringContaining("10:00"),
        next_run_at: expect.any(String),
      },
    });
    expect(await tools.pause(mine.call, id)).toMatchObject({
      routine: { state: "paused", next_run_at: null },
    });
  });

  test("say why a schedule is not taken", async () => {
    const past = {
      schedule: { kind: "once", date: "2020-01-01", time: "09:00" },
      time_zone: "Asia/Seoul",
    } as const;
    expect(await tools.draft(mine.call, { ...WORDS, ...past }, null)).toEqual({
      outcome: "refused",
      message: "The schedule's one run is past",
    });
    expect(await own()).toEqual([]);
  });
});

describe("[보안] what the assistant writes for its person", () => {
  const customer = `C-${randomInt(1000, 10_000)}`;
  const draftedWords = async (instructions: string, replaces: string | null) =>
    tools.draft(mine.call, { ...WORDS, instructions }, replaces);
  const draft = async () => {
    const [row] = await db
      .select({
        instructions: routinesTable.instructions,
        hidden: routinesTable.hiddenFromWriter,
      })
      .from(routinesTable)
      .where(
        and(
          eq(routinesTable.state, "draft"),
          eq(routinesTable.userId, mine.dm.userId),
        ),
      );
    return row;
  };

  test("is kept as hiding a part from them, unless the part is their own", async () => {
    await draftedWords(`About ${customer}`, null);
    expect(await draft()).toEqual({
      instructions: `About ${customer}`,
      hidden: true,
    });
    const { id } = await mine.routines.made(mine.dm, {
      ...LATER,
      instructions: `Ask ${customer}`,
    });
    await db.delete(routinesTable).where(eq(routinesTable.state, "draft"));
    await draftedWords(`Ask ${customer} daily`, id);
    expect(await draft()).toMatchObject({ hidden: false });
  });

  test("names a routine alike: told by its marks, and kept by them", async () => {
    const mark = "[Hidden value: Customer]";
    const { id } = await mine.routines.made(mine.dm, {
      ...LATER,
      name: `${customer} list`,
    });
    const told = await tools.list(mine.call);
    expect(told.map(({ name }) => name)).toEqual([`${mark} list`]);
    const named = async (name: string) => {
      const answer = await tools.draft(mine.call, { ...WORDS, name }, id);
      expect(JSON.stringify(answer)).not.toContain(customer);
      const [row] = await db
        .select({
          name: routinesTable.name,
          hidden: routinesTable.nameHiddenFromWriter,
        })
        .from(routinesTable)
        .where(
          and(
            eq(routinesTable.state, "draft"),
            eq(routinesTable.userId, mine.dm.userId),
          ),
        );
      return [answer.outcome, row];
    };
    expect(await named(`${mark} news`)).toEqual([
      "done",
      { name: `${customer} news`, hidden: false },
    ]);
    expect(await named("[Hidden value: Staff] news")).toEqual([
      "refused",
      { name: `${customer} news`, hidden: false },
    ]);
    const other = `C-${randomInt(10_000, 100_000)}`;
    expect(await named(`${other} news`)).toEqual([
      "done",
      { name: `${other} news`, hidden: true },
    ]);
  });

  test("keeps a part whose mark it repeats, and is refused with any other mark", async () => {
    const { id } = await mine.routines.made(mine.dm, {
      ...LATER,
      instructions: `Ask ${customer}`,
    });
    await draftedWords("Tell [Hidden value: Customer]", id);
    expect(await draft()).toMatchObject({ instructions: `Tell ${customer}` });
    expect((await draftedWords("Tell [Hidden value: Staff]", id)).outcome).toBe(
      "refused",
    );
    expect(await draft()).toMatchObject({ instructions: `Tell ${customer}` });
  });
});

describe("[보안] a person's routines", () => {
  test("are changed only in a turn that person asked for themselves", async () => {
    const { id } = await mine.routines.made(mine.dm, LATER);
    const before = await tools.list(mine.call);
    const root = {
      via: [],
      requester_kind: "user" as const,
      requester_id: mine.dm.userId,
      requester_auth: {
        method: "web_session" as const,
        web_session_id: randomUUID(),
      },
    };
    const other = await mine.world.person({ linked: false });
    const cases: [string, Parameters<typeof mine.asked>[0]][] = [
      [
        "a routine's run",
        {
          requesterKind: "agent",
          requesterAuth: { method: "person_routine", routine_id: id, root },
        },
      ],
      [
        "a wait's end",
        {
          requesterKind: "agent",
          requesterAuth: { method: "wait", root } as never,
        },
      ],
      ["somebody else", { requesterId: other.userId }],
      ["nobody known", { requesterAuth: null }],
      ["no running turn", { status: "completed" }],
    ];
    for (const [name, over] of cases) {
      await mine.asked(over);
      const answers = [
        await tools.draft(mine.call, WORDS, null),
        await tools.reschedule(mine.call, id, WORDS),
        await tools.pause(mine.call, id),
      ];
      expect([name, ...answers.map(({ outcome }) => outcome)]).toEqual([
        name,
        "not_asked",
        "not_asked",
        "not_asked",
      ]);
    }
    await mine.asked();
    expect(await tools.list(mine.call)).toEqual(before);
    const lost = { ...mine.call, attemptId: `att_${randomUUID()}` };
    expect((await tools.pause(lost, id)).outcome).toBe("not_asked");
    expect((await tools.pause(mine.call, id)).outcome).toBe("done");
  });

  test("are not changed by a worker whose session went on to another", async () => {
    const { id } = await mine.routines.made(mine.dm, LATER);
    const { sessionId } = mine.call;
    await db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, sessionId));
    expect((await tools.pause(mine.call, id)).outcome).toBe("not_asked");
    expect(await tools.list(mine.call)).toMatchObject([{ id, state: "on" }]);
  });

  test("are none to another person's session, and to an agent's", async () => {
    const other = await mine.world.person({ linked: false });
    const { id } = await mine.routines.made(other, LATER);
    expect(await tools.list(mine.call)).toEqual([]);
    const answers = [
      await tools.draft(mine.call, WORDS, id),
      await tools.reschedule(mine.call, id, WORDS),
      await tools.pause(mine.call, id),
    ];
    expect(answers.map(({ outcome }) => outcome)).toEqual([
      "not_found",
      "not_found",
      "not_found",
    ]);
    expect(await own()).toEqual([]);

    const agents = await working("agent");
    expect(await tools.availableTo(mine.call.sessionId)).toBe(true);
    expect(await tools.availableTo(agents.call.sessionId)).toBe(false);
    expect(await tools.list(agents.call)).toEqual([]);
    expect((await tools.draft(agents.call, WORDS, null)).outcome).toBe(
      "not_asked",
    );
  });
});
