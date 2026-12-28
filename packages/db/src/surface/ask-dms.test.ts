import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { surfaceDmRow } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { closeAskDm } from "./ask-dms.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { readSlackOutboxState } from "./slack-outbox-due.ts";

const KEY = "question-1";
const DM_TS = "1700000000.000200";
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();

let client: PGlite;
let db: Database;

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
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'notes', 'Notes', $3)",
    ),
    [AGENT, WORKSPACE, crypto.randomUUID()],
  );
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec("DELETE FROM slack_outbox");
});

const outbox = () => createPostgresSlackOutboxStore(db);
const claim = () => outbox().claim({ limit: 10, leaseMs: 30_000 });

const ask = (shown: boolean) =>
  outbox().enqueue(
    surfaceDmRow(
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        appId: crypto.randomUUID(),
        installationId: INSTALL,
        kind: "notice",
        channelId: "C0ROOM",
        threadTs: "1700000000.000100",
        surfaceUserId: "U0PERSON",
        sessionId: null,
        sessionLinkId: null,
        body: { tells: "emoji.pick", text: "Which one?" },
        dedupeKey: KEY,
      },
      shown,
    ),
  );

const dueNow = () =>
  client.exec("UPDATE slack_outbox SET next_attempt_at = now()");

test("a question that was shown goes by direct message only once its time came", async () => {
  await ask(true);
  const [row] = (
    await client.query<{ wait: number }>(
      "SELECT extract(epoch FROM next_attempt_at - now())::float8 AS wait FROM slack_outbox",
    )
  ).rows;
  expect(row?.wait).toBeGreaterThan(290);
  expect(row?.wait).toBeLessThanOrEqual(300);
  expect(await claim()).toEqual([]);
  // Not late, so it is no send that waits.
  await client.exec(
    "UPDATE slack_outbox SET created_at = now() - interval '4 minutes'",
  );
  expect((await readSlackOutboxState(db)).oldestWaitSeconds ?? 0).toBe(0);
  await dueNow();
  expect(await claim()).toHaveLength(1);
});

test("one that could not be shown goes at once", async () => {
  await ask(false);
  expect(await claim()).toHaveLength(1);
});

test("answered before then, it does not go", async () => {
  await ask(true);
  expect(await closeAskDm(db, KEY)).toBeNull();
  await dueNow();
  expect(await claim()).toEqual([]);
});

test("answered after it went, the message to take down is named", async () => {
  await ask(false);
  const [row] = await claim();
  if (row === undefined) throw new Error("not claimed");
  await outbox().beginSend(row);
  await outbox().settle(row, { status: "sent", slackTs: DM_TS });
  expect(await closeAskDm(db, KEY)).toBe(DM_TS);
  expect(await closeAskDm(db, "another question")).toBeNull();
});
