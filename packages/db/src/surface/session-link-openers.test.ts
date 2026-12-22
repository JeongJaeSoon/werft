import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";

const WORKSPACE = "00000000-0000-4000-8000-0000000007a1";
const INSTALLATION = "00000000-0000-4000-8000-0000000007a2";
const AGENT = "00000000-0000-4000-8000-0000000007a3";
const CHANNEL = "C07A";
const TS = "1700000000.000100";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows read here; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresSessionLinkStore(db);

const reserve = async () =>
  (
    await store().reserve({
      workspaceId: WORKSPACE,
      installationId: INSTALLATION,
      surfaceBindingId: randomUUID(),
      surfaceRef: `${CHANNEL}:${TS}`,
      channelId: CHANNEL,
      threadId: TS,
      openedByTs: TS,
      agentId: AGENT,
      releaseId: "rel-openers",
      createdBy: null,
    })
  ).link;

describe("who holds a reserved link whose session is not made", () => {
  test("none: the next message may take the opening", async () => {
    expect(await store().openingHold(await reserve())).toBe("free");
  });

  test("a routine's run holds it while the run is open", async () => {
    const link = await reserve();
    const routine = randomUUID();
    await client.query(
      `INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
         schedule, time_zone, installation_id, channel_id, state)
       VALUES ($1, $2, $3, 'r', 'i', '{"kind":"daily","time":"09:00"}',
         'Asia/Seoul', $4, $5, 'active')`,
      [routine, WORKSPACE, AGENT, INSTALLATION, CHANNEL],
    );
    await client.query(
      `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, notice_ts)
       VALUES ($1, $2, now(), 'open', $3)`,
      [randomUUID(), routine, TS],
    );
    expect(await store().openingHold(link)).toBe("held");
    await client.query(
      "UPDATE routine_runs SET state = 'completed', ended_at = now()",
    );
    expect(await store().openingHold(link)).toBe("free");
  });

  test("a proposal just started holds it; one that gave out is open again, its link gone", async () => {
    const link = await reserve();
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
         topic_id, turn_id, source_ts, draft, state, expires_at,
         started_by_user_id, started_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '{}', 'started',
         now() + interval '1 day', $8, now())`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        TS,
        randomUUID(),
      ],
    );
    expect(await store().openingHold(link)).toBe("held");
    await client.query(
      "UPDATE task_proposals SET started_at = now() - interval '3 minutes'",
    );
    expect(await store().openingHold(link)).toBe("released");
    expect(await store().find(INSTALLATION, link.surfaceRef)).toBeNull();
    const { rows } = await client.query(
      "SELECT state, started_by_user_id, started_at FROM task_proposals",
    );
    expect(rows).toEqual([
      { state: "open", started_by_user_id: null, started_at: null },
    ]);
  });
});
