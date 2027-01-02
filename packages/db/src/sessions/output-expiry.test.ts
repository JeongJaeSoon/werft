import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresCheckpointStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  checkpointOutputExpiries,
  checkpointOutputs,
  sessions,
  workspaces,
} from "../schema.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { idOf, newWorkspaceAdmin } from "../testing/people.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresOutputRetentionSetting } from "./output-retention.ts";

const CATALOG = testSessionCatalog({
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
});

afterAll(async () => {
  await client.close();
});

/** A workspace, its primary owner's setting and one open session at work. */
async function scene() {
  const owner = await newWorkspaceAdmin(db);
  const workspaceId = owner.ownerId;
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: idOf(owner) })
    .where(eq(workspaces.id, workspaceId));
  const worker = await claimedSession(db, gateway, { ownerId: workspaceId });
  const { sessionId } = worker;
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, sessionId));
  const { kind: _kind, ...fence } = worker.principal as Extract<
    typeof worker.principal,
    { kind: "session" }
  >;
  const store = createPostgresCheckpointStore(db);
  let revision = -1;
  const directory = () => `sessions/${sessionId}/checkpoints/${revision}/a/p/`;
  return {
    sessionId,
    store,
    async choose(days: 7 | 30 | 90 | null) {
      const receipt = await createPostgresOutputRetentionSetting(
        db,
      ).setOutputRetentionDays({
        workspaceId,
        actorUserId: idOf(owner),
        principal: owner,
        days,
      });
      expect(receipt).not.toBeNull();
      const [row] = await db
        .select({ result: schema.receipts.result })
        .from(schema.receipts)
        .where(eq(schema.receipts.id, receipt ?? ""));
      return row?.result as { ends_taken_off?: number };
    },
    /**
     * Commits the next checkpoint. A path's file is given by its content,
     * which is stored under this checkpoint, or by the key another was
     * stored at. Returns the keys by path.
     */
    async collect(files: Record<string, string>) {
      revision += 1;
      const keys = Object.fromEntries(
        Object.entries(files).map(([path, file]) => [
          path,
          file.startsWith("sessions/") ? file : `${directory()}outputs/${file}`,
        ]),
      );
      const outputs = [...new Set(Object.values(keys))].map((key) => ({
        key,
        bytes: 10,
        paths: Object.keys(keys).filter((path) => keys[path] === key),
      }));
      const committed = await commitCheckpoint(db, {
        checkpoint: {
          revision,
          manifest_ref: `${directory()}manifest.json`,
          manifest_sha256: "a".repeat(64),
        },
        fence,
        now: new Date(),
        outputs,
        sessionId,
        turnId: null,
      });
      expect(committed).toEqual({ outcome: "committed", revision });
      return keys as Record<keyof typeof files, string>;
    },
    /**
     * Puts in place the checkpoint of a wait for an approval, taken
     * `minutesAgo`. It lists no outputs; `file` is stored under it.
     */
    async wait(file: string, minutesAgo = 0) {
      revision += 1;
      const checkpoint = {
        revision,
        manifest_ref: `${directory()}manifest.json`,
        manifest_sha256: "a".repeat(64),
      };
      const [turn] = await db
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, sessionId));
      await db.insert(schema.approvalCheckpoints).values({
        manifestRef: checkpoint.manifest_ref,
        sessionId,
        revision,
        manifestSha256: checkpoint.manifest_sha256,
        versionsHeld: true,
        attemptId: fence.attemptId,
        turnId: turn?.id ?? 0,
        answersThrough: 0,
        createdAt: sql`now() - make_interval(mins => ${minutesAgo}::int)`,
        promotedAt: new Date(),
      });
      const committed = await commitCheckpoint(db, {
        checkpoint,
        fence,
        now: new Date(),
        sessionId,
        turnId: null,
      });
      expect(committed).toEqual({ outcome: "committed", revision });
      return `${directory()}outputs/${file}`;
    },
    /** Moves the choices made so far back in time. */
    async chosenEarlier(minutes: number) {
      await db
        .update(schema.receipts)
        .set({
          createdAt: sql`${schema.receipts.createdAt} - make_interval(mins => ${minutes}::int)`,
        })
        .where(eq(schema.receipts.ownerId, workspaceId));
    },
    async pass(days: number) {
      await db
        .update(checkpointOutputExpiries)
        .set({
          expiresAt: sql`${checkpointOutputExpiries.expiresAt} - make_interval(days => ${days}::int)`,
        })
        .where(eq(checkpointOutputExpiries.sessionId, sessionId));
    },
    async ended() {
      return [...((await store.endedOutputs?.(sessionId)) ?? [])]
        .map(([key]) => key)
        .sort();
    },
    async counted() {
      const rows = await db
        .select({ key: checkpointOutputs.objectKey })
        .from(checkpointOutputs)
        .where(eq(checkpointOutputs.sessionId, sessionId));
      return [...new Set(rows.map(({ key }) => key))].sort();
    },
    /** Whether a collection run would open the session. */
    async listed() {
      await db
        .update(sessions)
        .set({ checkpointCollectionSettledAt: new Date() })
        .where(eq(sessions.id, sessionId));
      return (
        await store.listSessionIds({ after: null, limit: 1000 })
      ).includes(sessionId);
    },
  };
}

