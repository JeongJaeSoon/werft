import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  SURFACE_OUTBOX_KIND_VALUES,
  type SurfaceOutboxEntry,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// An image claims only the outbox kinds it knows: a row of a kind a later
// release added waits, pending, for an image that sends it, and holds back
// no row behind it.

let client: PGlite;
let db: Database;
let checkedKinds: string[];
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const APP = crypto.randomUUID();

beforeAll(async () => {
  client = await migratedPGlite();
  const { rows } = await client.query<{ def: string }>(
    "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'slack_outbox_kind_check'",
  );
  checkedKinds = [...(rows[0]?.def ?? "").matchAll(/'([a-z_]+)'/g)].map(
    (match) => match[1] ?? "",
  );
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
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  await client.exec("DELETE FROM slack_outbox");
});

const outbox = () => createPostgresSlackOutboxStore(db);

async function enqueue(name: string, more: Partial<SurfaceOutboxEntry> = {}) {
  const entry = {
    workspaceId: WORKSPACE,
    agentId: AGENT,
    appId: APP,
    installationId: INSTALL,
    kind: "reply",
    channelId: "C0OPS",
    threadTs: "1700000000.000100",
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: { text: name },
    dedupeKey: name,
    ...more,
  } as SurfaceOutboxEntry;
  expect(await outbox().enqueue(entry)).toBe("enqueued");
}

test("the kind CHECK the migrations leave lists exactly the kinds this image knows, in order", () => {
  expect(checkedKinds).toEqual([...SURFACE_OUTBOX_KIND_VALUES]);
});

test("a known kind is claimed: a reply, and a routine's line in a thread and at the top of a channel", async () => {
  await enqueue("reply");
  await enqueue("routine in thread", {
    kind: "routine_notice",
    body: { text: "routine in thread", routine_id: crypto.randomUUID() },
  });
  await enqueue("routine at top", {
    kind: "routine_notice",
    threadTs: "",
    body: { text: "routine at top" },
  });
  const claims = await outbox().claim({ limit: 10, leaseMs: 30_000 });
  expect(claims.map((claim) => [claim.kind, claim.body.text])).toEqual([
    ["reply", "reply"],
    ["routine_notice", "routine in thread"],
    ["routine_notice", "routine at top"],
  ]);
});

test("a row of a kind a later release added is not claimed and stays pending, and the row behind it is claimed", async () => {
  // A later release's migration widened the CHECK; this image's list did not.
  await client.exec(
    "ALTER TABLE slack_outbox DROP CONSTRAINT slack_outbox_kind_check",
  );
  try {
    const later = crypto.randomUUID();
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, 'later_release_kind', 'C0OPS', '1700000000.000100', '{"text":"later"}'::jsonb, 'later')`,
      [later, WORKSPACE, AGENT, APP, INSTALL],
    );
    await enqueue("behind it");

    for (let pass = 0; pass < 2; pass += 1) {
      const claims = await outbox().claim({ limit: 10, leaseMs: 30_000 });
      expect(claims.map((claim) => claim.body.text)).toEqual(
        pass === 0 ? ["behind it"] : [],
      );
    }
    const { rows } = await client.query<{
      status: string;
      claim_token: string | null;
      attempts: number;
    }>("SELECT status, claim_token, attempts FROM slack_outbox WHERE id = $1", [
      later,
    ]);
    expect(rows).toEqual([
      { status: "pending", claim_token: null, attempts: 0 },
    ]);
  } finally {
    await client.exec(
      "DELETE FROM slack_outbox WHERE kind = 'later_release_kind'",
    );
    await client.exec(
      `ALTER TABLE slack_outbox ADD CONSTRAINT slack_outbox_kind_check CHECK (kind IN (${SURFACE_OUTBOX_KIND_VALUES.map((kind) => `'${kind}'`).join(", ")}))`,
    );
  }
});
