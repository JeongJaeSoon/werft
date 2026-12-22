import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  SecretKey,
  type SessionLinkRecord,
  type SessionLinkReservation,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";

// The rows a Slack thread's link store writes and reads, against what the
// build before it wrote and read with the same rows: during a rolling deploy
// both builds work one table. The "old" queries below are that build's SQL,
// written out.

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the link store reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const WORKSPACE = "00000000-0000-4000-8000-0000000005a1";
const INSTALLATION = "00000000-0000-4000-8000-0000000005a2";
const AGENT = "00000000-0000-4000-8000-0000000005a3";
const store = () => createPostgresSessionLinkStore(db);

async function installation() {
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0ROWS', 'T1')",
    [INSTALLATION, WORKSPACE],
  );
}

async function binding(
  kind: "public_channel" | "private_channel",
  channel: string,
) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
       external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', '{}', 'full', 'ready')`,
    [id, WORKSPACE, AGENT, INSTALLATION, channel, kind],
  );
  return id;
}

async function session() {
  const id = randomUUID();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, workspace_id)
     VALUES ($1, $2::text, 'https://example.invalid/repo.git', $3, $2::uuid)`,
    [id, WORKSPACE, `session/${id}`],
  );
  return id;
}

const thread = (
  surfaceBindingId: string,
  channelId: string,
  threadId: string,
): SessionLinkReservation => ({
  workspaceId: WORKSPACE,
  installationId: INSTALLATION,
  surfaceBindingId,
  surfaceRef: `${channelId}:${threadId}`,
  channelId,
  threadId,
  openedByTs: threadId,
  agentId: AGENT,
  releaseId: "rel-rows",
  createdBy: null,
});

// What the earlier build's reserve inserted, column for column.
async function oldReserve(input: SessionLinkReservation): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
       surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
       agent_id, release_id, created_by)
     VALUES ($1, $2::uuid, $2::text, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      input.workspaceId,
      input.installationId,
      input.surfaceBindingId,
      input.surfaceRef,
      input.channelId,
      input.threadId,
      input.openedByTs,
      input.agentId,
      input.releaseId,
      input.createdBy,
    ],
  );
  return id;
}

// Every column of a link but its id and times, as both builds keep them.
async function linkRow(id: string) {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT workspace_id, owner_id, installation_id, surface_binding_id,
       surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id,
       session_id, created_by, revoked_at, closed_at, closed_reason
     FROM session_links WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

async function shareRow(sessionId: string) {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT owner_id, workspace_id, scope, updated_by, revision
     FROM session_shares WHERE session_id = $1`,
    [sessionId],
  );
  return rows[0] ?? null;
}

// The earlier build's slackTurn and openedSession, as it ran them.
async function oldSlackTurn(
  sessionId: string,
  message: { teamId: string; channelId: string; ts: string },
) {
  const { rows } = await client.query<{
    sequence: number;
    requester_id: string | null;
  }>(
    `SELECT sequence, requester_id FROM turns
     WHERE session_id = $1
       AND slack_message->>'team_id' = $2
       AND slack_message->>'channel_id' = $3
       AND slack_message->>'ts' = $4
     LIMIT 1`,
    [sessionId, message.teamId, message.channelId, message.ts],
  );
  const [row] = rows;
  return row === undefined
    ? null
    : { sequence: row.sequence, requesterId: row.requester_id };
}

async function oldOpenedSession(link: { workspaceId: string; id: string }) {
  const { rows } = await client.query<{ result: unknown }>(
    `SELECT r.result FROM idempotency_keys k
     JOIN receipts r ON r.id = k.receipt_id
     WHERE k.principal = $1 AND k.operation = 'create_session'
       AND k.resource = 'sessions' AND k.key = $2
     LIMIT 1`,
    [link.workspaceId, link.id],
  );
  const made = (rows[0]?.result as { session_id?: unknown } | null | undefined)
    ?.session_id;
  return typeof made === "string" ? made : null;
}

