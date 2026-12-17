import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SLACK_PEOPLE_KINDS_MAX_AGE_MS } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { workspaces } from "../schema.ts";
import { slackPeopleKinds, slackPeopleReads } from "./schema-slack-people.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { createPostgresSlackPeopleKindStore } from "./slack-people-kinds.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

async function installed() {
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const key = {
    appId: `A${randomUUID().slice(0, 8).toUpperCase()}`,
    teamId: `T${randomUUID().slice(0, 8).toUpperCase()}`,
  };
  const registered = await registerSlackInstallation(db, {
    ...key,
    workspaceId,
  });
  if (registered.outcome === "app_deleted") throw new Error("app deleted");
  await verifySlackInstallation(db, { ...key, botUserId: "U0BOT" });
  // Times are milliseconds: a read in the verify's millisecond is refused.
  await Bun.sleep(2);
  return { key, workspaceId, installationId: registered.installation.id };
}

const kindsOf = async (installationId: string, ids: string[]) =>
  Object.fromEntries(
    (await createPostgresSlackPeopleKindStore(db).kindsOf(installationId, ids))
      .kinds,
  );

test("a whole read is kept, and answers the kinds of the ids asked and when the read began", async () => {
  const { installationId } = await installed();
  const store = createPostgresSlackPeopleKindStore(db);
  const before = await store.kindsOf(installationId, ["U0A"]);
  expect(before.readAt).toBeNull();
  expect(
    await store.rememberRead(
      installationId,
      [
        { slackUserId: "U0A", kind: "member" },
        { slackUserId: "U0B", kind: "guest" },
        { slackUserId: "U0C", kind: "external" },
        // users.list may name someone twice across pages.
        { slackUserId: "U0A", kind: "member" },
      ],
      before.checkedAt,
    ),
  ).toBe("kept");
  const after = await store.kindsOf(installationId, ["U0A", "U0B", "U0NONE"]);
  expect(after.readAt?.toISOString()).toBe(before.checkedAt.toISOString());
  expect(Object.fromEntries(after.kinds)).toEqual({
    U0A: "member",
    U0B: "guest",
  });
});

test("a read of 20,000 people is kept whole", async () => {
  const { installationId } = await installed();
  const store = createPostgresSlackPeopleKindStore(db);
  const { checkedAt } = await store.kindsOf(installationId, []);
  const people = Array.from({ length: 20_000 }, (_, i) => ({
    slackUserId: `U0P${i}`,
    kind: i === 19_999 ? ("guest" as const) : ("member" as const),
  }));
  expect(await store.rememberRead(installationId, people, checkedAt)).toBe(
    "kept",
  );
  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(slackPeopleKinds)
    .where(eq(slackPeopleKinds.installationId, installationId));
  expect(Number(row?.count)).toBe(20_000);
  expect(await kindsOf(installationId, ["U0P19999"])).toEqual({
    U0P19999: "guest",
  });
});

test("an event's later word survives a read that began before it; an older event changes nothing", async () => {
  const { installationId } = await installed();
  const store = createPostgresSlackPeopleKindStore(db);
  const { checkedAt } = await store.kindsOf(installationId, []);
  await store.rememberRead(
    installationId,
    [{ slackUserId: "U0A", kind: "member" }],
    checkedAt,
  );
  await store.applyChange({
    installationId,
    slackUserId: "U0A",
    kind: "guest",
    seenAt: new Date(checkedAt.getTime() + 1_000),
  });
  expect(await kindsOf(installationId, ["U0A"])).toEqual({ U0A: "guest" });
  // A read that began between the two never undoes the later event.
  expect(
    await store.rememberRead(
      installationId,
      [{ slackUserId: "U0A", kind: "member" }],
      new Date(checkedAt.getTime() + 500),
    ),
  ).toBe("kept");
  expect(await kindsOf(installationId, ["U0A"])).toEqual({ U0A: "guest" });
  await store.applyChange({
    installationId,
    slackUserId: "U0A",
    kind: "member",
    seenAt: new Date(checkedAt.getTime() + 200),
  });
  expect(await kindsOf(installationId, ["U0A"])).toEqual({ U0A: "guest" });
  // A member word more than a second newer moves it, and a new person joins.
  await store.applyChange({
    installationId,
    slackUserId: "U0A",
    kind: "member",
    seenAt: new Date(checkedAt.getTime() + 2_500),
  });
  await store.applyChange({
    installationId,
    slackUserId: "U0NEW",
    kind: "guest",
    seenAt: new Date(checkedAt.getTime() + 2_500),
  });
  expect(await kindsOf(installationId, ["U0A", "U0NEW"])).toEqual({
    U0A: "member",
    U0NEW: "guest",
  });
});

test("a demotion told while the install's first whole read runs, or its read after a new verification, survives that read", async () => {
  const { key, workspaceId, installationId } = await installed();
  const store = createPostgresSlackPeopleKindStore(db);
  const demotedWhileRead = async () => {
    const { checkedAt: readBegan } = await store.kindsOf(installationId, []);
    // users.list gave U0A as a member; five seconds on Slack made them a
    // guest and told it before the read ended.
    await store.applyChange({
      installationId,
      slackUserId: "U0A",
      kind: "guest",
      seenAt: new Date(readBegan.getTime() + 5_000),
    });
    // Until the read is kept, the kinds still answer nothing.
    expect((await store.kindsOf(installationId, ["U0A"])).readAt).toBeNull();
    expect(
      await store.rememberRead(
        installationId,
        [{ slackUserId: "U0A", kind: "member" }],
        readBegan,
      ),
    ).toBe("kept");
    expect(await kindsOf(installationId, ["U0A"])).toEqual({ U0A: "guest" });
  };
  await demotedWhileRead();
  expect(
    await createPostgresSlackInstallStore(db).revokeInstallation(key, null),
  ).toBe("revoked");
  const again = await registerSlackInstallation(db, { ...key, workspaceId });
  expect(again).toMatchObject({
    outcome: "registered",
    installation: { id: installationId },
  });
  await verifySlackInstallation(db, { ...key, botUserId: "U0BOT" });
  await Bun.sleep(2);
  await demotedWhileRead();
});

