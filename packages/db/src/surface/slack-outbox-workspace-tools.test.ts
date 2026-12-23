import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { REQUESTER_REFUSALS_TOLD } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// Why a turn left the workspace's MCP servers unused, for where it ran or who
// asked: read from the egress's refusal receipts of that turn, for its thread
// and for its session's record.

const WORKSPACE = "00000000-0000-4000-8000-0000000000b1";
const OTHER_WORKSPACE = "00000000-0000-4000-8000-0000000000b2";

type Scene = {
  requesterAuth?: Record<string, unknown>;
  /** The reason of a call_mcp receipt the egress wrote for the turn. */
  refused?: string;
  /** The receipt names another turn of the session. */
  otherTurn?: boolean;
  /** The receipt is another workspace's. */
  otherOwner?: boolean;
  /** The receipt names no turn: the worker met it as it started. */
  noTurn?: boolean;
  /** ...of another attempt than the turn's. */
  otherAttempt?: boolean;
  /** ...written after the turn ended. */
  afterEnd?: boolean;
  /** A second refusal of the turn, with this reason. */
  alsoRefused?: string;
  /** The server the first refusal's receipt names. */
  server?: string;
  /** The first refusal says it was for who asked. */
  forRequester?: boolean;
};

const member = { method: "slack_link", slack_user_kind: "member" };
const SCENES: Record<string, Scene> = {
  "no refusal": { requesterAuth: member },
  "a shared channel": { requesterAuth: member, refused: "mcp_place_external" },
  "a guest asked": {
    requesterAuth: { method: "slack_link", slack_user_kind: "guest" },
    refused: "mcp_place_external",
  },
  "a push decision following a person of another organization": {
    requesterAuth: {
      method: "push_decision",
      root: {
        requester_auth: { method: "slack_link", slack_user_kind: "external" },
      },
    },
    refused: "mcp_place_external",
  },
  "unconfirmed only": {
    requesterAuth: member,
    refused: "mcp_place_unconfirmed",
  },
  "a member's turn bundling a post whose author Slack did not tell about": {
    requesterAuth: { method: "slack_link" },
    refused: "mcp_place_unconfirmed",
  },
  "unconfirmed, then shared": {
    requesterAuth: member,
    refused: "mcp_place_unconfirmed",
    alsoRefused: "mcp_place_external",
  },
  "a channel shared from the start, refused as the worker started": {
    requesterAuth: member,
    refused: "mcp_place_external",
    noTurn: true,
  },
  "a member's turn in work another person took part in": {
    requesterAuth: member,
    refused: "attempt_outside_requester",
  },
  "a turn the agent carried on in work another person took part in": {
    requesterAuth: member,
    refused: "session_outside_requester",
  },
  "a guest's own turn in work another person took part in": {
    requesterAuth: { method: "slack_link", slack_user_kind: "guest" },
    refused: "mcp_place_external",
    alsoRefused: "attempt_outside_requester",
  },
  "another attempt's refusal naming no turn": {
    requesterAuth: member,
    refused: "mcp_place_external",
    noTurn: true,
    otherAttempt: true,
  },
  "a refusal naming no turn after the turn ended": {
    requesterAuth: member,
    refused: "mcp_place_external",
    noTurn: true,
    afterEnd: true,
  },
  "another turn's refusal": {
    requesterAuth: member,
    refused: "mcp_place_external",
    otherTurn: true,
  },
  "another workspace's receipt": {
    requesterAuth: member,
    refused: "mcp_place_external",
    otherOwner: true,
  },
  "a guest's turn refused a GitHub tool": {
    requesterAuth: { method: "slack_link", slack_user_kind: "guest" },
    refused: "mcp_place_external",
    server: "github",
  },
  "a member's turn refused one for an earlier turn, and a connected tool": {
    requesterAuth: member,
    refused: "attempt_outside_requester",
    server: "github",
    alsoRefused: "attempt_outside_requester",
  },
  "a turn the agent carried on, refused a GitHub tool": {
    requesterAuth: member,
    refused: "session_outside_requester",
    server: "github",
  },
  "another turn's refused GitHub tool": {
    requesterAuth: member,
    refused: "attempt_outside_requester",
    server: "github",
    otherTurn: true,
  },
  "a GitHub tool refused before a turn": {
    requesterAuth: member,
    refused: "attempt_no_turn",
    server: "github",
  },
  "a turn whose requester was not confirmed, refused a GitHub tool": {
    requesterAuth: { method: "slack_link" },
    refused: "mcp_place_unconfirmed",
    server: "github",
  },
  "a GitHub tool refused long after the turn ended": {
    requesterAuth: member,
    refused: "attempt_outside_requester",
    server: "github",
    afterEnd: true,
  },
  "a turn asked in the console, refused for who asked": {
    requesterAuth: { method: "web_session" },
    refused: "mcp_place_external",
    forRequester: true,
  },
  "a turn asked in the console, refused for its channel": {
    requesterAuth: { method: "web_session" },
    refused: "mcp_place_external",
  },
  "a member's turn refused for its channel, and for who asked before": {
    requesterAuth: member,
    refused: "attempt_outside_requester",
    forRequester: true,
    alsoRefused: "mcp_place_external",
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
      'created', 'A0B1TOOLS', '1.b1tools',
      'https://example.invalid/slack/callback')`);
  await db.execute(sql`
    INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
    VALUES (${installationId}::uuid, ${WORKSPACE}::uuid, 'A0B1TOOLS', 'T0B1')`);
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
    const ts = `800.${String(thread).padStart(6, "0")}`;
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_at)
      VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, ${WORKSPACE},
        ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
        ${`C0B1:${ts}`}, 'C0B1', ${ts}, ${ts}, ${agentId}::uuid,
        ${`rel-${agentId}`}, now() - interval '1 hour')`);
    await db.execute(sql`
      INSERT INTO turns (session_id, sequence, message, status, attempt_id,
        delivery_started_at, ended_at, requester_auth, created_at)
      VALUES (${sessionId}::uuid, 1, 'turn 1', 'completed', 'att-1', now(),
        now(), ${JSON.stringify(scene.requesterAuth ?? null)}::jsonb,
        now() - interval '1 minute')`);
    for (const [reason, server, forRequester] of [
      [scene.refused, scene.server ?? "docs", scene.forRequester],
      [scene.alsoRefused, "docs", undefined],
    ] as const) {
      if (reason === undefined) continue;
      await db.execute(sql`
        INSERT INTO receipts (id, owner_id, operation, target_ref, status,
          result, error, created_at)
        VALUES (gen_random_uuid(),
          ${scene.otherOwner ? OTHER_WORKSPACE : WORKSPACE}, 'call_mcp',
          ${JSON.stringify({
            session_id: sessionId,
            turn_id: scene.noTurn ? null : scene.otherTurn ? "2" : "1",
            request_id: null,
          })}::jsonb, 'failed',
          ${JSON.stringify({
            reason,
            server_id: server,
            attempt_id: scene.otherAttempt ? "att-0" : "att-1",
            for_requester: forRequester,
          })}::jsonb,
          '{"code":"CREDENTIAL_UNBOUND"}'::jsonb,
          now() + ${scene.afterEnd ? "2 minutes" : "-30 seconds"}::interval)`);
    }
  }
}, 60_000);

