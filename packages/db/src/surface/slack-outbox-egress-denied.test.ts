import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { readByMembersOnly } from "./session-slack-place.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// The line a thread's answer carries naming the addresses the egress refused
// in the turn: read from egress_denials of that turn.

const WORKSPACE = "00000000-0000-4000-8000-0000000000d1";

type Denial = {
  /** The turn of the session, by sequence; null for none. */
  turn: number | null;
  attempt: string;
  host: string;
  port: number;
  /** Seconds before now. */
  ago: number;
  /** Set for a refusal at an address that is open, such as a method. */
  reason?: "method";
  /** Set for a refused API connection request. */
  connectionReason?: "foreign_key";
  /** Set for a refusal of an address a credential is carried to. */
  credentialRoute?: true;
};

const SCENES: Record<string, Thread> = {
  "no refusal": { turns: 1, denials: [] },
  "one refusal": {
    turns: 1,
    denials: [
      {
        turn: 1,
        attempt: "att-1",
        host: "api.example.com",
        port: 443,
        ago: 30,
      },
    ],
  },
  "the same address in two attempts of the turn, and another port": {
    turns: 1,
    denials: [
      { turn: 1, attempt: "att-0", host: "b.example", port: 443, ago: 50 },
      { turn: 1, attempt: "att-1", host: "a.example", port: 443, ago: 40 },
      { turn: 1, attempt: "att-1", host: "b.example", port: 443, ago: 30 },
      { turn: 1, attempt: "att-1", host: "b.example", port: 8443, ago: 20 },
    ],
  },
  "an earlier turn's refusal": {
    turns: 2,
    denials: [
      { turn: 1, attempt: "att-1", host: "old.example", port: 443, ago: 50 },
    ],
  },
  // Opened by an allowed row or public web read, then refused a method.
  "a refused method at an open address": {
    turns: 1,
    denials: [
      {
        turn: 1,
        attempt: "att-1",
        host: "open.example",
        port: 443,
        ago: 30,
        reason: "method",
      },
    ],
  },
  "a refused API connection request": {
    turns: 1,
    denials: [
      {
        turn: 1,
        attempt: "att-1",
        host: "keys.example",
        port: 443,
        ago: 30,
        connectionReason: "foreign_key",
      },
    ],
  },
  "a refusal of an address a credential is carried to": {
    turns: 1,
    denials: [
      {
        turn: 1,
        attempt: "att-1",
        host: "mcp.example",
        port: 443,
        ago: 30,
        credentialRoute: true,
      },
    ],
  },
  "a muted thread": {
    muted: true,
    turns: 1,
    denials: [
      {
        turn: 1,
        attempt: "att-1",
        host: "api.example.com",
        port: 443,
        ago: 30,
      },
    ],
  },
  "a refusal naming no turn": {
    turns: 1,
    denials: [
      {
        turn: null,
        attempt: "att-1",
        host: "boot.example",
        port: 443,
        ago: 50,
      },
    ],
  },
};

type Thread = {
  turns: number;
  denials: Denial[];
  /** The thread's channel binding; `binding: null` for none. */
  binding?: {
    kind: "public_channel" | "private_channel" | "dm" | null;
    shared?: true;
    /** Days since Slack said whether it is shared; null for never told. */
    told?: number | null;
  } | null;
  requester?: "member" | "guest" | "external";
  /**
   * The kinds of the channel's members as the cache has them, one member by
   * default; null is a person of no known kind, and [] a voided list.
   */
  members?: ("member" | "guest" | "external" | null)[];
  muted?: true;
};

const REFUSED: Pick<Thread, "turns" | "denials"> = {
  turns: 1,
  denials: [
    { turn: 1, attempt: "att-1", host: "db.internal", port: 5432, ago: 30 },
  ],
};

// Where the refused addresses may be named: true for the ones that may not.
const PLACES: Record<string, Thread & { withheld: boolean }> = {
  "an internal channel": { ...REFUSED, withheld: false },
  "a direct message": {
    ...REFUSED,
    binding: { kind: "dm", told: null },
    withheld: false,
  },
  "a channel told unshared days ago": {
    ...REFUSED,
    binding: { kind: "private_channel", told: 3 },
    withheld: false,
  },
  "a channel of members": {
    ...REFUSED,
    requester: "member",
    members: ["member", "member"],
    withheld: false,
  },
  "an externally shared channel": {
    ...REFUSED,
    binding: { kind: "public_channel", shared: true },
    withheld: true,
  },
  "a channel never told whether it is shared": {
    ...REFUSED,
    binding: { kind: "public_channel", told: null },
    withheld: true,
  },
  "a channel of unknown kind": {
    ...REFUSED,
    binding: { kind: null },
    withheld: true,
  },
  "a channel with no binding": {
    ...REFUSED,
    binding: null,
    withheld: true,
  },
  "a guest's turn": { ...REFUSED, requester: "guest", withheld: true },
  "another organization's turn": {
    ...REFUSED,
    requester: "external",
    withheld: true,
  },
  "a channel known to hold a guest": {
    ...REFUSED,
    members: ["member", "guest"],
    withheld: true,
  },
  "a channel whose member list was just voided": {
    ...REFUSED,
    members: [],
    withheld: true,
  },
  "a channel with a person of no known kind": {
    ...REFUSED,
    members: ["member", null],
    withheld: true,
  },
};

