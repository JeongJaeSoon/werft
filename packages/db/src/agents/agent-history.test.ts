import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { InvalidCursorError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentActivationEvents,
  agentReleases,
  agents,
  agentVersions,
} from "../schema.ts";
import { deletedBy } from "../soft-delete.ts";
import { idOf, newWorkspaceAdmin } from "../testing/people.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresAgentHistory } from "./agent-history.ts";
import { createPostgresAgentStore } from "./agents.ts";

const COUNT = 120;

let client: PGlite;
let db: Database;
let workspaceId: string;
let ownerUserId: string;
let agentId: string;
/** Oldest first, as they were saved. */
let versionIds: string[];
let releaseIds: string[];

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const owner = await newWorkspaceAdmin(db);
  workspaceId = owner.ownerId;
  ownerUserId = idOf(owner);
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.workspaceId, workspaceId));
  agentId = agent?.id ?? "";
  // The fixture's card is not one a screen reads, and nobody made its rows,
  // which are insert-only.
  await client.exec("SET session_replication_role = replica");
  await db.update(agentVersions).set({
    card: {
      role: "Engineer",
      instructions: "Fix the build.",
      model: TEST_MODEL,
      capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
      language: "follow-user",
      rules: [],
    },
    createdBy: idOf(owner),
  });
  await db.update(agentReleases).set({ createdBy: idOf(owner) });
  await client.exec("SET session_replication_role = origin");
  // Three saves share each time, so the order rests on the id as well.
  await db.execute(sql`
    INSERT INTO agent_versions
    SELECT (jsonb_populate_record(v, jsonb_build_object(
      'id', gen_random_uuid(), 'version_no', v.version_no + n,
      'content_sha256', encode(sha256(n::text::bytea), 'hex')))).*
    FROM agent_versions v, generate_series(1, ${COUNT - 1}) n
    WHERE v.agent_id = ${agentId}`);
  await db.execute(sql`
    INSERT INTO agent_releases
    SELECT (jsonb_populate_record(r, jsonb_build_object(
      'id', 'sha256:' || encode(sha256(('r' || n)::bytea), 'hex'),
      'version_id', v.id,
      'created_at', r.created_at + (n / 3) * interval '1 microsecond'
        + interval '1 second'))).*
    FROM agent_releases r, generate_series(1, ${COUNT - 1}) n
    JOIN agent_versions v ON v.agent_id = ${agentId} AND v.version_no = n + 1
    WHERE r.agent_id = ${agentId}`);
  versionIds = (
    await db
      .select({ id: agentVersions.id })
      .from(agentVersions)
      .where(eq(agentVersions.agentId, agentId))
      .orderBy(agentVersions.versionNo)
  ).map(({ id }) => id);
  releaseIds = (
    await db
      .select({ id: agentReleases.id })
      .from(agentReleases)
      .where(eq(agentReleases.agentId, agentId))
      .orderBy(agentReleases.createdAt, agentReleases.id)
  ).map(({ id }) => id);
}, 60_000);

afterAll(() => client.close());

const detail = async () => {
  const read = await createPostgresAgentStore(db).get(workspaceId, agentId);
  if (!read) throw new Error("the agent is there");
  return read;
};
const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);

test("an agent's answer holds the newest fifty, and the cursors read every older one once", async () => {
  expect(versionIds).toHaveLength(COUNT);
  expect(releaseIds).toHaveLength(COUNT);
  await db
    .update(agents)
    .set({ activeReleaseId: releaseIds.at(-1) })
    .where(eq(agents.id, agentId));
  const read = await detail();
  expect(ids(read.versions)).toEqual(versionIds.slice(-50));
  expect(ids(read.settings_history)).toEqual(releaseIds.slice(-50));

  const history = createPostgresAgentHistory(db);
  const versions = [...read.versions].reverse();
  for (let next = read.versions_next_cursor; next; ) {
    const page = await history.versions(workspaceId, agentId, {
      cursor: next,
      limit: 30,
    });
    versions.push(...(page?.items ?? []));
    next = page?.next_cursor;
  }
  expect(ids(versions).reverse()).toEqual(versionIds);

  const settings = [...read.settings_history].reverse();
  for (let next = read.settings_history_next_cursor; next; ) {
    const page = await history.settingsHistory(workspaceId, agentId, {
      cursor: next,
      limit: 35,
    });
    const items = page?.items ?? [];
    settings.push(...items);
    expect(new Set(page?.versions.map(({ id }) => id))).toEqual(
      new Set(items.map((item) => item.version_id)),
    );
    expect(page?.people?.map((person) => person.user_id) ?? []).toEqual([
      ...new Set(items.flatMap((item) => item.created_by ?? [])),
    ]);
    next = page?.next_cursor;
  }
  expect(ids(settings).reverse()).toEqual(releaseIds);
});

