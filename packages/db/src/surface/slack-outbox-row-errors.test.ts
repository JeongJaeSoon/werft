import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  SURFACE_ROW_ERROR_CODE,
  type SurfaceOutboxEntry,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { readSlackOutboxState } from "./slack-outbox-due.ts";

// A row to be tried again after working on it threw keeps its place in its
// thread, and what the metrics read of the outbox.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const APP = crypto.randomUUID();
const THREAD = "1700000000.000100";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0INSTALL')",
    [INSTALL, WORKSPACE],
  );
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'payments', 'Payments Agent', $3)",
    ),
    [AGENT, WORKSPACE, crypto.randomUUID()],
  );
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  await client.exec("DELETE FROM slack_outbox");
});

const outbox = () => createPostgresSlackOutboxStore(db);

async function enqueue(name: string, more: Partial<SurfaceOutboxEntry> = {}) {
  expect(
    await outbox().enqueue({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      appId: APP,
      installationId: INSTALL,
      kind: "reply",
      channelId: "C0ROOM",
      threadTs: THREAD,
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: { text: name },
      dedupeKey: name,
      ...more,
    }),
  ).toBe("enqueued");
}

const claim = () => outbox().claim({ limit: 10, leaseMs: 30_000 });
const names = (rows: { dedupeKey: string }[]) =>
  rows.map(({ dedupeKey }) => dedupeKey);

/** Claims the one row there and settles it as a throw does; claims lapse. */
async function threw(name: string) {
  const [row] = await claim();
  if (row?.dedupeKey !== name) throw new Error(`${name} not claimed`);
  await outbox().settle(row, {
    status: "pending",
    errorCode: SURFACE_ROW_ERROR_CODE,
    retryInMs: 30_000,
  });
}

const due = (name: string) =>
  client.query(
    "UPDATE slack_outbox SET next_attempt_at = now() WHERE dedupe_key = $1",
    [name],
  );

describe("a row that threw", () => {
  test("holds the later rows of its thread, and no others, until it ends", async () => {
    await enqueue("first");
    await threw("first");
    await enqueue("second");
    await enqueue("reaction", { kind: "reaction" });
    await enqueue("other thread", { threadTs: "1700000000.000900" });
    await enqueue("other channel", { channelId: "C0ELSE" });
    expect(names(await claim())).toEqual([
      "reaction",
      "other thread",
      "other channel",
    ]);

    await due("first");
    const again = await claim();
    expect(names(again)).toEqual(["first"]);
    expect(again[0]?.attempts).toBe(2);
    if (again[0] === undefined) throw new Error("not claimed");
    // On its way to Slack it still holds its place.
    expect(await outbox().beginSend(again[0])).toBeTruthy();
    expect(names(await claim())).toEqual([]);
    await outbox().settle(again[0], {
      status: "sent",
      slackTs: "1700000000.000200",
    });
    expect(names(await claim())).toEqual(["second"]);
  });

  test("given up, holds nothing back", async () => {
    await enqueue("first");
    await threw("first");
    await enqueue("second");
    await due("first");
    const [row] = await claim();
    if (row === undefined) throw new Error("not claimed");
    await outbox().settle(row, {
      status: "failed",
      errorCode: SURFACE_ROW_ERROR_CODE,
    });
    expect(names(await claim())).toEqual(["second"]);
  });

  test("a post at the channel's top holds no other there", async () => {
    await enqueue("first", { threadTs: "" });
    await threw("first");
    await enqueue("second", { threadTs: "" });
    expect(names(await claim())).toEqual(["second"]);
  });
});

describe("what the metrics read of the outbox", () => {
  const state = () => readSlackOutboxState(db);
  const age = (name: string, minutes: number) =>
    client.query(
      "UPDATE slack_outbox SET created_at = now() - make_interval(mins => $2) WHERE dedupe_key = $1",
      [name, minutes],
    );

  test("is nothing when none waits and none failed", async () => {
    expect(await state()).toEqual({ rowErrors: 0, oldestWaitSeconds: 0 });
  });

  test("counts the rows that ended on their own error, and the oldest that waits", async () => {
    for (const name of ["threw", "refused", "waits", "newer"]) {
      await enqueue(name, { threadTs: `1700000000.${name}` });
    }
    const rows = await claim();
    for (const [index, errorCode] of [
      [0, SURFACE_ROW_ERROR_CODE],
      [1, "channel_not_found"],
    ] as const) {
      const row = rows[index];
      if (row === undefined) throw new Error("not claimed");
      await outbox().settle(row, { status: "failed", errorCode });
    }
    await age("threw", 90);
    await age("waits", 10);
    const read = await state();
    expect(read.rowErrors).toBe(1);
    expect(read.oldestWaitSeconds).toBeGreaterThanOrEqual(600);
    expect(read.oldestWaitSeconds).toBeLessThan(660);
  });

  test("does not count a row that cannot go yet as waiting", async () => {
    await enqueue("held");
    await client.query(
      "UPDATE slack_outbox SET held_for_input_id = gen_random_uuid()",
    );
    await enqueue("unheard", { kind: "channel_notice", threadTs: "" });
    await enqueue("unapproved", { channelId: "C0WAITS" });
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, status,
         membership, external_shared, external_shared_at, mode,
         ceiling_actions, ceiling_disclosure)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'C0WAITS',
         'private_channel', 'pending_approval', 'joined', false, now(), 'on',
         '{}', 'full')`,
      [WORKSPACE, AGENT, INSTALL],
    );
    expect(await state()).toEqual({ rowErrors: 0, oldestWaitSeconds: 0 });
  });
});
