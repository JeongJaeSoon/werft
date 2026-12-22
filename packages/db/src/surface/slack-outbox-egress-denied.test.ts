import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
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
};

const SCENES: Record<string, { turns: number; denials: Denial[] }> = {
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
  let thread = 0;
  for (const [name, scene] of Object.entries(SCENES)) {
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
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_at)
      VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, ${WORKSPACE},
        ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
        ${`C0D1:${ts}`}, 'C0D1', ${ts}, ${ts}, ${agentId}::uuid,
        ${`rel-${agentId}`}, now() - interval '1 hour')`);
    const turnIds = new Map<number, string>();
    for (let sequence = 1; sequence <= scene.turns; sequence += 1) {
      const [row] = rowsOf<{ id: string }>(
        await db.execute(sql`
          INSERT INTO turns (session_id, sequence, message, status,
            attempt_id, delivery_started_at, ended_at, created_at)
          VALUES (${sessionId}::uuid, ${sequence}, ${`turn ${sequence}`},
            'completed', 'att-1', now(), now(),
            now() - ${`${10 - sequence} minutes`}::interval)
          RETURNING id::text AS id`),
      );
      if (row !== undefined) turnIds.set(sequence, row.id);
    }
    for (const denial of scene.denials) {
      await db.execute(sql`
        INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host,
          port, reason, created_at)
        VALUES (gen_random_uuid(), ${sessionId}::uuid, ${denial.attempt},
          ${denial.turn === null ? null : turnIds.get(denial.turn)}::bigint,
          ${denial.host}, ${denial.port}, ${denial.reason ?? null},
          now() - ${`${denial.ago} seconds`}::interval)`);
    }
  }
}, 60_000);

afterAll(() => client.close());

test("a turn's answer names the addresses the egress refused in that turn, each once, by first refusal", async () => {
  const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
  const said = Object.fromEntries(
    [...sessionOf].map(([name, sessionId]) => [
      name,
      rows
        .filter((row) => row.sessionId === sessionId)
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
    "a refusal naming no turn": [null],
  });
});
