import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WaitTargetKind } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import {
  armedWait,
  type WaitWorld,
  waitSession,
  waitWorld,
} from "@werft-ai/db/testing/waits";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { waitWorkerHold } from "./wait-worker-hold.ts";

let client: PGlite;
let db: Database;
let world: WaitWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
  world = await waitWorld(db);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const holdUntil = (sessionId: string = world.sessionId) =>
  waitWorkerHold(db, "on")?.(sessionId);

const SOON = new Date("2126-01-01T00:00:00.000Z");
const LATER = new Date("2126-01-02T00:00:00.000Z");

const waitFor = (
  kind: Exclude<WaitTargetKind, "slack_reply">,
  pullRequestNumber: number,
  expiresAt = SOON,
) =>
  armedWait(db, world, {
    target: { kind, repositoryId: "acme/api", pullRequestNumber },
    expiresAt,
  });

test("a session that waits for checks holds its worker until the last such wait ends, and no other session's", async () => {
  expect(await holdUntil()).toBeNull();
  await waitFor("pr_checks", 1, LATER);
  await waitFor("pr_checks", 2, SOON);
  expect(await holdUntil()).toEqual(LATER);
  expect(await holdUntil(await waitSession(db, world))).toBeNull();
});

test("a review or a merge holds no worker, nor does a wait for checks that waits no more", async () => {
  await waitFor("pr_review", 1);
  await waitFor("pr_merged", 1);
  expect(await holdUntil()).toBeNull();
  const checks = await waitFor("pr_checks", 1);
  await db.execute(sql`
    UPDATE agent_waits
    SET state = 'held', held_reason = 'budget', held_at = now()
    WHERE id = ${checks}::uuid`);
  expect(await holdUntil()).toBeNull();
});

test("with waits off, one armed before holds nothing", async () => {
  await waitFor("pr_checks", 1);
  expect(waitWorkerHold(db, "off")).toBeUndefined();
});
