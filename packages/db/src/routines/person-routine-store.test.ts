import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { receipts, personRoutines as routinesTable } from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { personRoutines, ROUTINE_WORDS } from "../testing/person-routines.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let routines: ReturnType<typeof personRoutines>;
let dm: Awaited<ReturnType<typeof world.person>>;
let other: typeof dm;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
  routines = personRoutines(db, world);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  dm = await world.person({ linked: false });
  other = await world.person({ linked: false });
});

const LATER = Date.now() + 86_400_000;
const names = async (of = dm) =>
  (await routines.store.ofPerson(routines.personOf(of))).map(
    ({ routine }) => routine.name,
  );
const stored = async (id: string) => {
  const [row] = await db
    .select()
    .from(routinesTable)
    .where(eq(routinesTable.id, id));
  if (row === undefined) throw new Error("no routine");
  return row;
};
const drafted = (over: { replacesId?: string; instructions?: string } = {}) =>
  routines.store.draft(routines.personOf(dm), {
    ...ROUTINE_WORDS,
    id: randomUUID(),
    replacesId: null,
    ...over,
  });

describe("[보안] a person's routine", () => {
  test("is read and changed by its person alone", async () => {
    const { store, personOf, auditOf } = routines;
    const mine = await routines.made(dm, { name: "mine" });
    await routines.made(other, { name: "theirs" });
    expect([await names(), await names(other)]).toEqual([["mine"], ["theirs"]]);

    const them = personOf(other);
    const { id, revision } = mine;
    const change = { ...ROUTINE_WORDS, revision, nextRunAt: LATER };
    expect(await store.find(them, id)).toBeNull();
    const refused = [
      await store.save(them, id, change, auditOf(other)),
      await store.reschedule(them, id, change, auditOf(other)),
      await store.pause(them, id, auditOf(other)),
      await store.start(them, id, change, auditOf(other)),
      await store.remove(them, id, auditOf(other)),
      await store.create(them, { ...change, id }, auditOf(other)),
    ];
    expect(refused).toEqual(refused.map(() => ({ refused: "not_found" })));
    expect((await store.find(personOf(dm), id))?.routine).toEqual(mine);
  });

  test("takes its words and its start only from the person signed in", async () => {
    const { store, personOf, auditOf } = routines;
    const { id, revision } = await routines.made(dm);
    const draft = await drafted();
    const change = { ...ROUTINE_WORDS, revision, nextRunAt: LATER };
    const me = personOf(dm);
    for (const by of [auditOf(dm, false), auditOf(other)]) {
      const refused = [
        await store.create(me, { ...change, id: randomUUID() }, by),
        await store.save(me, id, change, by),
        await store.start(me, draft.id, change, by),
      ];
      expect(refused).toEqual(
        refused.map(() => ({ refused: "not_in_person" })),
      );
    }
    expect((await stored(draft.id)).state).toBe("draft");
  });

  test("leaves which one and what was done in the audit, and none of its words", async () => {
    const { store, personOf, auditOf } = routines;
    const me = personOf(dm);
    const secretive = { name: "quiet name", instructions: "quiet words" };
    const { id, revision } = await routines.made(dm, secretive);
    const words = { ...ROUTINE_WORDS, ...secretive, revision };
    await store.save(me, id, { ...words, nextRunAt: LATER }, auditOf(dm));
    await store.pause(me, id, auditOf(dm));
    await store.remove(me, id, auditOf(dm));
    const rows = await db
      .select()
      .from(receipts)
      .where(sql`${receipts.targetRef}::text LIKE ${`%${id}%`}`);
    expect(rows.map(({ operation }) => operation).sort()).toEqual([
      "create_routine",
      "delete_routine",
      "edit_routine",
      "pause_routine",
    ]);
    expect(JSON.stringify(rows)).not.toContain("quiet");
  });

  test("is only the assistant's: no other agent has one", async () => {
    const agent = await dmTalkWorld(db);
    const theirs = await agent.person({ linked: false });
    await expect(personRoutines(db, agent).made(theirs)).rejects.toMatchObject({
      cause: { code: "23503" },
    });
  });
});

describe("a draft the assistant wrote", () => {
  test("[보안] never comes due, and starts only as it was shown", async () => {
    const { store, personOf, auditOf } = routines;
    const me = personOf(dm);
    const draft = await drafted();
    expect(draft).toMatchObject({ state: "draft", nextRunAt: null });
    const moved = await store.reschedule(
      me,
      draft.id,
      {
        schedule: { kind: "daily", time: "10:00" } as never,
        timeZone: ROUTINE_WORDS.timeZone,
        nextRunAt: Date.now() - 1000,
      },
      auditOf(dm),
    );
    expect(moved).toMatchObject({
      routine: { state: "draft", nextRunAt: null },
    });
    const from = { revision: draft.revision, nextRunAt: LATER };
    expect(await store.start(me, draft.id, from, auditOf(dm))).toEqual({
      refused: "moved",
    });
    const shown = { ...from, revision: draft.revision + 1 };
    expect(await store.start(me, draft.id, shown, auditOf(dm))).toMatchObject({
      routine: { id: draft.id, state: "on", nextRunAt: LATER },
    });
  });

  test("[보안] of new words leaves the routine's own until it is started", async () => {
    const { store, personOf, auditOf } = routines;
    const me = personOf(dm);
    const first = await routines.made(dm);
    const draft = await drafted({
      replacesId: first.id,
      instructions: "new words",
    });
    expect((await stored(first.id)).instructions).toBe(first.instructions);
    const started = await store.start(
      me,
      draft.id,
      { revision: draft.revision, nextRunAt: LATER },
      auditOf(dm),
    );
    expect(started).toMatchObject({
      routine: { id: first.id, instructions: "new words", state: "on" },
    });
    expect(await store.ofPerson(me)).toHaveLength(1);
    expect(await stored(draft.id)).toMatchObject({
      state: "deleted",
      instructions: "",
    });
  });

  test("[보안] cannot take the place of another person's routine", async () => {
    const theirs = await routines.made(other);
    const draft = await drafted({
      replacesId: theirs.id,
      instructions: "new words",
    });
    await routines.store.start(
      routines.personOf(dm),
      draft.id,
      { revision: draft.revision, nextRunAt: LATER },
      routines.auditOf(dm),
    );
    expect((await stored(theirs.id)).instructions).toBe(theirs.instructions);
    expect(await names()).toEqual([ROUTINE_WORDS.name]);
  });
});

test("a deleted routine keeps no words, nor do the drafts that would replace it", async () => {
  const { store, personOf, auditOf } = routines;
  const { id } = await routines.made(dm);
  const draft = await drafted({ replacesId: id });
  await store.remove(personOf(dm), id, auditOf(dm));
  expect(await names()).toEqual([]);
  for (const each of [id, draft.id]) {
    expect(await stored(each)).toMatchObject({
      state: "deleted",
      name: "",
      instructions: "",
      askedOn: null,
      nextRunAt: null,
    });
  }
});