const LONG = 10_000;

test("nothing ends until a period is chosen, and what was collected before never does", async () => {
  const { choose, collect, ended, listed, pass } = await scene();
  const before = await collect({ "out/a": "a1", "out/b": "b1" });
  await pass(LONG);
  expect(await ended()).toEqual([]);

  await choose(7);
  // Named again, and a new version beside it.
  const after = await collect({
    "out/a": "a2",
    "out/b": before["out/b"] ?? "",
  });
  await pass(LONG);

  expect(await ended()).toEqual([after["out/a"] ?? ""]);
  expect(await listed()).toBe(true);
});

test.each([7, 30, 90] as const)(
  "an output ends %i days after it was collected, an open session's too",
  async (days) => {
    const { choose, collect, ended, listed, pass } = await scene();
    await choose(days);
    const kept = await collect({ "out/a": "a1" });
    await pass(days - 1);
    expect(await ended()).toEqual([]);
    expect(await listed()).toBe(false);
    await pass(1);
    expect(await ended()).toEqual([kept["out/a"] ?? ""]);
    expect(await listed()).toBe(true);
  },
);

test("another period counts for what is collected from then on", async () => {
  const { choose, collect, ended, pass } = await scene();
  await choose(30);
  const month = await collect({ "out/a": "a1" });
  await choose(7);
  const week = await collect({ "out/a": month["out/a"] ?? "", "out/b": "b1" });
  await pass(8);
  expect(await ended()).toEqual([week["out/b"] ?? ""]);
  await pass(22);
  expect(await ended()).toEqual([month["out/a"] ?? "", week["out/b"] ?? ""]);
});

test("a version ends once its own end and the last version's are past", async () => {
  const shorterFirst = await scene();
  await shorterFirst.choose(7);
  const early = await shorterFirst.collect({ "out/a": "a1" });
  await shorterFirst.pass(3);
  await shorterFirst.choose(30);
  const last = await shorterFirst.collect({ "out/a": "a2" });
  await shorterFirst.pass(29);
  expect(await shorterFirst.ended()).toEqual([]);
  await shorterFirst.pass(1);
  expect(await shorterFirst.ended()).toEqual([
    early["out/a"] ?? "",
    last["out/a"] ?? "",
  ]);

  const longerFirst = await scene();
  await longerFirst.choose(30);
  const first = await longerFirst.collect({ "out/a": "a1" });
  await longerFirst.choose(7);
  const second = await longerFirst.collect({ "out/a": "a2" });
  await longerFirst.pass(7);
  expect(await longerFirst.ended()).toEqual([second["out/a"] ?? ""]);
  await longerFirst.pass(23);
  expect(await longerFirst.ended()).toEqual([
    first["out/a"] ?? "",
    second["out/a"] ?? "",
  ]);
});

test("a version collected before the choice stays when all the later ones end", async () => {
  const { choose, collect, ended, pass } = await scene();
  await collect({ "out/a": "a1" });
  await choose(30);
  const second = await collect({ "out/a": "a2" });
  await choose(7);
  const third = await collect({ "out/a": "a3" });
  await pass(LONG);
  expect(await ended()).toEqual([second["out/a"] ?? "", third["out/a"] ?? ""]);
});

test("a new version brings no ended one back", async () => {
  const { choose, collect, ended, pass } = await scene();
  await choose(7);
  const first = await collect({ "out/a": "a1" });
  await pass(7);
  await collect({ "out/a": "a2" });
  expect(await ended()).toEqual([first["out/a"] ?? ""]);
});

test("one object at two paths ends with the later of them", async () => {
  const { choose, collect, ended, pass } = await scene();
  await choose(7);
  const first = await collect({ "out/a": "same" });
  const key = first["out/a"] ?? "";
  await pass(5);
  await collect({ "out/a": key, "out/copy": key });
  await pass(5);
  expect(await ended()).toEqual([]);
  await pass(2);
  expect(await ended()).toEqual([key]);
});