async function turn(
  sessionId: string,
  sequence: number,
  slackMessage: unknown,
) {
  const requester = randomUUID();
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status, slack_message, requester_id)
     VALUES ($1, $2, 'hello', 'completed', $3::jsonb, $4)`,
    [sessionId, sequence, JSON.stringify(slackMessage), requester],
  );
  return requester;
}

async function createReceipt(principal: string, key: string, result: unknown) {
  const receipt = randomUUID();
  await client.query(
    `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result)
     VALUES ($1, $2, 'create_session', '{}'::jsonb, 'succeeded', $3::jsonb)`,
    [receipt, principal, JSON.stringify(result)],
  );
  await client.query(
    `INSERT INTO idempotency_keys (principal, operation, resource, key, payload_hash, receipt_id)
     VALUES ($1, 'create_session', 'sessions', $2, 'hash', $3)`,
    [principal, key, receipt],
  );
}

describe("the turn a Slack message became", () => {
  const message = { teamId: "T1", channelId: "C1", ts: "1700000000.000100" };
  const stored = {
    team_id: "T1",
    channel_id: "C1",
    ts: "1700000000.000100",
    thread_ts: null,
    permalink: null,
  };

  test.each([
    ["the message as a writer keeps it", stored, true],
    [
      "with more fields than the message's place",
      {
        ...stored,
        thread_ts: "1699999999.000100",
        permalink: "https://t1.slack.com/archives/C1/p1700000000000100",
        extra: "kept",
      },
      true,
    ],
    ["without a channel", { team_id: "T1", ts: "1700000000.000100" }, false],
    ["with a null channel", { ...stored, channel_id: null }, false],
    ["of another message", { ...stored, ts: "1700000000.000200" }, false],
    ["of another channel", { ...stored, channel_id: "C2" }, false],
    ["of another team", { ...stored, team_id: "T2" }, false],
  ])(
    "a turn %s is found as the earlier build found it",
    async (_, kept, found) => {
      const sessionId = await session();
      const requester = await turn(sessionId, 1, kept);
      const expected = found ? { sequence: 1, requesterId: requester } : null;
      expect(await oldSlackTurn(sessionId, message)).toEqual(expected);
      expect(await store().slackTurn(sessionId, message)).toEqual(expected);
    },
  );

  // The two reads agree on the rows writers keep: every turn's Slack message
  // is typed by slackMessageRefSchema, all text, since the column came to be.
  // They part on a value that is not text (a number here, or a boolean): the
  // earlier build compared its text, this one matches the value, so the turn
  // is not found and the message is taken as new. No writer keeps one.
  test("a turn whose kept ts is a number, the one row the reads part on, is found by the earlier build only", async () => {
    const sessionId = await session();
    const requester = await turn(sessionId, 1, { ...stored, ts: 1700000000.5 });
    const asNumber = { ...message, ts: "1700000000.5" };
    expect(await oldSlackTurn(sessionId, asNumber)).toEqual({
      sequence: 1,
      requesterId: requester,
    });
    expect(await store().slackTurn(sessionId, asNumber)).toBeNull();
  });

  test("another session's turn of the message is not this session's", async () => {
    const theirs = await session();
    await turn(theirs, 1, stored);
    const ours = await session();
    expect(await oldSlackTurn(ours, message)).toBeNull();
    expect(await store().slackTurn(ours, message)).toBeNull();
  });
});

describe("the session createSession made under a link's id", () => {
  const link = (id: string) => ({ workspaceId: WORKSPACE, id });

  test.each([
    ["named in its receipt", (s: string) => ({ session_id: s }), true],
    ["of a receipt naming no session", () => ({}), false],
    ["of a receipt naming one not as text", () => ({ session_id: 7 }), false],
  ])(
    "a session %s is read as the earlier build read it",
    async (_, result, found) => {
      const sessionId = randomUUID();
      const id = randomUUID();
      await createReceipt(WORKSPACE, id, result(sessionId));
      const expected = found ? sessionId : null;
      expect(await oldOpenedSession(link(id))).toBe(expected);
      expect(
        await store().openedSession(link(id) as unknown as SessionLinkRecord),
      ).toBe(expected);
    },
  );

  test("a key of another principal or none at all makes no session", async () => {
    const id = randomUUID();
    await createReceipt(randomUUID(), id, { session_id: randomUUID() });
    expect(await oldOpenedSession(link(id))).toBeNull();
    expect(
      await store().openedSession(link(id) as unknown as SessionLinkRecord),
    ).toBeNull();
    const none = randomUUID();
    expect(
      await store().openedSession(link(none) as unknown as SessionLinkRecord),
    ).toBeNull();
  });
});

describe("a link's row, written by either build", () => {
  test("a reservation writes the row the earlier build's reservation wrote", async () => {
    await installation();
    const bindingId = await binding("public_channel", "C1");
    const ours = thread(bindingId, "C1", "100.000100");
    const theirs = thread(bindingId, "C1", "200.000100");
    const { link, reserved } = await store().reserve(ours);
    expect(reserved).toBe(true);
    const old = await oldReserve(theirs);
    const expected = (threadId: string) => ({
      workspace_id: WORKSPACE,
      owner_id: WORKSPACE,
      installation_id: INSTALLATION,
      surface_binding_id: bindingId,
      surface_ref: `C1:${threadId}`,
      channel_id: "C1",
      thread_id: threadId,
      opened_by_ts: threadId,
      agent_id: AGENT,
      release_id: "rel-rows",
      session_id: null,
      created_by: null,
      revoked_at: null,
      closed_at: null,
      closed_reason: null,
    });
    expect(await linkRow(link.id)).toEqual(expected("100.000100"));
    expect(await linkRow(old)).toEqual(expected("200.000100"));
  });

  test("a link this build reserved and filled is read by the earlier build's find and history", async () => {
    await installation();
    const bindingId = await binding("public_channel", "C1");
    const input = thread(bindingId, "C1", "250.000100");
    const { link } = await store().reserve(input);
    const sessionId = await session();
    await store().attachSession(link.id, sessionId);
    const oldFind = async () =>
      (
        await client.query<{ id: string; session_id: string | null }>(
          `SELECT id, session_id FROM session_links
           WHERE installation_id = $1 AND surface_ref = $2 AND closed_at IS NULL
           LIMIT 1`,
          [INSTALLATION, input.surfaceRef],
        )
      ).rows;
    expect(await oldFind()).toEqual([{ id: link.id, session_id: sessionId }]);
    await client.query(
      `UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
       WHERE id = $1`,
      [link.id],
    );
    expect(await oldFind()).toEqual([]);
    const { rows: history } = await client.query<{ session_id: string }>(
      `SELECT session_id FROM session_links
       WHERE installation_id = $1 AND surface_ref = $2
         AND closed_at IS NOT NULL AND session_id IS NOT NULL`,
      [INSTALLATION, input.surfaceRef],
    );
    expect(history).toEqual([{ session_id: sessionId }]);
  });

  test("a link the earlier build reserved is found, taken and filled as one this build reserved", async () => {
    await installation();
    const bindingId = await binding("public_channel", "C1");
    const input = thread(bindingId, "C1", "300.000100");
    const old = await oldReserve(input);
    const found = await store().find(INSTALLATION, input.surfaceRef);
    expect(found?.id).toBe(old);
    expect(await store().reserve(input)).toMatchObject({
      reserved: false,
      link: { id: old },
    });
    const sessionId = await session();
    const attached = await store().attachSession(old, sessionId);
    expect(attached.sessionId).toBe(sessionId);
    expect(await linkRow(old)).toMatchObject({ session_id: sessionId });
    // A public channel's session keeps the scope it was made with.
    expect(await shareRow(sessionId)).toBeNull();
  });

  test("a closed link is the thread's history to both builds", async () => {
    await installation();
    const bindingId = await binding("public_channel", "C1");
    const input = thread(bindingId, "C1", "400.000100");
    const old = await oldReserve(input);
    const sessionId = await session();
    await client.query(
      `UPDATE session_links SET session_id = $2, closed_at = now(),
         closed_reason = 'completed' WHERE id = $1`,
      [old, sessionId],
    );
    expect(await store().find(INSTALLATION, input.surfaceRef)).toBeNull();
    expect(
      await store().closedSessions(INSTALLATION, input.surfaceRef),
    ).toEqual([sessionId]);
  });

  test("attaching narrows a private channel's session as the earlier build did, and only once", async () => {
    await installation();
    const privateBinding = await binding("private_channel", "G1");
    const fresh = await session();
    const widened = await session();
    const kept = await session();
    const narrow = await session();
    await client.query(
      `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision)
       VALUES ($1, $3::text, $3::uuid, 'workspace', 3), ($2, $3::text, $3::uuid, 'private', 2),
         ($4, $3::text, $3::uuid, 'private_channel', 5)`,
      [widened, kept, WORKSPACE, narrow],
    );
    const attach = async (sessionId: string, threadId: string) => {
      const { link } = await store().reserve(
        thread(privateBinding, "G1", threadId),
      );
      return store().attachSession(link.id, sessionId);
    };
    await attach(fresh, "500.000100");
    await attach(widened, "500.000200");
    await attach(kept, "500.000300");
    await attach(narrow, "500.000400");
    const share = (scope: string, revision: number) => ({
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scope,
      updated_by: null,
      revision,
    });
    expect(await shareRow(fresh)).toEqual(share("private_channel", 1));
    expect(await shareRow(widened)).toEqual(share("private_channel", 4));
    expect(await shareRow(kept)).toEqual(share("private", 2));
    expect(await shareRow(narrow)).toEqual(share("private_channel", 5));

    // A link that names its session already keeps it, and its share.
    const { link } = await store().reserve(
      thread(privateBinding, "G1", "500.000100"),
    );
    const other = await session();
    expect((await store().attachSession(link.id, other)).sessionId).toBe(fresh);
    expect(await shareRow(fresh)).toEqual(share("private_channel", 1));
    expect(await shareRow(other)).toBeNull();
  });

  test("reopening hands an unfilled link to another message, and a filled one stays", async () => {
    await installation();
    const bindingId = await binding("public_channel", "C1");
    const input = thread(bindingId, "C1", "600.000100");
    const old = await oldReserve(input);
    expect((await store().reopen(old, "600.000200")).openedByTs).toBe(
      "600.000200",
    );
    const sessionId = await session();
    await store().attachSession(old, sessionId);
    expect((await store().reopen(old, "600.000300")).openedByTs).toBe(
      "600.000200",
    );
  });

  test("a failed task's unopened reservation goes as it went, whichever build reserved it", async () => {
    await installation();
    const bindingId = await binding("public_channel", "C1");
    const tasks = createPostgresConversationTasks(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const ours = (await store().reserve(thread(bindingId, "C1", "700.000100")))
      .link;
    const old = await oldReserve(thread(bindingId, "C1", "700.000200"));
    const theirs = await store().find(INSTALLATION, "C1:700.000200");
    if (theirs === null) throw new Error("the earlier build's link is gone");
    await tasks.dropUnopenedLink(ours);
    await tasks.dropUnopenedLink(theirs);
    expect(await linkRow(ours.id)).toBeNull();
    expect(await linkRow(old)).toBeNull();

    // Filled, or handed to another message, it stays.
    const filled = (
      await store().reserve(thread(bindingId, "C1", "700.000300"))
    ).link;
    const sessionId = await session();
    await store().attachSession(filled.id, sessionId);
    await tasks.dropUnopenedLink(filled);
    expect(await linkRow(filled.id)).toMatchObject({ session_id: sessionId });
    const handed = (
      await store().reserve(thread(bindingId, "C1", "700.000400"))
    ).link;
    await store().reopen(handed.id, "700.000500");
    await tasks.dropUnopenedLink(handed);
    expect(await linkRow(handed.id)).toMatchObject({
      opened_by_ts: "700.000500",
      session_id: null,
    });
  });
});

describe("the mute of a session's thread", () => {
  const mutedOf = async (id: string) =>
    (
      await client.query<{ muted: boolean }>(
        "SELECT muted FROM session_links WHERE id = $1",
        [id],
      )
    ).rows[0]?.muted;

  test("one link of a session, its open thread or a closed one, is muted alone and again in no change", async () => {
    await installation();
    const bindingId = await binding("public_channel", "C1");
    const sessionId = await session();
    const open = (await store().reserve(thread(bindingId, "C1", "800.000100")))
      .link;
    const closed = (
      await store().reserve(thread(bindingId, "C1", "800.000200"))
    ).link;
    await store().attachSession(closed.id, sessionId);
    await client.query(
      `UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
       WHERE id = $1`,
      [closed.id],
    );
    await store().attachSession(open.id, sessionId);
    const link = { id: open.id, sessionId };
    expect(await store().setMuted(link, true)).toBe(true);
    expect(await mutedOf(open.id)).toBe(true);
    expect(await mutedOf(closed.id)).toBe(false);
    expect(await store().setMuted(link, true)).toBe(false);
    expect(await store().setMuted(link, false)).toBe(true);
    expect(await mutedOf(open.id)).toBe(false);
  });
});