test("a word within a second of another: a guest or external wins, in either order; a member wins only past the second", async () => {
  const { installationId } = await installed();
  const store = createPostgresSlackPeopleKindStore(db);
  const { checkedAt } = await store.kindsOf(installationId, []);
  // A read that began at .500 of a second, and an event of that same second
  // whose time Slack cut to its start.
  const second = (Math.floor(checkedAt.getTime() / 1000) + 2) * 1000;
  const readBegan = new Date(second + 500);
  const event = (slackUserId: string, kind: "guest" | "external") =>
    store.applyChange({
      installationId,
      slackUserId,
      kind,
      seenAt: new Date(second),
    });
  const read = (slackUserId: string) =>
    store.rememberRead(
      installationId,
      [{ slackUserId, kind: "member" }],
      readBegan,
    );
  // The read is kept before the event lands, and after it.
  expect(await read("U0A")).toBe("kept");
  await event("U0A", "guest");
  await event("U0B", "external");
  expect(await read("U0B")).toBe("kept");
  expect(await kindsOf(installationId, ["U0A", "U0B"])).toEqual({
    U0A: "guest",
    U0B: "external",
  });
  // A member word a second after the guest's changes nothing; past it, wins.
  const promoted = (ms: number) =>
    store.applyChange({
      installationId,
      slackUserId: "U0A",
      kind: "member",
      seenAt: new Date(second + ms),
    });
  await promoted(1_000);
  expect(await kindsOf(installationId, ["U0A"])).toEqual({ U0A: "guest" });
  await promoted(1_001);
  expect(await kindsOf(installationId, ["U0A"])).toEqual({ U0A: "member" });
});

test("an event told before the install's verification, or after its revoke, is not kept", async () => {
  const { key, installationId } = await installed();
  const store = createPostgresSlackPeopleKindStore(db);
  const { checkedAt } = await store.kindsOf(installationId, []);
  await store.applyChange({
    installationId,
    slackUserId: "U0A",
    kind: "guest",
    seenAt: new Date(checkedAt.getTime() - 60_000),
  });
  expect(
    await createPostgresSlackInstallStore(db).revokeInstallation(key, null),
  ).toBe("revoked");
  await store.applyChange({
    installationId,
    slackUserId: "U0B",
    kind: "guest",
    seenAt: new Date(checkedAt.getTime() + 60_000),
  });
  const rows = await db
    .select()
    .from(slackPeopleKinds)
    .where(eq(slackPeopleKinds.installationId, installationId));
  expect(rows).toEqual([]);
});

test("a read that began before the install's verification, or past the max age, is not kept", async () => {
  const { key, installationId } = await installed();
  const store = createPostgresSlackPeopleKindStore(db);
  const { checkedAt } = await store.kindsOf(installationId, []);
  const people = [{ slackUserId: "U0A", kind: "member" as const }];
  expect(
    await store.rememberRead(
      installationId,
      people,
      new Date(checkedAt.getTime() - SLACK_PEOPLE_KINDS_MAX_AGE_MS - 1_000),
    ),
  ).toBe("stale");
  await Bun.sleep(2);
  await verifySlackInstallation(db, { ...key, botUserId: "U0BOT" });
  expect(await store.rememberRead(installationId, people, checkedAt)).toBe(
    "overtaken",
  );
  expect((await store.kindsOf(installationId, ["U0A"])).readAt).toBeNull();
});

test("revoking the install drops its people and its read", async () => {
  const { key, installationId } = await installed();
  const store = createPostgresSlackPeopleKindStore(db);
  const { checkedAt } = await store.kindsOf(installationId, []);
  await store.rememberRead(
    installationId,
    [{ slackUserId: "U0A", kind: "guest" }],
    checkedAt,
  );
  const other = await installed();
  await store.rememberRead(
    other.installationId,
    [{ slackUserId: "U0A", kind: "guest" }],
    (await store.kindsOf(other.installationId, [])).checkedAt,
  );
  expect(
    await createPostgresSlackInstallStore(db).revokeInstallation(key, null),
  ).toBe("revoked");
  for (const table of [slackPeopleKinds, slackPeopleReads]) {
    const rows = await db
      .select({ installationId: table.installationId })
      .from(table);
    expect(rows).toEqual([{ installationId: other.installationId }]);
  }
});

test("a kind other than member, guest or external is refused", async () => {
  const { installationId } = await installed();
  const refused = await db
    .insert(slackPeopleKinds)
    .values({
      installationId,
      slackUserId: "U0A",
      kind: "admin" as "member",
      seenAt: new Date(),
    })
    .execute()
    .then(
      () => null,
      (error: unknown) => error,
    );
  expect(String((refused as { cause?: unknown } | null)?.cause)).toContain(
    "slack_people_kinds_kind_check",
  );
});