test("an output first collected while an approval was awaited counts its days from the save after it", async () => {
  const { choose, chosenEarlier, collect, ended, pass, wait } = await scene();
  await choose(30);
  await chosenEarlier(60);
  const waited = await wait("a1");
  await choose(7);
  await pass(LONG);
  expect(await ended()).toEqual([]);

  await collect({ "out/a": waited });
  await pass(6);
  expect(await ended()).toEqual([]);
  // Later saves that name it give it no other end.
  await collect({ "out/a": waited, "out/b": "b1" });
  await pass(1);
  expect(await ended()).toEqual([waited]);
});

test.each([
  ["before a period was chosen", false],
  // The choice may have been answered only after the wait began.
  ["within a minute after one was chosen", true],
])("an output collected in a wait %s never ends", async (_when, chosen) => {
  const { choose, collect, ended, pass, wait } = await scene();
  if (chosen) await choose(7);
  const waited = await wait("a1", chosen ? 0 : 30);
  if (!chosen) await choose(7);
  await collect({ "out/a": waited });
  await collect({ "out/a": waited, "out/copy": waited });
  await pass(LONG);
  expect(await ended()).toEqual([]);
});

test("an output collected in a wait never ends once a period was given up since", async () => {
  const { choose, chosenEarlier, collect, ended, pass, wait } = await scene();
  await choose(7);
  await chosenEarlier(60);
  const waited = await wait("a1", 30);
  await choose(null);
  await choose(7);
  await chosenEarlier(20);
  await collect({ "out/a": waited });
  await pass(LONG);
  expect(await ended()).toEqual([]);

  // Given an end by the save after the wait, then freed of it.
  const given = await scene();
  await given.choose(7);
  await given.chosenEarlier(60);
  const freed = await given.wait("a1", 30);
  await given.collect({ "out/a": freed });
  expect((await given.choose(null)).ends_taken_off).toBe(1);
  await given.choose(7);
  await given.collect({ "out/a": freed });
  await given.pass(LONG);
  expect(await given.ended()).toEqual([]);
});

test("going back to no period takes every end off for good, in that workspace alone", async () => {
  const { choose, collect, ended, pass } = await scene();
  const other = await scene();
  await other.choose(30);
  const others = await other.collect({ "out/a": "a1" });
  expect((await choose(30)).ends_taken_off).toBeUndefined();
  const old = await collect({ "out/a": "a1", "out/b": "b1" });
  await pass(30);
  expect(await ended()).toHaveLength(2);

  expect((await choose(null)).ends_taken_off).toBe(2);
  expect(await ended()).toEqual([]);
  await choose(7);
  const fresh = await collect({ "out/a": "a2", "out/b": old["out/b"] ?? "" });
  await pass(LONG);

  expect(await ended()).toEqual([fresh["out/a"] ?? ""]);
  await other.pass(30);
  expect(await other.ended()).toEqual([others["out/a"] ?? ""]);
});

test("what is being deleted is not brought back, and counts no more", async () => {
  const { choose, collect, counted, ended, listed, pass, sessionId, store } =
    await scene();
  await choose(7);
  const first = await collect({ "out/a": "a1", "out/b": "b1" });
  await pass(7);
  const gone = [first["out/a"] ?? "", first["out/b"] ?? ""];
  expect(
    [...(await store.endOutputs(sessionId, { dryRun: true }))].sort(),
  ).toEqual(gone);
  // A dry run marks nothing: the ends still come off.
  const second = await scene();
  await second.choose(7);
  await second.collect({ "out/a": "a1" });
  await second.pass(7);
  await second.store.endOutputs(second.sessionId, { dryRun: true });
  expect((await second.choose(null)).ends_taken_off).toBe(1);

  expect(
    [...(await store.endOutputs(sessionId, { dryRun: false }))].sort(),
  ).toEqual(gone);
  expect((await choose(null)).ends_taken_off).toBeUndefined();
  expect(await ended()).toEqual(gone);
  await store.outputsPurged(sessionId, new Set(gone));
  expect(await counted()).toEqual([]);
  expect(await listed()).toBe(false);

  // A worker that names the old object again, and one that stores it again.
  await choose(7);
  const again = await collect({ "out/a": "a1", "out/b": first["out/b"] ?? "" });
  expect(await counted()).toEqual([again["out/a"] ?? ""]);
  expect(await ended()).toEqual(gone);
  await pass(7);
  expect(await ended()).toEqual([...gone, again["out/a"] ?? ""].sort());
});
