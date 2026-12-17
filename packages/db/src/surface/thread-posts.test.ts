import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresThreadPostStore } from "./thread-posts.ts";

// [Security] A personal session attached to a thread posts its results to
// that thread and nowhere else, once per text, with a receipt, and not at
// all while another organization shares the thread's channel.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const SLACK_APP = crypto.randomUUID();
const OWNER = crypto.randomUUID();
const BINDING = crypto.randomUUID();

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0ACME')",
    [INSTALL, WORKSPACE],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, redirect_url) VALUES ($1, $2, 'agent', $3, 'creating', 'A0APP', 'https://example.test')",
    [SLACK_APP, WORKSPACE, AGENT],
  );
  await client.query(
    "INSERT INTO users (id, email, display_name, locale) VALUES ($1, 'minji@example.com', 'Minji Kim', 'ko')",
    [OWNER],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, status, mode, listen, ceiling_actions, ceiling_disclosure)
     VALUES ($1, $2, $3, 'slack', $4, 'C0ROOM', 'public_channel', 'ready', 'on', 'free', ARRAY['session.read'], 'summary')`,
    [BINDING, WORKSPACE, AGENT, INSTALL],
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(
    "DELETE FROM slack_outbox; DELETE FROM receipts; DELETE FROM thread_personal_sessions; DELETE FROM session_links",
  );
  await heard("internal");
});

/** What Slack last said of C0ROOM, as its binding holds it. */
async function heard(
  place: "internal" | "external" | "never" | "long_ago",
): Promise<void> {
  await client.query(
    "UPDATE surface_bindings SET external_shared = $2, external_shared_at = $3 WHERE id = $1",
    [
      BINDING,
      place === "external",
      place === "never"
        ? null
        : place === "long_ago"
          ? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
          : new Date(),
    ],
  );
}

/** A session whose attempt runs its first turn; attached to C0ROOM's thread unless told not to. */
async function session(attached = true) {
  const sessionId = crypto.randomUUID();
  await client.query(
    "INSERT INTO sessions (id, owner_id, repository_mode, created_by_user_id) VALUES ($1, $2, 'none', $3)",
    [sessionId, OWNER, OWNER],
  );
  const execution = `exec-${sessionId}`;
  await client.query(
    "INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state) VALUES ($1, $2, 'local_docker', 0, 'running', 'running')",
    [execution, sessionId],
  );
  const attemptId = `att-${sessionId}`;
  await client.query(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, $3, 0, 0, 0, 'running', now() + interval '1 hour')",
    [attemptId, sessionId, execution],
  );
  await client.query(
    "INSERT INTO turns (session_id, sequence, message, status, attempt_id) VALUES ($1, 1, 'find my meetings', 'running', $2)",
    [sessionId, attemptId],
  );
  if (attached) {
    await client.query(
      "INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id, installation_id, channel_id, thread_ts, requester_user_id, post_mode) VALUES ($1, $2, $3, $4, 'C0ROOM', '1700000000.000100', $5, 'allow')",
      [sessionId, WORKSPACE, AGENT, INSTALL, OWNER],
    );
  }
  return { sessionId, attemptId };
}

const posts = () => createPostgresThreadPostStore(db);
const REQUEST = "req_01HZX3J8K9M2N4P6Q8R0S2T4V6";
const post = (
  of: { sessionId: string; attemptId: string },
  text: string,
  requestId = REQUEST,
) => posts().post({ ...of, requestId, text });

const outboxRows = async () =>
  (
    await client.query<Record<string, unknown>>(
      "SELECT kind, workspace_id, agent_id, slack_app_id, installation_id, channel_id, thread_ts, slack_user_id, session_id, session_link_id, body, dedupe_key, status FROM slack_outbox ORDER BY created_at, dedupe_key",
    )
  ).rows;
const receiptRows = async () =>
  (
    await client.query<Record<string, unknown>>(
      "SELECT owner_id, operation, status, target_ref, result, error, actor, request_id FROM receipts ORDER BY created_at, id",
    )
  ).rows;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("a post of a session attached to a thread", () => {
  test("is one row for that thread, with who posted it and no link, and one receipt that holds no text", async () => {
    const of = await session();
    const text = "Your next meeting is the **design review** at 3 pm.";
    expect(await post(of, text)).toBe("posted");
    expect(await outboxRows()).toEqual([
      {
        kind: "thread_post",
        workspace_id: WORKSPACE,
        agent_id: AGENT,
        slack_app_id: SLACK_APP,
        installation_id: INSTALL,
        channel_id: "C0ROOM",
        thread_ts: "1700000000.000100",
        slack_user_id: null,
        session_id: of.sessionId,
        session_link_id: null,
        body: { text, posted_by: "Minji Kim", locale: "ko" },
        dedupe_key: `thread_post:C0ROOM:1700000000.000100:${of.sessionId}:${sha(text)}`,
        status: "pending",
      },
    ]);
    expect(await receiptRows()).toEqual([
      {
        owner_id: OWNER,
        operation: "call_mcp",
        status: "accepted",
        target_ref: {
          session_id: of.sessionId,
          turn_id: "1",
          request_id: REQUEST,
        },
        result: {
          attempt_id: of.attemptId,
          server_id: "werft",
          tool: "post_to_thread",
          posted_by: OWNER,
          channel_id: "C0ROOM",
          thread_ts: "1700000000.000100",
        },
        error: null,
        actor: {
          principal: { kind: "user", id: OWNER },
          actor_user_id: OWNER,
          agent_id: AGENT,
        },
        request_id: REQUEST,
      },
    ]);
    expect(JSON.stringify(await receiptRows())).not.toContain("design review");
  });

  test("the same text again posts nothing more: one row, one receipt, and the call is told so", async () => {
    const of = await session();
    expect(await post(of, "The summary.")).toBe("posted");
    // Allowed twice, called twice or sent twice: the same text is one post.
    expect(await post(of, "The summary.")).toBe("duplicate");
    expect(await post(of, "The summary.", "req_other")).toBe("duplicate");
    expect(await outboxRows()).toHaveLength(1);
    expect(await receiptRows()).toHaveLength(1);
  });

  test("the same text again, after Slack finally refused its row, is told it was not posted, and nothing more goes", async () => {
    const of = await session();
    expect(await post(of, "The summary.")).toBe("posted");
    // Retries spent: the outbox's end for a send Slack would not take.
    await client.query(
      "UPDATE slack_outbox SET status = 'failed', attempts = 5, error_code = 'channel_not_found'",
    );
    expect(await post(of, "The summary.")).toBe("undelivered");
    expect(await post(of, "The summary.", "req_other")).toBe("undelivered");
    expect(
      (await outboxRows()).map((row) => [row.dedupe_key, row.status]),
    ).toEqual([
      [
        `thread_post:C0ROOM:1700000000.000100:${of.sessionId}:${sha("The summary.")}`,
        "failed",
      ],
    ]);
    expect(await receiptRows()).toHaveLength(1);
  });

  for (const [status, attempts, errorCode, retryIn] of [
    ["pending", 2, "ratelimited", "1 minute"],
    ["pending", 3, "internal_error", "10 seconds"],
    ["sending", 1, null, null],
    ["uncertain", 1, "lease_expired", null],
  ] as const) {
    test(`the same text again, while its row is ${status} after ${attempts} tries, is told it was posted`, async () => {
      const of = await session();
      expect(await post(of, "The summary.")).toBe("posted");
      await client.query(
        `UPDATE slack_outbox SET status = $1, attempts = $2, error_code = $3, next_attempt_at = now() + $4::interval,
           claim_token = CASE WHEN $1 = 'sending' THEN gen_random_uuid() END,
           lease_expires_at = CASE WHEN $1 = 'sending' THEN now() + interval '1 minute' END`,
        [status, attempts, errorCode, retryIn],
      );
      expect(await post(of, "The summary.")).toBe("duplicate");
      expect(await outboxRows()).toHaveLength(1);
      expect(await receiptRows()).toHaveLength(1);
    });
  }

  test("another text is another post, and another session's same text is its own", async () => {
    const of = await session();
    expect(await post(of, "The summary.")).toBe("posted");
    expect(await post(of, "The summary, corrected.")).toBe("posted");
    expect(await outboxRows()).toHaveLength(2);
    expect(await receiptRows()).toHaveLength(2);
  });

  test("of a session attached to no thread posts nothing and leaves nothing", async () => {
    const of = await session(false);
    expect(await post(of, "The summary.")).toBe("not_attached");
    expect(await posts().target(of.sessionId)).toBeNull();
    expect(await outboxRows()).toEqual([]);
    expect(await receiptRows()).toEqual([]);
  });

  test("of an attempt that no longer holds the session posts nothing", async () => {
    const of = await session();
    await client.query("UPDATE sessions SET lease_epoch = 1 WHERE id = $1", [
      of.sessionId,
    ]);
    expect(await post(of, "The summary.")).toBe("fenced");
    expect(await outboxRows()).toEqual([]);
    expect(await receiptRows()).toEqual([]);
  });

  test("whose requester has no name to post under posts nothing", async () => {
    const of = await session();
    await client.query("UPDATE users SET display_name = ' ' WHERE id = $1", [
      OWNER,
    ]);
    try {
      expect(await post(of, "The summary.")).toBe("not_attached");
      expect(await outboxRows()).toEqual([]);
    } finally {
      await client.query(
        "UPDATE users SET display_name = 'Minji Kim' WHERE id = $1",
        [OWNER],
      );
    }
  });
});

describe("the place of the thread's channel, read again as the post is made", () => {
  test("a channel another organization came to share takes no post, and the refusal leaves one receipt with its reason", async () => {
    const of = await session();
    expect(await posts().target(of.sessionId)).toEqual({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      channelId: "C0ROOM",
      place: "internal",
    });
    // Shared after the requester allowed posting.
    await heard("external");
    expect((await posts().target(of.sessionId))?.place).toBe("external");
    expect(await post(of, "The summary.")).toBe("external");
    expect(await post(of, "The summary.")).toBe("external");
    expect(await outboxRows()).toEqual([]);
    const receipts = await receiptRows();
    expect(
      receipts.map((receipt) => [
        receipt.status,
        receipt.error,
        receipt.result,
      ]),
    ).toEqual([
      [
        "failed",
        {
          code: "FORBIDDEN",
          message: "The thread's channel is shared with another organization",
        },
        {
          attempt_id: of.attemptId,
          server_id: "werft",
          tool: "post_to_thread",
          posted_by: OWNER,
          channel_id: "C0ROOM",
          thread_ts: "1700000000.000100",
          reason: "thread_place_external",
        },
      ],
    ]);
  });

  for (const [place, told] of [
    ["never", "unconfirmed"],
    ["long_ago", "stale"],
  ] as const) {
    test(`a channel Slack's word on is ${told} takes no post`, async () => {
      const of = await session();
      await heard(place);
      expect((await posts().target(of.sessionId))?.place).toBe(told);
      expect(await post(of, "The summary.")).toBe("unconfirmed");
      expect(await outboxRows()).toEqual([]);
      expect(
        (await receiptRows()).map((receipt) => [
          receipt.status,
          (receipt.result as { reason: string }).reason,
        ]),
      ).toEqual([["failed", "thread_place_unconfirmed"]]);
    });
  }

  test("a channel the agent has no binding of takes no post", async () => {
    const of = await session();
    await client.query(
      "UPDATE thread_personal_sessions SET channel_id = 'C0GONE' WHERE session_id = $1",
      [of.sessionId],
    );
    expect(await post(of, "The summary.")).toBe("unconfirmed");
    expect(await outboxRows()).toEqual([]);
  });

  test("a post is taken again once Slack says the channel is not shared", async () => {
    const of = await session();
    await heard("never");
    expect(await post(of, "The summary.")).toBe("unconfirmed");
    await heard("internal");
    expect(await post(of, "The summary.")).toBe("posted");
    expect(await outboxRows()).toHaveLength(1);
  });
});

