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
import {
  addBusinessDays,
  SLACK_UNINSTALL_DUE_BUSINESS_DAYS,
  SLACK_UNINSTALL_PURGE_BUSINESS_DAYS,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = randomUUID();
const APP = "A0PURGE";
const TEAM = "T0PURGE";
const KEY = { workspaceId: WORKSPACE, appId: APP, teamId: TEAM };

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows the seeded rows name are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(`
    DELETE FROM slack_uninstall_purges; DELETE FROM slack_installations;`);
  await registerSlackInstallation(db, KEY);
  await verifySlackInstallation(db, { ...KEY, botUserId: "U0BOT" });
  await client.exec(
    "UPDATE slack_installations SET verified_at = now() - interval '1 hour'",
  );
});

const uninstall = (sentAt?: Date) =>
  createPostgresSlackInstallStore(db).revokeInstallation(KEY, sentAt);

const bookings = () => db.select().from(schema.slackUninstallPurges);

describe("booking the delete after an uninstall", () => {
  test("is due on the 14th business day and starts on the 7th", async () => {
    await uninstall();
    const [booking] = await bookings();
    if (!booking) throw new Error("nothing was booked");
    expect(booking.dueAt).toEqual(
      addBusinessDays(booking.revokedAt, SLACK_UNINSTALL_DUE_BUSINESS_DAYS),
    );
    expect(booking.purgeAfter).toEqual(
      addBusinessDays(booking.revokedAt, SLACK_UNINSTALL_PURGE_BUSINESS_DAYS),
    );
    expect(booking.cancelledAt).toBeNull();
  });

  test("is not made by an event sent before a reinstall", async () => {
    expect(await uninstall(new Date(Date.now() - 2 * 3_600_000))).toBe(
      "superseded",
    );
    expect(await bookings()).toEqual([]);
  });

  test("keeps its deadline when the event repeats", async () => {
    await uninstall();
    const first = await bookings();
    await uninstall();
    expect(await bookings()).toEqual(first);
  });

  test("is cancelled by a reinstall, and the next removal books anew", async () => {
    await uninstall();
    await registerSlackInstallation(db, KEY);
    await verifySlackInstallation(db, { ...KEY, botUserId: "U0BOT" });
    expect((await bookings()).map((row) => row.cancelledAt)).toEqual([
      expect.any(Date),
    ]);
    await uninstall();
    const rows = await bookings();
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.cancelledAt === null)).toHaveLength(1);
  });
});
