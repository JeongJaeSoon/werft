import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionPurge } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { countedBytes } from "../testing/storage-counter.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import { createPostgresSlackUninstallPurge } from "./slack-uninstall-purge.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

/** A session with a Slack thread, started from `channel`, its app removed. */
async function removedThread(channel: "slack" | "web") {
  const { sessionId } = await newPartitionedSession(db, "uninstall");
  const { workspaceId } = await fixtureSessionThread(db, sessionId);
  await db.execute(sql`
    UPDATE sessions SET channel = ${channel}, workspace_id = ${workspaceId}::uuid
    WHERE id = ${sessionId}::uuid`);
  const [install] = rowsOf<{ appId: string; teamId: string }>(
    await db.execute(sql`
      SELECT i.app_id AS "appId", i.team_id AS "teamId"
      FROM session_links l JOIN slack_installations i ON i.id = l.installation_id
      WHERE l.session_id = ${sessionId}::uuid`),
  );
  if (!install) throw new Error("no install");
  await createPostgresSlackInstallStore(db).revokeInstallation(install);
  return sessionId;
}

// Past every booking's day.
const DUE = new Date(Date.now() + 40 * 86_400_000);
const purge = () =>
  createPostgresSlackUninstallPurge(db, "disabled").run(DUE, (error) => {
    throw error;
  });

const session = async (id: string) =>
  rowsOf<{ admission: string; cleanup: string | null }>(
    await db.execute(sql`
      SELECT s.admission_state AS admission, c.state AS cleanup
      FROM sessions s LEFT JOIN session_cleanups c ON c.session_id = s.id
      WHERE s.id = ${id}::uuid`),
  )[0];