test("the active settings and the draft are in the answer however old they are, with their versions", async () => {
  // Rolled back from a newer one to one older than the page.
  await client.exec("SET session_replication_role = replica");
  const turnedOn = [100, 3].map((at, i) => ({
    id: randomUUID(),
    workspaceId,
    agentId,
    kind: "activated",
    releaseId: releaseIds[at] as string,
    activationRevision: i + 1,
    actorUserId: randomUUID(),
    receiptId: randomUUID(),
    createdAt: new Date(Date.UTC(2026, 9, 11 + i)),
  }));
  await db.insert(agentActivationEvents).values(turnedOn);
  await client.exec("SET session_replication_role = origin");
  await db
    .update(agents)
    .set({
      activeReleaseId: releaseIds[3],
      draftVersionId: versionIds[7],
      draftConnectionId: "main",
    })
    .where(eq(agents.id, agentId));
  const read = await detail();
  expect(read.active_settings).toMatchObject({
    id: releaseIds[3] as string,
    activated_at: "2026-10-12T00:00:00.000Z",
    deactivated_at: null,
  });
  expect(
    read.settings_history.find((row) => row.id === releaseIds[100]),
  ).toMatchObject({
    activated_at: "2026-10-11T00:00:00.000Z",
    deactivated_at: "2026-10-12T00:00:00.000Z",
  });
  expect(ids(read.settings_history)).toEqual([
    releaseIds[3] as string,
    ...releaseIds.slice(-50),
  ]);
  expect(ids(read.versions)).toEqual(
    versionIds.filter(
      (id, at) =>
        at >= COUNT - 50 || at === 7 || id === read.active_settings?.version_id,
    ),
  );
  expect(read.versions).toHaveLength(52);
});

test("settings whose id this build cannot read are named as stored, and the page after them still reads", async () => {
  const id = "x".repeat(200);
  await db.execute(sql`
    INSERT INTO agent_releases
    SELECT (jsonb_populate_record(r, jsonb_build_object(
      'id', ${id}::text, 'created_at', r.created_at + interval '1 day'))).*
    FROM agent_releases r WHERE r.id = ${releaseIds.at(-1)}`);
  const { settingsHistory } = createPostgresAgentHistory(db);
  const page = await settingsHistory(workspaceId, agentId, { limit: 1 });
  expect(page).toMatchObject({
    items: [],
    unreadable_settings: [{ id, reason_code: "row_unreadable" }],
  });
  const next = await settingsHistory(workspaceId, agentId, {
    limit: 1,
    cursor: page?.next_cursor ?? "",
  });
  expect(ids(next?.items ?? [])).toEqual(releaseIds.slice(-1));
});

test("another workspace's agent and a deleted one have no pages, and a cursor of another list is refused", async () => {
  const history = createPostgresAgentHistory(db);
  const reads = [history.versions, history.settingsHistory];
  for (const read of reads) {
    expect(await read(randomUUID(), agentId, { limit: 50 })).toBeNull();
    await expect(
      read(workspaceId, agentId, { limit: 50, cursor: "nonsense" }),
    ).rejects.toThrow(InvalidCursorError);
  }
  await db
    .update(agents)
    .set({ status: "archived", ...deletedBy(ownerUserId) })
    .where(eq(agents.id, agentId));
  for (const read of reads) {
    expect(await read(workspaceId, agentId, { limit: 50 })).toBeNull();
  }
});
