import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import {
  deliverTurn,
  runNextTurn,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  claimedSession,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { sessionHidingOf } from "./cleanup-hidden.ts";
import { bringBack, putAway, removalCause } from "./put-away.ts";
import { turnClock } from "./task-close.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterEach(() => client.close());

const workspaceId = randomUUID();
const person = testCaller(workspaceId);
const gateway = () => testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));

const causeOf = async (sessionId: string) =>
  rowsOf<{ state: string; cause: string; stored: string | null }>(
    await db.execute(sql`
      SELECT c.state, ${removalCause} AS cause, c.cause AS stored
      FROM session_cleanups c WHERE c.session_id = ${sessionId}::uuid`),
  )[0];

const unused = (sessionId: string) =>
  putAway(db, {
    cause: "unused",
    sessionId,
    noticeId: randomUUID(),
    periodDays: 30,
    clock: turnClock(slackSessionCloseParticipation, "any"),
  });

describe("a session put away and brought back", () => {
  const hiddenId = randomUUID();
  test.each([
    [
      "by a person",
      (sessionId: string) =>
        putAway(db, {
          cause: "person_hid",
          hiddenId,
          sessions: [{ sessionId, relation: "own" }],
        }),
      () => bringBack(db, { cause: "person_hid", hiddenId }),
    ],
    [
      "as unused",
      (sessionId: string) => unused(sessionId),
      (sessionId: string) =>
        bringBack(db, {
          cause: "unused",
          sessionId,
          userId: randomUUID(),
        }),
    ],
  ])("%s goes on where it was once back", async (_how, away, back) => {
    const worker = await claimedSession(db, gateway(), person);
    await runNextTurn(gateway(), worker);
    const { sessionId } = worker;

    await away(sessionId);
    const hidden = async () =>
      (await sessionHidingOf(db, sessionId)) !== null ||
      (await causeOf(sessionId))?.state === "deleted";
    expect(await hidden()).toBe(true);
    await back(sessionId);
    expect(await hidden()).toBe(false);

    await sendInput(db, person, sessionId, "go on");
    const turn = await deliverTurn(gateway(), worker);
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT message FROM turns WHERE session_id = ${sessionId}::uuid
            AND id = ${Number(turn)}`),
      ),
    ).toEqual([{ message: "go on" }]);
  });
});

describe("what put a session away", () => {
  const session = async () =>
    (await claimedSession(db, gateway(), person)).sessionId;

  test.each(["person_deleted", "slack_removed", "recorded"] as const)(
    "%s is kept",
    async (cause) => {
      const sessionId = await session();
      await putAway(db, { cause, sessionId });
      expect(await causeOf(sessionId)).toEqual({
        state: "purging",
        cause,
        stored: cause,
      });
    },
  );

  test("a deletion made again after a restore keeps the cause the backup had", async () => {
    const sessionId = await session();
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId,
      state: "notified",
    });
    await unused(sessionId);
    await putAway(db, { cause: "recorded", sessionId });
    expect((await causeOf(sessionId))?.stored).toBe("unused");
  });

  test.each(["deleted", "purging", "purged"] as const)(
    "a session already %s is not booked as unused again",
    async (state) => {
      const sessionId = await session();
      await seedSessionCleanup(db, { sessionId, workspaceId, state });
      expect(await unused(sessionId)).toBeNull();
      expect((await causeOf(sessionId))?.state).toBe(state);
    },
  );

  test("an owner's deletion of one hidden as unused too is theirs", async () => {
    const sessionId = await session();
    await seedSessionCleanup(db, { sessionId, workspaceId, state: "deleted" });
    await putAway(db, { cause: "person_deleted", sessionId });
    expect((await causeOf(sessionId))?.stored).toBe("person_deleted");
  });

  test("a row an earlier release left without one is told by what else it kept", async () => {
    const unused = await session();
    const purging = await session();
    const byPerson = await session();
    const bySlack = await session();
    const recorded = await session();
    await seedSessionCleanup(db, {
      sessionId: unused,
      workspaceId,
      state: "deleted",
    });
    for (const sessionId of [purging, byPerson, bySlack, recorded]) {
      await seedSessionCleanup(db, {
        sessionId,
        workspaceId,
        state: "purging",
      });
    }
    await putAway(db, {
      cause: "person_hid",
      hiddenId: randomUUID(),
      sessions: [{ sessionId: byPerson, relation: "own" }],
    });
    await client.query(`SET session_replication_role = replica`);
    await client.query(
      `INSERT INTO slack_uninstall_purges (installation_id, workspace_id,
         revoked_at, purge_after, due_at, session_ids)
       VALUES (gen_random_uuid(), $1, now(), now(), now(), ARRAY[$2::uuid])`,
      [workspaceId, bySlack],
    );
    await client.query(`SET session_replication_role = origin`);
    await client.query(
      "UPDATE session_cleanups SET deleted_at = notified_at WHERE session_id = $1",
      [recorded],
    );
    expect(
      await Promise.all(
        [unused, purging, byPerson, bySlack, recorded].map(causeOf),
      ),
    ).toMatchObject(
      ["unused", "unused", "person_deleted", "slack_removed", "recorded"].map(
        (cause) => ({ cause, stored: null }),
      ),
    );
  });
});
