import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import { createPostgresSlackUninstallPurge } from "./slack-uninstall-purge.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  made = 0;
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

type Thread = {
  sessionId: string;
  workspaceId: string;
  appId: string;
  installationId: string;
};

let made = 0;

/**
 * Gives the session a thread through an install of its own. The fixture makes
 * the agent's app, of which an agent has one, so a later thread gets only an
 * install, binding and link.
 */
async function threadOf(sessionId: string) {
  made += 1;
  if (made === 1) return fixtureSessionThread(db, sessionId);
  const [row] = await db
    .select({
      ownerId: schema.sessions.ownerId,
      workspaceId: schema.agents.workspaceId,
      releaseId: schema.agentReleases.id,
      agentId: schema.agentReleases.agentId,
    })
    .from(schema.sessions)
    .innerJoin(
      schema.agentReleases,
      eq(schema.agentReleases.id, schema.sessions.agentReleaseId),
    )
    .innerJoin(
      schema.agents,
      eq(schema.agents.id, schema.agentReleases.agentId),
    )
    .where(eq(schema.sessions.id, sessionId));
  if (!row) throw new Error("the session names no release");
  const installationId = randomUUID();
  const bindingId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: row.workspaceId,
    appId: `A${installationId.slice(0, 8).toUpperCase()}`,
    teamId: "T1",
    status: "verified",
    botUserId: "UBOT",
    verifiedAt: new Date(),
  });
  await db.insert(schema.surfaceBindings).values({
    id: bindingId,
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: `C${made}`,
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  await db.insert(schema.sessionLinks).values({
    id: randomUUID(),
    workspaceId: row.workspaceId,
    ownerId: row.ownerId,
    sessionId,
    installationId,
    surfaceBindingId: bindingId,
    surfaceRef: `slack:T1:C${made}:100.1`,
    channelId: `C${made}`,
    threadId: "100.1",
    openedByTs: "100.1",
    agentId: row.agentId,
    releaseId: row.releaseId,
    role: "primary",
    muted: false,
    createdBy: null,
  });
  return { workspaceId: row.workspaceId };
}

/** A session with a Slack thread through its own install, started from `channel`. */
async function thread(channel: "slack" | "web"): Promise<Thread> {
  const { sessionId } = await newPartitionedSession(db, "boundary");
  const { workspaceId } = await threadOf(sessionId);
  await db.execute(sql`
    UPDATE sessions SET channel = ${channel}, workspace_id = ${workspaceId}::uuid
    WHERE id = ${sessionId}::uuid`);
  const [install] = rowsOf<{ appId: string; installationId: string }>(
    await db.execute(sql`
      SELECT i.app_id AS "appId", i.id AS "installationId"
      FROM session_links l JOIN slack_installations i ON i.id = l.installation_id
      WHERE l.session_id = ${sessionId}::uuid`),
  );
  if (!install) throw new Error("no install");
  return { sessionId, workspaceId, ...install };
}

const remove = (t: Thread) =>
  createPostgresSlackInstallStore(db).revokeInstallation({
    workspaceId: t.workspaceId,
    appId: t.appId,
    teamId: "T1",
  });

// Past every booking's day.
const DUE = new Date(Date.now() + 40 * 86_400_000);
const purge = () =>
  createPostgresSlackUninstallPurge(db).run(DUE, (error) => {
    throw error;
  });

const state = async (id: string) =>
  rowsOf<{ admission: string; cleanup: string | null }>(
    await db.execute(sql`
      SELECT s.admission_state AS admission, c.state AS cleanup
      FROM sessions s LEFT JOIN session_cleanups c ON c.session_id = s.id
      WHERE s.id = ${id}::uuid`),
  )[0];

const ACTIVE = { admission: "active", cleanup: null };

/** A finished Slack turn of team T1, as a thread's message leaves it. */
async function slackTurn(sessionId: string, message: string) {
  await db.execute(sql`
    INSERT INTO turns (session_id, sequence, message, status, channel,
      slack_message)
    VALUES (${sessionId}::uuid, 2, ${message}, 'completed', 'slack',
      ${JSON.stringify({ team_id: "T1", channel_id: "C1", ts: "2.1" })}::jsonb)`);
}

const message = async (sessionId: string) =>
  rowsOf<{ message: string }>(
    await db.execute(sql`
      SELECT message FROM turns
      WHERE session_id = ${sessionId}::uuid AND sequence = 2`),
  )[0]?.message;

/** The session belongs to another workspace than its link and install do. */
async function moveToOtherWorkspace(sessionId: string) {
  await client.exec("SET session_replication_role = replica");
  await db.execute(sql`
    UPDATE sessions SET workspace_id = ${randomUUID()}::uuid
    WHERE id = ${sessionId}::uuid`);
  await client.exec("SET session_replication_role = origin");
}

describe("what a removed install's deletion leaves alone", () => {
  test("a session of another workspace that names the install", async () => {
    const removed = await thread("slack");
    const started = await thread("slack");
    const joined = await thread("web");
    await slackTurn(joined.sessionId, "kept words");
    // Their links name the removed install, as a stray row could.
    await client.exec("SET session_replication_role = replica");
    await db.execute(sql`
      UPDATE session_links SET installation_id = ${removed.installationId}::uuid,
        surface_ref = surface_ref || ':' || session_id
      WHERE session_id IN (${started.sessionId}::uuid, ${joined.sessionId}::uuid)`);
    await client.exec("SET session_replication_role = origin");
    await moveToOtherWorkspace(started.sessionId);
    await moveToOtherWorkspace(joined.sessionId);
    await remove(removed);

    await purge();
    expect(await state(started.sessionId)).toEqual(ACTIVE);
    expect(await message(joined.sessionId)).toBe("kept words");
    expect(await state(removed.sessionId)).toEqual({
      admission: "closed",
      cleanup: "purging",
    });
  });

  test("a web session that joined only another install's thread", async () => {
    const removed = await thread("web");
    const other = await thread("web");
    await slackTurn(removed.sessionId, "words of the removed install");
    await slackTurn(other.sessionId, "words of the install that stays");
    await remove(removed);

    await purge();
    expect(await message(removed.sessionId)).toBe("");
    expect(await message(other.sessionId)).toBe(
      "words of the install that stays",
    );
  });

  test("a session another install started, that this install's thread joined", async () => {
    const removed = await thread("web");
    const started = await thread("slack");
    // Its own install's link is closed; the removed install's thread came later.
    await db.execute(sql`
      UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
      WHERE session_id = ${started.sessionId}::uuid`);
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, role, muted, created_by)
      SELECT ${randomUUID()}::uuid, l.workspace_id, l.owner_id, l.session_id,
        ${removed.installationId}::uuid, l.surface_binding_id,
        'slack:T1:C1:200.2', 'C1', '200.2', '200.2', l.agent_id, l.release_id,
        'primary', false, l.created_by
      FROM session_links l WHERE l.session_id = ${started.sessionId}::uuid`);
    await remove(removed);
    await purge();
    expect(await state(started.sessionId)).toEqual(ACTIVE);
  });

  test("a session already handed over, which a later pass does not claim again", async () => {
    const t = await thread("slack");
    await remove(t);
    expect(await purge()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    // The purge job took it, so its claim is a real time now.
    await db.execute(sql`
      UPDATE session_cleanups SET purge_claimed_at = '2030-01-01T00:00:00Z'
      WHERE session_id = ${t.sessionId}::uuid`);
    await db.execute(sql`
      UPDATE slack_uninstall_purges SET finished_at = NULL`);
    await purge();
    const [cleanup] = rowsOf<{ claimed: string }>(
      await db.execute(sql`
        SELECT purge_claimed_at::text AS claimed FROM session_cleanups
        WHERE session_id = ${t.sessionId}::uuid`),
    );
    expect(cleanup?.claimed).toStartWith("2030-01-01");
    const [booking] = await db.select().from(schema.slackUninstallPurges);
    expect(booking?.sessionIds).toEqual([t.sessionId]);
  });

  test("a booking that was cancelled", async () => {
    const t = await thread("slack");
    await remove(t);
    await db.execute(
      sql`UPDATE slack_uninstall_purges SET cancelled_at = now()`,
    );
    expect(await purge()).toEqual({ finished: 0, waiting: 0, failed: 0 });
    expect(await state(t.sessionId)).toEqual(ACTIVE);
  });
});

describe("a session that is not yet free to hand over", () => {
  test.each([
    [
      "its workspace is retained",
      "workspace_retained_until = now() + interval '1 day'",
    ],
    [
      "its workspace is being reclaimed",
      `workspace_reclaim_id = '${randomUUID()}'`,
    ],
  ])("waits while %s", async (_name, set) => {
    const t = await thread("slack");
    await remove(t);
    await db.execute(
      sql`UPDATE sessions SET ${sql.raw(set)} WHERE id = ${t.sessionId}::uuid`,
    );
    expect(await purge()).toEqual({ finished: 0, waiting: 1, failed: 0 });
    expect(await state(t.sessionId)).toEqual({
      admission: "closed",
      cleanup: null,
    });

    await db.execute(sql`
      UPDATE sessions SET workspace_retained_until = NULL,
        workspace_reclaim_id = NULL WHERE id = ${t.sessionId}::uuid`);
    expect(await purge()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    expect(await state(t.sessionId)).toEqual({
      admission: "closed",
      cleanup: "purging",
    });
  });
});
