// Posts waiting for a channel whose sharing with another organization no one
// has said yet, sent as the slack role is wired, to a stand-in Slack.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import {
  createPostgresSecretStore,
  createPostgresSlackOutboxStore,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { manyThreads } from "@werft-ai/db/testing/many-threads";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { slackOutboxSharing } from "./channel-reading.ts";
import {
  createRowDelivery,
  createSlackBotApi,
  drainSlackOutbox,
} from "./chat-slack.ts";

const WAITING = 5;

let client: PGlite;
let db: Database;
let secretKey: SecretKey;
/** Whether Slack says that no other organization shares the channel. */
let says: boolean;
let asked: number;
let posted: number;

const slackFetch = (async (input: string | URL) => {
  const method = new URL(input).pathname.split("/").at(-1);
  if (method === "conversations.info") {
    asked += 1;
    return says
      ? Response.json({
          ok: true,
          channel: {
            id: "C1",
            is_private: false,
            is_ext_shared: false,
            is_pending_ext_shared: false,
          },
        })
      : new Response(null, { status: 503 });
  }
  if (method === "chat.postMessage") {
    posted += 1;
    return Response.json({ ok: true, ts: `950.${100_000 + posted}` });
  }
  return Response.json({ ok: true });
}) as typeof fetch;

async function pass() {
  const api = createSlackBotApi({
    apiUrl: "http://slack.invalid/api/",
    fetch: slackFetch,
  });
  const botToken = async () => randomUUID();
  await drainSlackOutbox({
    outbox: createPostgresSlackOutboxStore(db),
    slack: api,
    botToken,
    delivery: createRowDelivery({ slack: api, botToken, consoleOrigin: null }),
    sharingOf: slackOutboxSharing({ db, secretKey, slack: api }),
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 20_000,
  });
}

const rows = async () =>
  (
    await client.query<{ status: string; code: string | null; n: number }>(
      `SELECT status, error_code AS code, count(*)::int AS n FROM slack_outbox
       WHERE dedupe_key LIKE 'many:%' AND dedupe_key <> 'many:1'
       GROUP BY status, error_code`,
    )
  ).rows;

const waitOver = () =>
  client.exec(
    "UPDATE slack_outbox SET next_attempt_at = NULL WHERE status = 'pending'",
  );

const callsOff = () =>
  client.exec(
    `UPDATE workspaces SET settings = settings || '{"shared_channel_calls": false}'`,
  );

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  secretKey = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
  says = false;
  asked = 0;
  posted = 0;
  const { workspaceId } = await manyThreads(db, {
    copies: WAITING,
    sent: 1,
    waiting: WAITING,
  });
  const { rows: apps } = await client.query<{ id: string }>(
    "SELECT id FROM slack_apps",
  );
  await createPostgresSecretStore(db, secretKey).put(
    {
      workspaceId,
      owner: { kind: "slack_app", id: apps[0]?.id ?? "" },
      purpose: "slack_bot_token",
    },
    randomUUID(),
  );
}, 60_000);

afterEach(() => client.close());

const SENT = [{ status: "sent", code: null, n: WAITING }];

describe("posts to a channel no one has said the sharing of", () => {
  test("go while calls are on in shared channels, though Slack does not say", async () => {
    await pass();
    expect(asked).toBeGreaterThan(0);
    expect(await rows()).toEqual(SENT);
  });

  test("go with calls turned off once Slack says no one shares it, asked once for all of them", async () => {
    await callsOff();
    says = true;
    await pass();
    expect(await rows()).toEqual(SENT);
    expect(asked).toBe(1);
  });

  test("wait with calls turned off while Slack does not say, and go as soon as it does", async () => {
    await callsOff();
    await pass();
    expect(posted).toBe(0);
    expect(await rows()).toEqual([
      { status: "pending", code: "sharing_unconfirmed", n: WAITING },
    ]);
    says = true;
    await waitOver();
    await pass();
    expect((await rows()).map(({ status, n }) => [status, n])).toEqual([
      ["sent", WAITING],
    ]);
  });

  test("end with calls turned off after as many tries as any post Slack does not take", async () => {
    await callsOff();
    // One pass, not five: PGlite takes long to plan the drain's statements.
    // One post has its fifth and last try left, the others their fourth.
    await client.exec(
      `UPDATE slack_outbox SET attempts = CASE dedupe_key WHEN 'many:2' THEN 4 ELSE 3 END
       WHERE status = 'pending'`,
    );
    await pass();
    expect(posted).toBe(0);
    const { rows: ended } = await client.query(
      `SELECT status, error_code AS code, attempts, count(*)::int AS n FROM slack_outbox
       WHERE dedupe_key LIKE 'many:%' AND dedupe_key <> 'many:1'
       GROUP BY status, error_code, attempts ORDER BY attempts DESC`,
    );
    const code = "sharing_unconfirmed";
    expect(ended).toEqual([
      { status: "failed", code, attempts: 5, n: 1 },
      { status: "pending", code, attempts: 4, n: WAITING - 1 },
    ]);
  });
});