let client: PGlite;
let db: Database;
const sessionOf = new Map<string, string>();

beforeAll(async () => {
  client = await migratedPGlite();
  // Only the rows the outbox reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  const agentId = randomUUID();
  const installationId = randomUUID();
  await db.execute(sql`
    INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
      client_id, redirect_url)
    VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, 'agent', ${agentId}::uuid,
      'created', 'A0D1EGRESS', '1.d1egress',
      'https://example.invalid/slack/callback')`);
  await db.execute(sql`
    INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
    VALUES (${installationId}::uuid, ${WORKSPACE}::uuid, 'A0D1EGRESS', 'T0D1')`);
  await db.execute(sql`
    INSERT INTO slack_people_reads (installation_id, read_at)
    VALUES (${installationId}::uuid, now())`);
  let thread = 0;
  const threads: [string, Thread][] = Object.entries({ ...SCENES, ...PLACES });
  for (const [name, scene] of threads) {
    const sessionId = randomUUID();
    sessionOf.set(name, sessionId);
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: WORKSPACE,
      workspaceId: WORKSPACE,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: `rel-${agentId}`,
      admissionState: "active",
      status: "idle",
      ...sessionPinColumns(),
    });
    thread += 1;
    const ts = `900.${String(thread).padStart(6, "0")}`;
    const channel = `${scene.binding?.kind === "dm" ? "D" : "C"}0D1${thread}`;
    const bindingId = randomUUID();
    const binding =
      scene.binding === undefined
        ? { kind: "public_channel" as const }
        : scene.binding;
    if (binding !== null) {
      const told = binding.told === undefined ? 0 : binding.told;
      await db.execute(sql`
        INSERT INTO surface_bindings (id, workspace_id, agent_id,
          installation_id, external_surface_id, surface_kind, mode,
          ceiling_actions, ceiling_disclosure, external_shared,
          external_shared_at, status)
        VALUES (${bindingId}::uuid, ${WORKSPACE}::uuid, ${agentId}::uuid,
          ${installationId}::uuid,
          ${binding.kind === "dm" ? null : channel}, ${binding.kind}, 'on', '{}',
          'full', ${binding.shared ?? false},
          ${told === null ? null : sql`now() - ${`${told} days`}::interval`},
          ${binding.kind === null ? "pending_approval" : "ready"})`);
    }
    {
      const members = scene.members ?? ["member"];
      const ids = members.map((_, i) => `U${thread}X${i}`);
      for (const [i, kind] of members.entries()) {
        if (kind === null) continue;
        await db.execute(sql`
          INSERT INTO slack_people_kinds (installation_id, slack_user_id,
            kind, seen_at)
          VALUES (${installationId}::uuid, ${ids[i]}, ${kind}, now())`);
      }
      await db.execute(sql`
        INSERT INTO slack_channel_member_cache (installation_id, channel_id,
          member_ids, fetched_at)
        VALUES (${installationId}::uuid, ${channel},
          ${`{${ids.join(",")}}`}::text[], now())`);
    }
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_at, muted)
      VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, ${WORKSPACE},
        ${sessionId}::uuid, ${installationId}::uuid, ${bindingId}::uuid,
        ${`${channel}:${ts}`}, ${channel}, ${ts}, ${ts}, ${agentId}::uuid,
        ${`rel-${agentId}`}, now() - interval '1 hour',
        ${scene.muted ?? false})`);
    const turnIds = new Map<number, string>();
    for (let sequence = 1; sequence <= scene.turns; sequence += 1) {
      const [row] = rowsOf<{ id: string }>(
        await db.execute(sql`
          INSERT INTO turns (session_id, sequence, message, status,
            attempt_id, delivery_started_at, ended_at, created_at,
            requester_auth)
          VALUES (${sessionId}::uuid, ${sequence}, ${`turn ${sequence}`},
            'completed', 'att-1', now(), now(),
            now() - ${`${10 - sequence} minutes`}::interval,
            ${
              scene.requester === undefined
                ? null
                : JSON.stringify({ slack_user_kind: scene.requester })
            }::jsonb)
          RETURNING id::text AS id`),
      );
      if (row !== undefined) turnIds.set(sequence, row.id);
    }
    for (const denial of scene.denials) {
      await db.execute(sql`
        INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host,
          port, reason, connection_reason, credential_route, created_at)
        VALUES (gen_random_uuid(), ${sessionId}::uuid, ${denial.attempt},
          ${denial.turn === null ? null : turnIds.get(denial.turn)}::bigint,
          ${denial.host}, ${denial.port}, ${denial.reason ?? null},
          ${denial.connectionReason ?? null}, ${denial.credentialRoute ?? false},
          now() - ${`${denial.ago} seconds`}::interval)`);
    }
  }
}, 60_000);

afterAll(() => client.close());

test("a turn's answer names the addresses the egress refused in that turn, each once, by first refusal", async () => {
  const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
  const said = Object.fromEntries(
    Object.keys(SCENES).map((name) => [
      name,
      rows
        .filter((row) => row.sessionId === sessionOf.get(name))
        .map((row) => row.egressDenied ?? null),
    ]),
  );
  expect(said).toEqual({
    "no refusal": [null],
    "one refusal": [[{ host: "api.example.com", port: 443 }]],
    "the same address in two attempts of the turn, and another port": [
      [
        { host: "b.example", port: 443 },
        { host: "a.example", port: 443 },
        { host: "b.example", port: 8443 },
      ],
    ],
    "an earlier turn's refusal": [[{ host: "old.example", port: 443 }], null],
    "a refused method at an open address": [null],
    "a refused API connection request": [null],
    "a refusal of an address a credential is carried to": [null],
    "a muted thread": [],
    "a refusal naming no turn": [null],
  });
});

test("the addresses are withheld where someone outside the company may read the thread", async () => {
  const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
  const withheld: Record<string, boolean> = {};
  const forGood: string[] = [];
  for (const name of Object.keys(PLACES)) {
    const row = rows.find((one) => one.sessionId === sessionOf.get(name));
    if (row === undefined) throw new Error(`no turn of ${name}`);
    if (row.egressWithheld === true) forGood.push(name);
    withheld[name] =
      row.egressWithheld === true || !(await readByMembersOnly(db, row));
  }
  expect(withheld).toEqual(
    Object.fromEntries(
      Object.entries(PLACES).map(([name, place]) => [name, place.withheld]),
    ),
  );
  expect(forGood).toEqual([
    "an externally shared channel",
    "a channel of unknown kind",
    "a channel with no binding",
    "a guest's turn",
    "another organization's turn",
  ]);
});

test("[보안] the session's page is linked for a member it is shown to, and for nobody else", async () => {
  const sessionId = sessionOf.get("one refusal");
  if (sessionId === undefined) throw new Error("no session");
  const [asker, other] = [randomUUID(), randomUUID()];
  await db.execute(sql`
    INSERT INTO users (id, email, display_name) VALUES
      (${asker}::uuid, 'asker@example.com', 'Asker')`);
  await db.execute(sql`
    INSERT INTO memberships (workspace_id, user_id, role)
    VALUES (${WORKSPACE}::uuid, ${asker}::uuid, 'member')`);
  await db.execute(sql`
    INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
      external_tenant, external_user_id, status, verified_via, verified_at)
    VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, ${asker}::uuid, 'slack',
      'T0D1', 'U0PAGE', 'active', 'slack_oidc', now())`);
  await db.execute(sql`
    UPDATE session_links SET created_by = ${asker}::uuid
    WHERE session_id = ${sessionId}::uuid`);
  const opens = async () => {
    const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
    const row = rows.find((one) => one.sessionId === sessionId);
    expect(row?.requesterSlackUserId).toBe("U0PAGE");
    return row?.egressPageOpens === true;
  };
  const kind = (is: string) =>
    db.execute(sql`
      INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind,
        seen_at)
      SELECT id, 'U0PAGE', ${is}, now() FROM slack_installations
      WHERE workspace_id = ${WORKSPACE}::uuid
      ON CONFLICT (installation_id, slack_user_id)
      DO UPDATE SET kind = excluded.kind`);
  const starter = (userId: string) =>
    db.execute(sql`
      UPDATE sessions SET created_by_user_id = ${userId}::uuid
      WHERE id = ${sessionId}::uuid`);
  const said: Record<string, boolean> = {};
  const channelOf = (channelId: SQL) =>
    db.execute(sql`
      WITH c AS (
        INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id,
          channel_id)
        SELECT gen_random_uuid(), l.workspace_id, l.agent_id, 'channel', 'T0D1',
          ${channelId}
        FROM session_links l WHERE l.session_id = ${sessionId}::uuid
        RETURNING id)
      UPDATE sessions SET parent_conversation_id = c.id FROM c
      WHERE sessions.id = ${sessionId}::uuid`);
  await kind("member");
  await starter(other);
  said["a member outside the agent's team"] = await opens();
  await starter(asker);
  said["their own session"] = await opens();
  await kind("guest");
  said.guest = await opens();
  await kind("external");
  said.external = await opens();
  await kind("member");
  await db.execute(sql`
    INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
    VALUES (${sessionId}::uuid, ${WORKSPACE}, ${WORKSPACE}::uuid,
      'private_channel')`);
  await channelOf(sql`'C0ELSEWHERE'`);
  said["another private channel's"] = await opens();
  await channelOf(sql`l.channel_id`);
  said["the private channel's they are called in"] = await opens();
  await db.execute(sql`
    UPDATE memberships SET blocked_at = now(), blocked_via = 'slack'
    WHERE user_id = ${asker}::uuid`);
  said.blocked = await opens();
  expect(said).toEqual({
    "a member outside the agent's team": false,
    "their own session": true,
    guest: false,
    external: false,
    "another private channel's": false,
    "the private channel's they are called in": true,
    blocked: false,
  });
});