describe("deleting the sessions a removed install started", () => {
  test("closes one and leaves it to the session purge job, which takes it at once", async () => {
    const id = await removedThread("slack");
    expect(await purge()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    expect(await session(id)).toEqual({
      admission: "closed",
      cleanup: "purging",
    });
    const [booking] = await db.select().from(schema.slackUninstallPurges);
    expect(booking?.sessionIds).toEqual([id]);

    const job = createPostgresSessionPurge(db, "disabled");
    const { claimed } = await job.claim();
    expect(claimed).toEqual([{ sessionId: id, takenOver: true }]);
    const [claim] = claimed;
    if (!claim) throw new Error("not claimed");
    const rows = await job.rows(id);
    await job.finish(claim, {
      rows,
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
    const [told] = rowsOf<{ result: Record<string, unknown> }>(
      await db.execute(sql`
        SELECT result FROM receipts WHERE operation = 'purge_inactive_session'
          AND target_ref ->> 'session_id' = ${id}`),
    );
    expect(told?.result.cause).toBe("slack_removed");
    expect(told?.result).not.toHaveProperty("by");
    // The session stays, without what was said in it.
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT s.title, t.message FROM sessions s
          JOIN turns t ON t.session_id = s.id WHERE s.id = ${id}::uuid`),
      ),
    ).toEqual([{ title: null, message: "" }]);
  });

  test("keeps a web session a Slack thread joined, without that team's messages", async () => {
    const id = await removedThread("web");
    const [web] = rowsOf<{ message: string }>(
      await db.execute(
        sql`SELECT message FROM turns WHERE session_id = ${id}::uuid`,
      ),
    );
    // The web's own turn, then one from each team, all run but the last.
    for (const [sequence, team, status] of [
      [2, "T1", "completed"],
      [3, "T2", "completed"],
      [4, "T1", "queued"],
    ] as const) {
      await db.execute(sql`
        INSERT INTO turns (session_id, sequence, message, status, channel,
          slack_message)
        VALUES (${id}::uuid, ${sequence}, ${`from ${team} ${status}`},
          ${status}, 'slack',
          ${JSON.stringify({ team_id: team, channel_id: "C1", ts: `${sequence}.1` })}::jsonb)`);
    }
    const messages = async () =>
      rowsOf<{ message: string }>(
        await db.execute(sql`
          SELECT message FROM turns WHERE session_id = ${id}::uuid
          ORDER BY sequence`),
      ).map((turn) => turn.message);
    const storedBytes = async () => {
      const [usage] = await db.select().from(schema.storageUsage);
      if (!usage) throw new Error("missing storage counter");
      return usage.bytes;
    };
    const before = await countedBytes(db);

    expect(await purge()).toEqual({ finished: 0, waiting: 1, failed: 0 });
    const remaining = before - Buffer.byteLength("from T1 completed");
    expect(await storedBytes()).toBe(remaining);
    expect(await session(id)).toEqual({ admission: "active", cleanup: null });
    expect(await messages()).toEqual([
      web?.message ?? "",
      "",
      "from T2 completed",
      "from T1 queued",
    ]);

    await db.execute(sql`
      UPDATE turns SET status = 'completed'
      WHERE session_id = ${id}::uuid AND sequence = 4`);
    expect(await purge()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    expect((await messages())[3]).toBe("");
    expect(await storedBytes()).toBe(
      remaining - Buffer.byteLength("from T1 queued"),
    );
    expect(await countedBytes(db)).toBe(await storedBytes());
    const [booking] = await db.select().from(schema.slackUninstallPurges);
    expect(booking?.counts.joined_turns).toBe(2);
  });

  test.each([
    ["web", "completed"],
    ["web", "queued"],
    ["slack", "completed"],
  ])(
    "takes the talk that a turn of a session kept was told: from %s, %s",
    async (channel, status) => {
      const id = await removedThread("web");
      const talk = (team: string) =>
        JSON.stringify({
          text: `said in ${team}`,
          direct: [{ team_id: team, channel_id: "D1", ts: "1.1" }],
        });
      for (const [sequence, team] of [
        [2, "T1"],
        [3, "T2"],
      ] as const) {
        const post = { team_id: team, channel_id: "D1", ts: `${sequence}.1` };
        await db.execute(sql`
          INSERT INTO turns (session_id, sequence, message, status, channel,
            talk_before, edited_message, slack_message)
          VALUES (${id}::uuid, ${sequence}, 'look into it', ${status},
            ${channel}, ${talk(team)}::jsonb,
            ${channel === "slack" ? "look into it now" : null},
            ${channel === "slack" ? JSON.stringify(post) : null}::jsonb)`);
      }
      await purge();
      expect(
        rowsOf(
          await db.execute(sql`
            SELECT talk_before ->> 'text' AS told, edited_message AS edited
            FROM turns WHERE session_id = ${id}::uuid ORDER BY sequence`),
        ),
      ).toEqual([
        { told: null, edited: null },
        { told: null, edited: null },
        {
          told: "said in T2",
          edited: channel === "slack" ? "look into it now" : null,
        },
      ]);
    },
  );

  test("[보안] keeps of a talk it takes only that one not known had called for work told in it", async () => {
    const id = await removedThread("web");
    const earlier = await newPartitionedSession(db, "earlier");
    await db.execute(sql`
      UPDATE turns SET caller_unknown = true,
        started_at = now() - interval '1 hour'
      WHERE session_id = ${earlier.sessionId}::uuid`);
    const talk = {
      text: "said in T1",
      direct: [{ team_id: "T1", channel_id: "D1", ts: "1.1" }],
      earlier: [{ session_id: earlier.sessionId }],
    };
    await db.execute(sql`
      UPDATE turns SET talk_before = ${JSON.stringify(talk)}::jsonb
      WHERE session_id = ${id}::uuid AND sequence = 1`);
    await purge();
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT talk_before AS talk, caller_unknown AS unknown FROM turns
          WHERE session_id = ${id}::uuid AND sequence = 1`),
      ),
    ).toEqual([{ talk: null, unknown: true }]);
  });

  test("keeps the sessions of an install that was not removed", async () => {
    const id = await removedThread("slack");
    const kept = await newPartitionedSession(db, "kept");
    await db.execute(sql`
      UPDATE sessions SET channel = 'slack',
        workspace_id = (SELECT workspace_id FROM sessions WHERE id = ${id}::uuid)
      WHERE id = ${kept.sessionId}::uuid`);
    await purge();
    expect(await session(kept.sessionId)).toEqual({
      admission: "active",
      cleanup: null,
    });
  });

  test("closes a session a worker still holds, and hands it over once it is gone", async () => {
    const id = await removedThread("slack");
    const executionId = `exec-${randomUUID()}`;
    await db.execute(sql`
      INSERT INTO worker_launches (execution_id, generation, session_id, backend)
      VALUES (${executionId}, 1, ${id}::uuid, 'local-docker')`);
    expect(await purge()).toEqual({ finished: 0, waiting: 1, failed: 0 });
    expect(await session(id)).toEqual({ admission: "closed", cleanup: null });

    await db.execute(sql`
      UPDATE worker_launches SET slot_released_at = now()
      WHERE execution_id = ${executionId}`);
    expect(await purge()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    expect(await session(id)).toEqual({
      admission: "closed",
      cleanup: "purging",
    });
  });
});
