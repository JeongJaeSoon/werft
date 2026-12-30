import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, turns } from "../schema.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { lastUsedAt } from "../testing/last-used.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { closeWithoutSurface } from "./close-participation.ts";

const DAY = 86_400_000;

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

/** A session whose one turn ended 40 days ago, and nothing since. */
async function oldSession(): Promise<{ sessionId: string; usedAt: Date }> {
  const { sessionId } = await newPartitionedSession(
    db,
    `clock-${randomUUID()}`,
  );
  const usedAt = new Date(Date.now() - 40 * DAY);
  await db
    .update(sessions)
    .set({ createdAt: new Date(usedAt.getTime() - DAY), lastTurnAt: usedAt })
    .where(eq(sessions.id, sessionId));
  await db
    .update(turns)
    .set({ createdAt: usedAt, startedAt: usedAt, endedAt: usedAt })
    .where(eq(turns.sessionId, sessionId));
  return { sessionId, usedAt };
}

/**
 * A post the inbox took in at `at`, a person's or a bot's, in a Slack thread
 * of the session whose link is open or closed.
 */
async function threadPost(
  sessionId: string,
  options: { closed: boolean; fromBot: boolean; at: Date },
) {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const appRow = randomUUID();
  const installationId = randomUUID();
  const appId = `A0${randomUUID().slice(0, 8)}`;
  const channelId = `C0${randomUUID().slice(0, 8)}`;
  // Only the rows the clock reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(sql`
      INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
        client_id, redirect_url)
      VALUES (${appRow}::uuid, ${workspaceId}::uuid, 'agent', ${agentId}::uuid,
        'created', ${appId}, ${`${appId}.clock`},
        'https://example.invalid/slack/callback')`);
    await db.execute(sql`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      VALUES (${installationId}::uuid, ${workspaceId}::uuid, ${appId},
        'T0CLOCK')`);
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_at, closed_at,
        closed_reason)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, ${workspaceId},
        ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
        ${`${channelId}:800.000001`}, ${channelId}, '800.000001', '800.000001',
        ${agentId}::uuid, 'rel-clock', now() - interval '45 days',
        ${options.closed ? sql`now() - interval '39 days', 'completed'` : sql`NULL, NULL`})`);
    await db.execute(sql`
      INSERT INTO slack_inbound_events (id, workspace_id, agent_id, team_id,
        slack_app_id, app_id, event_id, event_type, status, from_bot,
        conversation_key, received_at)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, ${agentId}::uuid,
        'T0CLOCK', ${appRow}::uuid, ${appId}, ${`Ev${randomUUID()}`},
        'message', 'processed', ${options.fromBot},
        ${`${appRow}:${channelId}:800.000001`}, ${options.at})`);
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
}

describe("the cleanup's clock", () => {
  const read = (sessionId: string, threads: "open" | "any") =>
    lastUsedAt(db, sessionId, slackSessionCloseParticipation, threads);

  test("a person's post in a closed session's thread counts for cleanup, not for the task's time rules", async () => {
    const { sessionId, usedAt } = await oldSession();
    const postedAt = new Date(Date.now() - 2 * DAY);
    await threadPost(sessionId, { closed: true, fromBot: false, at: postedAt });
    expect((await read(sessionId, "any"))?.toISOString()).toBe(
      postedAt.toISOString(),
    );
    expect((await read(sessionId, "open"))?.toISOString()).toBe(
      usedAt.toISOString(),
    );
  });

  test("a person's post in an open thread counts for both", async () => {
    const { sessionId } = await oldSession();
    const postedAt = new Date(Date.now() - 2 * DAY);
    await threadPost(sessionId, {
      closed: false,
      fromBot: false,
      at: postedAt,
    });
    for (const threads of ["open", "any"] as const) {
      expect((await read(sessionId, threads))?.toISOString()).toBe(
        postedAt.toISOString(),
      );
    }
  });

  test("a bot's post, its own notice among them, counts for neither", async () => {
    const { sessionId, usedAt } = await oldSession();
    for (const closed of [false, true]) {
      await threadPost(sessionId, {
        closed,
        fromBot: true,
        at: new Date(Date.now() - DAY),
      });
    }
    for (const threads of ["open", "any"] as const) {
      expect((await read(sessionId, threads))?.toISOString()).toBe(
        usedAt.toISOString(),
      );
    }
  });

  test("with no surface the clock is the session's own turns, and no session reads as none", async () => {
    const { sessionId, usedAt } = await oldSession();
    expect(
      (
        await lastUsedAt(db, sessionId, closeWithoutSurface, "any")
      )?.toISOString(),
    ).toBe(usedAt.toISOString());
    expect(
      await lastUsedAt(db, randomUUID(), slackSessionCloseParticipation, "any"),
    ).toBeNull();
  });
});
