import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// Which late starts a thread is told of, and which told ones are over.

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const LINK = crypto.randomUUID();
const LINE = `start_late:${LINK}:2`;

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // Only the rows the read takes; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0LATE', 'T0LATE')",
    [INSTALL, WORKSPACE],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url) VALUES ($1, $2, 'agent', $3, 'created', 'A0LATE', '1.late', 'https://example.test')",
    [crypto.randomUUID(), WORKSPACE, AGENT],
  );
}, 60_000);

afterAll(() => client.close());

/** A request two minutes old, no worker yet, behind a turn long done. */
beforeEach(async () => {
  await client.exec(
    "DELETE FROM slack_outbox; DELETE FROM session_links; DELETE FROM turns; DELETE FROM unassigned_sessions; DELETE FROM worker_launches; DELETE FROM sessions; UPDATE slack_installations SET status = DEFAULT, revoked_at = NULL",
  );
  await client.query(
    "INSERT INTO sessions (id, owner_id, repository_mode) VALUES ($1, 'owner', 'none')",
    [SESSION],
  );
  await client.query(
    "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, created_by) VALUES ($1, $2, 'owner', $3, $4, $5, 'ref', 'C0LATE', '900.000001', '900.000001', $6, 'rel', $7)",
    [
      LINK,
      WORKSPACE,
      SESSION,
      INSTALL,
      crypto.randomUUID(),
      AGENT,
      crypto.randomUUID(),
    ],
  );
  await client.query(
    "INSERT INTO turns (session_id, sequence, message, status, channel, sent_by_person, created_at, started_at, ended_at) VALUES ($1, 1, 'first', 'completed', 'slack', true, now() - interval '9 minutes', now() - interval '9 minutes', now() - interval '8 minutes')",
    [SESSION],
  );
  await client.query(
    "INSERT INTO turns (session_id, sequence, message, status, channel, sent_by_person, created_at) VALUES ($1, 2, 'second', 'queued', 'slack', true, now() - interval '2 minutes')",
    [SESSION],
  );
  await client.query(
    "INSERT INTO unassigned_sessions (session_id, signaled_at) VALUES ($1, now() - interval '2 minutes')",
    [SESSION],
  );
});

const due = async () => {
  const rows = await createPostgresSlackOutboxStore(db).lateStarts?.(10);
  return (rows ?? []).map(({ lineKey, over }) => ({ lineKey, over }));
};
const LATE = [{ lineKey: LINE, over: false }];

const launch = (launched: string) =>
  `INSERT INTO worker_launches (execution_id, generation, session_id, backend, capacity_wait_since, launch_failure_count)
   VALUES ('exec', 1, '${SESSION}', 'local_docker', ${launched})`;

/** The line, as sent, with what became of the turn since. */
const told = (status = "sent") =>
  client.query(
    "INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, session_id, session_link_id, body, dedupe_key, progress_key, status, slack_ts) VALUES ($1, $2, $3, $4, $5, 'progress', 'C0LATE', '900.000001', $6, $7, '{\"locale\":\"ja\"}', $8, $8, $9, '901.000001')",
    [
      crypto.randomUUID(),
      WORKSPACE,
      AGENT,
      crypto.randomUUID(),
      INSTALL,
      SESSION,
      LINK,
      LINE,
      status,
    ],
  );

describe("a request that starts late", () => {
  test.each([
    ["waits for a slot", "SELECT 1"],
    ["waits for room", launch("now() - interval '90 seconds', 0")],
    ["has its launch tried again", launch("NULL, 3")],
    [
      "was handed on from a mention",
      "UPDATE turns SET sent_by_person = false, from_person_message = true WHERE sequence = 2",
    ],
  ])("is told when it %s", async (_why, change) => {
    await client.exec(change);
    expect(await due()).toEqual(LATE);
  });

  test.each([
    [
      "under a minute old",
      "UPDATE turns SET created_at = now() - interval '50 seconds' WHERE sequence = 2",
    ],
    [
      "back in line from a resume under a minute ago",
      "UPDATE unassigned_sessions SET signaled_at = now() - interval '50 seconds'",
    ],
    [
      "behind a turn that ended under a minute ago",
      "UPDATE turns SET ended_at = now() - interval '50 seconds' WHERE sequence = 1",
    ],
    [
      "behind a turn still running",
      "UPDATE turns SET status = 'running', ended_at = NULL WHERE sequence = 1",
    ],
    ["held by a worker", "DELETE FROM unassigned_sessions"],
    [
      "back from an approval",
      "UPDATE turns SET started_at = now() - interval '90 seconds' WHERE sequence = 2",
    ],
    [
      "cancelled",
      "UPDATE turns SET status = 'cancelled', ended_at = now() - interval '61 seconds' WHERE sequence = 2",
    ],
    ["in a paused session", "UPDATE sessions SET admission_state = 'paused'"],
    [
      "in a session that may not run",
      "UPDATE sessions SET execution_revoked_at = now(), execution_revoked_reason = 'member_removed'",
    ],
    [
      "in a team whose Slack install is gone",
      "UPDATE slack_installations SET status = 'revoked', revoked_at = now()",
    ],
    [
      "in a session whose source was deleted",
      "UPDATE sessions SET source_deleted_at = now()",
    ],
    [
      "in a session a person has to take over",
      "UPDATE sessions SET takeover_required_at = now()",
    ],
    [
      "in a thread the session has left",
      "UPDATE session_links SET revoked_at = now()",
    ],
    [
      "a routine's",
      "UPDATE turns SET sent_by_person = false WHERE sequence = 2",
    ],
    ["asked on the web", "UPDATE turns SET channel = 'web' WHERE sequence = 2"],
    ["in a muted thread", "UPDATE session_links SET muted = true"],
    [
      "in a thread told of no turns",
      "UPDATE session_links SET report_mode = 'none'",
    ],
    [
      "in a thread with a progress message",
      "UPDATE session_links SET report_mode = 'progress'",
    ],
    [
      "in a closed thread",
      "UPDATE session_links SET closed_at = now(), closed_reason = 'completed'",
    ],
  ])("is not told when it is %s", async (_why, change) => {
    await client.exec(change);
    expect(await due()).toEqual([]);
  });

  test.each(["pending", "sent", "failed", "uncertain"])(
    "is told once: not again after a line that is %s",
    async (status) => {
      await told(status);
      expect(await due()).toEqual([]);
    },
  );
});

describe("the line of a late start", () => {
  test.each([
    [
      "it started",
      "UPDATE turns SET status = 'running', started_at = now() WHERE sequence = 2",
    ],
    [
      "it was cancelled",
      "UPDATE turns SET status = 'cancelled', ended_at = now() WHERE sequence = 2",
    ],
    [
      "its session was paused",
      "UPDATE sessions SET admission_state = 'paused'",
    ],
  ])("comes down once %s, and once only", async (_why, change) => {
    await told();
    await client.exec(change);
    expect(await due()).toEqual([{ lineKey: LINE, over: true }]);
    await client.exec(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, progress_key)
       SELECT gen_random_uuid(), workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key || ':over', progress_key FROM slack_outbox`,
    );
    expect(await due()).toEqual([]);
  });
});
