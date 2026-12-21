import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows the outbox rows name are not what is under test.
  await client.exec("SET session_replication_role = replica");
  // A replica session skips an ordinary trigger.
  await client.exec(
    "ALTER TABLE slack_outbox ENABLE ALWAYS TRIGGER slack_outbox_empty_sent_body",
  );
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const BODY = {
  text: "what was said",
  blocks: [{ type: "divider" }],
  locale: "ko",
};
const EMPTIED = { text: "", locale: "ko" };

async function row(kind: string, status: string) {
  const id = randomUUID();
  const proposal = kind === "task_proposal";
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, slack_ts, conversation_turn_id)
     VALUES ($1, $2, $2, $2, $2, $3, 'C0ONE', $7, $4, $5, $6, '1.1', $8)`,
    [
      id,
      randomUUID(),
      kind,
      JSON.stringify(BODY),
      randomUUID(),
      status,
      proposal ? "1.0" : "",
      proposal ? randomUUID() : null,
    ],
  );
  return id;
}

const read = async (id: string) =>
  (
    await client.query<{ body: unknown; channel_id: string; slack_ts: string }>(
      "SELECT body, channel_id, slack_ts FROM slack_outbox WHERE id = $1",
      [id],
    )
  ).rows[0];

const set = (id: string, assignment: string) =>
  client.query(`UPDATE slack_outbox SET ${assignment} WHERE id = $1`, [id]);

describe("the body of an outbox row", () => {
  test("goes once the message is sent, and its place stays", async () => {
    const id = await row("reply", "pending");
    expect((await read(id))?.body).toEqual(BODY);
    await set(id, "status = 'sent'");
    expect(await read(id)).toEqual({
      body: EMPTIED,
      channel_id: "C0ONE",
      slack_ts: "1.1",
    });
  });

  test.each(["uncertain", "failed"])("stays while the row is %s", async (s) => {
    const id = await row("reply", s);
    expect((await read(id))?.body).toEqual(BODY);
  });

  test("stays on a posted card until its redraws are over", async () => {
    const id = await row("input_notice", "sent");
    expect((await read(id))?.body).toEqual(BODY);
    await set(
      id,
      "settle_state = 'settled', settle_uncertain_latest_at = now()",
    );
    expect((await read(id))?.body).toEqual(BODY);
    await set(id, "settle_uncertain_latest_at = NULL");
    expect((await read(id))?.body).toEqual(EMPTIED);
  });

  test("goes from a card given up, and no redraw takes it again", async () => {
    const given = await row("task_proposal", "sent");
    await set(given, "settle_state = 'abandoned'");
    expect((await read(given))?.body).toEqual(EMPTIED);

    const done = await row("input_notice", "sent");
    await set(done, "settle_state = 'settled'");
    const cards = createPostgresSlackOutboxStore(db).cards;
    if (cards === undefined) throw new Error("no card store");
    expect(
      await cards.markDueAt({ channelId: "C0ONE", messageTs: "1.1" }),
    ).toBe(false);
    expect(
      (
        await client.query(
          "SELECT 1 FROM slack_outbox WHERE id = $1 AND settle_state = 'due'",
          [done],
        )
      ).rows,
    ).toEqual([]);
  });
});