describe("a post's row when it is claimed", () => {
  const outbox = () => createPostgresSlackOutboxStore(db);
  const claimed = async () =>
    (await outbox().claim({ limit: 10, leaseMs: 30_000 })).map((row) => [
      row.kind,
      row.channelId,
      row.threadTs,
      row.body.text,
    ]);

  test("goes to the thread its session is attached to", async () => {
    const of = await session();
    await post(of, "The summary.");
    expect(await claimed()).toEqual([
      ["thread_post", "C0ROOM", "1700000000.000100", "The summary."],
    ]);
  });

  test("never goes to another thread or channel than the attachment's", async () => {
    const of = await session();
    await post(of, "The summary.");
    for (const moved of [
      "channel_id = 'C0OTHER'",
      "thread_ts = '1700000000.000999'",
    ]) {
      await client.exec(`UPDATE slack_outbox SET ${moved}`);
      expect(await claimed()).toEqual([]);
      await client.exec(
        "UPDATE slack_outbox SET channel_id = 'C0ROOM', thread_ts = '1700000000.000100'",
      );
    }
    expect(await claimed()).toHaveLength(1);
  });

  test("does not go once its session is attached no more", async () => {
    const of = await session();
    await post(of, "The summary.");
    await client.query(
      "DELETE FROM thread_personal_sessions WHERE session_id = $1",
      [of.sessionId],
    );
    expect(await claimed()).toEqual([]);
  });

  test("of a session attached to no thread never goes, whatever wrote it", async () => {
    const of = await session(false);
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, session_id, body, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, 'thread_post', 'C0ROOM', '1700000000.000100', $6, '{"text":"forged"}'::jsonb, 'thread_post:forged')`,
      [crypto.randomUUID(), WORKSPACE, AGENT, SLACK_APP, INSTALL, of.sessionId],
    );
    expect(await claimed()).toEqual([]);
  });
});
