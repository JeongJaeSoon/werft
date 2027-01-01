// The post a look-around proposal's task works under goes by the outbox: a
// press waits for it, and however the wait ends, no start has two.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { createPostgresLookAroundStartPosts } from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  lookAroundCardStage,
  proposalPressStage,
} from "../testing/proposal-press.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

type Row = { id: string; status: string; error_code: string | null };

async function started() {
  const stage = await lookAroundCardStage(
    db,
    await proposalPressStage(db),
    "listed",
  );
  const { userId } = await stage.member();
  const start = () =>
    db.execute(sql`
      UPDATE task_proposals SET state = 'started', started_at = clock_timestamp(),
        started_by_user_id = ${userId}::uuid
      WHERE id = ${stage.proposalId}::uuid`);
  await start();
  const rows = async () =>
    (
      (await db.execute(sql`
        SELECT id, status, error_code FROM slack_outbox
        WHERE dedupe_key LIKE ${`look_around_start:${stage.proposalId}:%`}
        ORDER BY created_at`)) as unknown as { rows: Row[] }
    ).rows;
  return {
    start,
    rows,
    put: (waitMs: number) =>
      createPostgresLookAroundStartPosts(db, { waitMs })({
        proposalId: stage.proposalId,
        workspaceId: stage.workspaceId,
        agentId: stage.agentId,
        appId: stage.slackAppId,
        installationId: stage.installationId,
        channelId: "C0PRESS",
        locale: "en",
      }),
    async sent(ts: string) {
      for (;;) {
        const row = (await rows()).at(-1);
        if (row !== undefined) {
          await db.execute(sql`
            UPDATE slack_outbox SET status = 'sent', slack_ts = ${ts},
              claim_token = NULL, lease_expires_at = NULL
            WHERE id = ${row.id}::uuid`);
          return;
        }
        await Bun.sleep(5);
      }
    },
  };
}

describe("a look-around start's post", () => {
  test("is answered once Slack has it, and asked for again is the same one", async () => {
    const stage = await started();
    const [ts] = await Promise.all([
      stage.put(10_000),
      stage.sent("1793000000.000100"),
    ]);
    expect(ts).toBe("1793000000.000100");
    // The press stopped before it kept the post: the next one finds it.
    expect(await stage.put(0)).toBe("1793000000.000100");
    expect(await stage.rows()).toHaveLength(1);
  });

  test("not sent in time, it never goes, and the next press puts up another", async () => {
    const stage = await started();
    expect(await stage.put(0)).toBeNull();
    expect(await stage.rows()).toMatchObject([
      { status: "failed", error_code: "start_post_late" },
    ]);
    const [ts] = await Promise.all([
      stage.put(10_000),
      (async () => {
        while ((await stage.rows()).length < 2) await Bun.sleep(5);
        await stage.sent("1793000000.000200");
      })(),
    ]);
    expect(ts).toBe("1793000000.000200");
    expect((await stage.rows()).map(({ status }) => status)).toEqual([
      "failed",
      "sent",
    ]);
  });

  test("on its way as the wait ends, it is left to go, and the next press takes it", async () => {
    for (const going of [
      sql`status = 'sending', claim_token = gen_random_uuid(),
        lease_expires_at = now() + interval '1 minute'`,
      sql`claim_token = gen_random_uuid(),
        lease_expires_at = now() + interval '1 minute'`,
    ]) {
      const stage = await started();
      const waiting = stage.put(300);
      while ((await stage.rows()).length === 0) await Bun.sleep(5);
      const [row] = await stage.rows();
      await db.execute(
        sql`UPDATE slack_outbox SET ${going} WHERE id = ${row?.id}::uuid`,
      );
      expect(await waiting).toBeNull();
      await stage.sent("1793000000.000300");
      expect(await stage.put(0)).toBe("1793000000.000300");
      expect(await stage.rows()).toHaveLength(1);
    }
  });

  test("started over, it has a post of its own", async () => {
    const stage = await started();
    await Promise.all([stage.put(10_000), stage.sent("1793000000.000400")]);
    await stage.start();
    expect(await stage.put(0)).toBeNull();
    expect(await stage.rows()).toHaveLength(2);
  });
});