afterAll(() => client.close());

test("the turns told of a GitHub tool they were refused", async () => {
  const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
  expect(
    [...sessionOf].flatMap(([name, sessionId]) =>
      rows.some(
        (row) => row.sessionId === sessionId && row.githubRefused === true,
      )
        ? [name]
        : [],
    ),
  ).toEqual([
    "a guest's turn refused a GitHub tool",
    "a member's turn refused one for an earlier turn, and a connected tool",
    "a turn the agent carried on, refused a GitHub tool",
    "a turn whose requester was not confirmed, refused a GitHub tool",
  ]);
});

test("every reason an answer tells of is told of, for a connected tool and for a GitHub one", async () => {
  const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
  // Read from the scenes: a reason that is added needs one of each here.
  const told = (server: string | undefined) =>
    new Set(
      Object.entries(SCENES).flatMap(([name, scene]) => {
        const row = rows.find((one) => one.sessionId === sessionOf.get(name));
        const said =
          server === "github"
            ? row?.githubRefused === true
            : row?.workspaceToolsSkipped != null;
        return scene.refused !== undefined && scene.server === server && said
          ? [scene.refused]
          : [];
      }),
    );
  const reasons = [...REQUESTER_REFUSALS_TOLD].sort();
  expect([...told(undefined)].sort()).toEqual(reasons);
  expect([...told("github")].sort()).toEqual(reasons);
});

const reader = () => createPostgresSessionReader(db);
type Read = (sessionId: string) => Promise<(string | null)[]>;
const READS: Record<string, Read> = {
  "its answer in Slack": async (sessionId) =>
    (await createPostgresSlackOutboxStore(db).unansweredTurns(100))
      .filter((row) => row.sessionId === sessionId)
      .map((row) => row.workspaceToolsSkipped ?? null),
  "the session's list of turns": async (sessionId) =>
    (
      (await reader().listTurns(WORKSPACE, sessionId, { limit: 10 }))?.items ??
      []
    ).map((turn) => turn.workspace_tools_skipped ?? null),
  "the turn read alone": async (sessionId) => {
    const turn = await reader().getTurn(WORKSPACE, sessionId, "1");
    return [turn?.workspace_tools_skipped ?? null];
  },
};

test.each(Object.keys(READS))(
  "%s says why a turn left the workspace's MCP servers unused: the place, or who asked",
  async (read) => {
    const said: Record<string, unknown> = {};
    for (const [name, sessionId] of sessionOf) {
      said[name] = await READS[read]?.(sessionId);
    }
    expect(said).toEqual({
      "no refusal": [null],
      "a shared channel": ["shared_channel"],
      "a guest asked": ["requester"],
      "a push decision following a person of another organization": [
        "requester",
      ],
      "unconfirmed only": ["unconfirmed"],
      "a member's turn bundling a post whose author Slack did not tell about": [
        "unconfirmed",
      ],
      "unconfirmed, then shared": ["shared_channel"],
      "a channel shared from the start, refused as the worker started": [
        "shared_channel",
      ],
      "a member's turn in work another person took part in": [
        "earlier_requester",
      ],
      "a turn the agent carried on in work another person took part in": [
        "agent_turn",
      ],
      "a guest's own turn in work another person took part in": ["requester"],
      "another attempt's refusal naming no turn": [null],
      "a refusal naming no turn after the turn ended": [null],
      "another turn's refusal": [null],
      "another workspace's receipt": [null],
      "a guest's turn refused a GitHub tool": [null],
      "a member's turn refused one for an earlier turn, and a connected tool": [
        "earlier_requester",
      ],
      "a turn the agent carried on, refused a GitHub tool": [null],
      "another turn's refused GitHub tool": [null],
      "a GitHub tool refused before a turn": [null],
      "a turn whose requester was not confirmed, refused a GitHub tool": [null],
      "a GitHub tool refused long after the turn ended": [null],
      "a turn asked in the console, refused for who asked": ["requester"],
      "a turn asked in the console, refused for its channel": [
        "shared_channel",
      ],
      "a member's turn refused for its channel, and for who asked before": [
        "shared_channel",
      ],
    });
  },
);
