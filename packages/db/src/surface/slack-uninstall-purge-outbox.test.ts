import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresSlackUninstallPurge } from "./slack-uninstall-purge.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = randomUUID();
const REMOVED = { workspaceId: WORKSPACE, appId: "A0REMOVED", teamId: "T0ONE" };
const KEPT = { workspaceId: WORKSPACE, appId: "A0KEPT", teamId: "T0ONE" };

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows the outbox rows name are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  for (const key of [REMOVED, KEPT]) {
    await registerSlackInstallation(db, key);
    await verifySlackInstallation(db, { ...key, botUserId: "U0BOT" });
  }
  await client.exec(
    "UPDATE slack_installations SET verified_at = now() - interval '1 hour'",
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

const BODY = {
  text: "what was said",
  blocks: [{ type: "divider" }],
  files: [{ id: "F0", title: "a.csv" }],
  locale: "ko",
};
const EMPTIED = { text: "", locale: "ko" };

async function row(appId: string, kind: string, status: string, ts = "1.1") {
  const id = randomUUID();
  const proposal = kind === "task_proposal";
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, slack_ts, conversation_turn_id)
     SELECT $1, $2, $2, $2, i.id, $3, 'C0ONE', $7, $4, $5, $6, $10, $8
     FROM slack_installations i WHERE i.app_id = $9`,
    [
      id,
      WORKSPACE,
      kind,
      JSON.stringify(BODY),
      randomUUID(),
      status,
      proposal ? "1.0" : "",
      proposal ? randomUUID() : null,
      appId,
      ts,
    ],
  );
  return id;
}

/** A session begun on the web, in a thread of the install, with a file each way. */
async function filesOf(appId: string) {
  const [session, link] = [randomUUID(), randomUUID()];
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
       agent_release_id)
     VALUES ($1, $2::uuid, $2::uuid, 'none', 'rel-1')`,
    [session, WORKSPACE],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, report_mode)
     SELECT $1::uuid, $2::uuid, $2::uuid, $3, i.id, gen_random_uuid(),
       $1::uuid::text, 'C0ONE', $1::uuid::text, '1.1', $2::uuid, 'rel-1', 'per_step'
     FROM slack_installations i WHERE i.app_id = $4`,
    [link, WORKSPACE, session, appId],
  );
  await client.query(
    `INSERT INTO session_opened_files (session_id, file_id, turn_sequence,
       workspace_id, team_id, channel_id, ts, name)
     VALUES ($1, 'F1', 1, $2, 'T0ONE', 'C0ONE', '1.1', 'b.csv'),
       ($1, 'F2', 1, $2, 'T0OTHER', 'C0ONE', '1.1', 'c.csv')`,
    [session, WORKSPACE],
  );
  await client.query(
    `INSERT INTO session_sent_files (id, session_id, turn_sequence, attempt_id,
       link_id, position, path, state, kept)
     VALUES (gen_random_uuid(), $1, 1, 'att-1', $2, 0, 'out/c.csv', 'kept',
       'refused')`,
    [session, link],
  );
  return async () => ({
    opened: (
      await client.query(
        "SELECT file_id, name FROM session_opened_files WHERE session_id = $1 ORDER BY file_id",
        [session],
      )
    ).rows,
    sent: (
      await client.query(
        "SELECT path FROM session_sent_files WHERE session_id = $1",
        [session],
      )
    ).rows,
  });
}

const bodyOf = async (id: string) =>
  (
    await client.query<{ body: unknown }>(
      "SELECT body FROM slack_outbox WHERE id = $1",
      [id],
    )
  ).rows[0]?.body;

describe("the body of an outbox row", () => {
  test("stays once the message is sent, as before an install is removed", async () => {
    const id = await row(KEPT.appId, "reply", "pending");
    await client.query(
      "UPDATE slack_outbox SET status = 'sent' WHERE id = $1",
      [id],
    );
    expect(await bodyOf(id)).toEqual(BODY);
  });

  test("goes, whatever its state, with the removed install's, and no other's", async () => {
    const mine = [
      await row(REMOVED.appId, "reply", "sent"),
      await row(REMOVED.appId, "reply", "failed"),
      await row(REMOVED.appId, "input_notice", "sent", "2.2"),
    ];
    const others = [
      await row(KEPT.appId, "reply", "sent"),
      await row(KEPT.appId, "reply", "uncertain"),
      await row(KEPT.appId, "input_notice", "sent"),
    ];
    const [myFiles, otherFiles] = [
      await filesOf(REMOVED.appId),
      await filesOf(KEPT.appId),
    ];
    expect(
      await createPostgresSlackInstallStore(db).revokeInstallation(REMOVED),
    ).toBe("revoked");
    const run = await createPostgresSlackUninstallPurge(db, "disabled").run(
      new Date(Date.now() + 40 * 86_400_000),
      (error) => {
        throw error;
      },
    );
    expect(run).toEqual({ finished: 1, waiting: 0, failed: 0 });
    for (const id of mine) expect(await bodyOf(id)).toEqual(EMPTIED);
    for (const id of others) expect(await bodyOf(id)).toEqual(BODY);
    // Nor the names of files, which a session begun elsewhere keeps with those
    // of another Slack workspace.
    const elsewhere = { file_id: "F2", name: "c.csv" };
    expect(await myFiles()).toEqual({
      opened: [{ file_id: "F1", name: null }, elsewhere],
      sent: [],
    });
    expect(await otherFiles()).toEqual({
      opened: [{ file_id: "F1", name: "b.csv" }, elsewhere],
      sent: [{ path: "out/c.csv" }],
    });
  });

  test("of a removed install's card is not drawn again", async () => {
    const cards = createPostgresSlackOutboxStore(db).cards;
    if (cards === undefined) throw new Error("no card store");
    // The removed install's card is at 2.2, another install's at 1.1.
    expect(
      await cards.markDueAt({ channelId: "C0ONE", messageTs: "2.2" }),
    ).toBe(false);
    expect(
      await cards.markDueAt({ channelId: "C0ONE", messageTs: "1.1" }),
    ).toBe(true);
  });
});
