import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { BUDGET_ACCOUNT_REFUSED_EVENT_CODE } from "@werft-ai/contracts";
import { WORKER_OWNERSHIP_LOST_REASON } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { startFreshAvailable } from "../testing/sessions.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// What the outbox reads of the work behind a thread: each ended turn it owes
// an answer, with its state and whether the answer offers a start_fresh.
// That offer is the revoke, source and checkpoint checks of
// recovery-control's startFreshPlan, spelled in SQL for an unknown turn. The
// plan refuses more (a workspace being reclaimed, a live execution, pins),
// which the offer does not read, so the two agree for an unknown turn of a
// session waiting on a recovery decision only where none of those holds;
// where they part is pinned scene by scene. The last scenes fill every
// column of a row: sources, the requester, the language, a refusal and what
// the turn said.

type EventSeed = {
  type: string;
  payload: Record<string, unknown>;
  neutral?: Record<string, unknown>;
  /** Written by an attempt of the turn before its last. */
  earlierAttempt?: boolean;
};

type TurnSeed = {
  status: "completed" | "failed" | "outcome_unknown" | "cancelled";
  ran?: boolean;
  terminalReason?: string;
  /** Asked by the scene's person. */
  byPerson?: boolean;
  /** Asked by the scene's other person. */
  byOther?: boolean;
  sources?: Record<string, unknown>;
  /** What the turn's attempt wrote. */
  events?: EventSeed[];
};

type Scene = {
  admission?:
    | "recovery_required"
    | "closed"
    | "active"
    | "paused"
    | "closing"
    | "stopped";
  executionId?: string;
  podId?: string;
  /** A model other than the one the session's pins hold. */
  pinBroken?: boolean;
  /** A person with a Werft language and a linked Slack account. */
  person?: { locale: "ko" | "ja" | "en"; slackUserId: string };
  /** Another person, with a language of their own, who asks a later turn. */
  other?: { locale: "ko" | "ja" | "en"; slackUserId: string };
  /** The session's own release, which fixes the language its agent answers in. */
  releaseLanguage?: "ko" | "ja" | "en";
  /** The session's checkpoint pointer, and the turn its row covers. */
  checkpoint?: { revision: number; covers?: number };
  /** A start_fresh's retirement: the revision, and the turn it ran after. */
  reset?: { revision: number; after: number };
  revoked?: boolean;
  sourceDeleted?: boolean;
  reclaiming?: boolean;
  turns: TurnSeed[];
};

// Each a session with one live Slack thread whose last turn is unknown, or
// otherwise ended, as the outbox finds it.
const SCENES: Record<string, Scene> = {
  "no checkpoint": { turns: [{ status: "outcome_unknown" }] },
  "a committed checkpoint": {
    checkpoint: { revision: 1 },
    turns: [{ status: "outcome_unknown" }],
  },
  "checkpoint retired by start_fresh, nothing ran since": {
    checkpoint: { revision: 1, covers: 1 },
    reset: { revision: 1, after: 1 },
    turns: [{ status: "cancelled" }, { status: "outcome_unknown" }],
  },
  "checkpoint retired, a turn ran since": {
    checkpoint: { revision: 1, covers: 1 },
    reset: { revision: 1, after: 1 },
    turns: [
      { status: "cancelled" },
      { status: "completed", ran: true },
      { status: "outcome_unknown" },
    ],
  },
  "checkpoint retired, a turn since lost its worker": {
    checkpoint: { revision: 1, covers: 1 },
    reset: { revision: 1, after: 1 },
    turns: [
      { status: "cancelled" },
      {
        status: "failed",
        ran: true,
        terminalReason: WORKER_OWNERSHIP_LOST_REASON,
      },
      { status: "outcome_unknown" },
    ],
  },
  "checkpoint retired, it covers a turn after the reset": {
    checkpoint: { revision: 1, covers: 2 },
    reset: { revision: 1, after: 1 },
    turns: [{ status: "cancelled" }, { status: "outcome_unknown" }],
  },
  "execution revoked": {
    revoked: true,
    turns: [{ status: "outcome_unknown" }],
  },
  "source deleted": {
    sourceDeleted: true,
    turns: [{ status: "outcome_unknown" }],
  },
  "closed session": {
    admission: "closed",
    turns: [{ status: "outcome_unknown" }],
  },
  "a failed turn": { turns: [{ status: "failed", ran: true }] },
  "a workspace being reclaimed": {
    reclaiming: true,
    turns: [{ status: "outcome_unknown" }],
  },
  // Where the offer and startFreshPlan part beyond the scenes above.
  "an active session's unknown turn": {
    admission: "active",
    turns: [{ status: "outcome_unknown" }],
  },
  "a paused session's unknown turn": {
    admission: "paused",
    turns: [{ status: "outcome_unknown" }],
  },
  "a closing session's unknown turn": {
    admission: "closing",
    turns: [{ status: "outcome_unknown" }],
  },
  "a stopped session's unknown turn": {
    admission: "stopped",
    turns: [{ status: "outcome_unknown" }],
  },
  "an execution not yet confirmed": {
    executionId: "execution-a2",
    turns: [{ status: "outcome_unknown" }],
  },
  "a pod with no execution": {
    podId: "pod-a2",
    turns: [{ status: "outcome_unknown" }],
  },
  "pins the release no longer runs": {
    pinBroken: true,
    turns: [{ status: "outcome_unknown" }],
  },
  "a completed turn": { turns: [{ status: "completed", ran: true }] },
  "a cancelled turn": { turns: [{ status: "cancelled" }] },
  "an unknown turn, then a failed one": {
    turns: [{ status: "outcome_unknown" }, { status: "failed", ran: true }],
  },
  // Rows with every column the outbox fills.
  "a person's completed turn, its sources and what it said": {
    admission: "active",
    person: { locale: "ja", slackUserId: "U0A2ASKER" },
    turns: [
      {
        status: "completed",
        ran: true,
        byPerson: true,
        sources: {
          direct: [{ team_id: "T0A2", channel_id: "C0A2", ts: "700.000001" }],
          inherited: [],
        },
        events: [
          {
            type: "assistant",
            payload: { text: "an earlier attempt's" },
            earlierAttempt: true,
          },
          { type: "assistant", payload: { text: "looking" } },
          { type: "tool_use", payload: { name: "Read" } },
          {
            type: "assistant",
            payload: { text: "a subagent's", parent_tool_use_id: "toolu_a2" },
          },
          { type: "assistant", payload: { text: "done" } },
          { type: "result", payload: { subtype: "success" } },
          {
            type: "assistant",
            payload: { text: "after the turn" },
            neutral: { after_turn: true },
          },
        ],
      },
    ],
  },
  "a release that fixes its language": {
    admission: "active",
    person: { locale: "ja", slackUserId: "U0A2FIXED" },
    releaseLanguage: "ko",
    turns: [{ status: "completed", ran: true, byPerson: true }],
  },
  "a budget refused twice": {
    admission: "active",
    turns: [
      {
        status: "failed",
        ran: true,
        events: [
          {
            type: "error",
            payload: {
              code: BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
              budget_owner: "team",
            },
          },
        ],
      },
      {
        status: "failed",
        ran: true,
        events: [
          {
            type: "error",
            payload: {
              code: BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
              budget_owner: "user",
            },
          },
        ],
      },
    ],
  },
  "the session's own limit": {
    admission: "active",
    turns: [
      {
        status: "failed",
        ran: true,
        events: [
          {
            type: "error",
            payload: {
              code: BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
              session_limit: "spend",
            },
          },
        ],
      },
    ],
  },
  "a later turn by another person keeps the starter's language": {
    admission: "active",
    person: { locale: "ja", slackUserId: "U0A2STARTER" },
    other: { locale: "en", slackUserId: "U0A2LATER" },
    turns: [
      { status: "completed", ran: true, byPerson: true },
      { status: "completed", ran: true, byOther: true },
    ],
  },
};

const WORKSPACE = "00000000-0000-4000-8000-0000000000a2";
// When turn `sequence` of thread `thread` was asked, in ms after the
// fixture's clock: threads interleave, so a thread's later turn can come
// before another thread's first (thread 1's turn 2 before thread 3's turn 1),
// and no two turns share a time.
const askedAt = (thread: number, sequence: number) =>
  7 * thread + 10 * sequence;

describe("the ended turns a thread is owed, and the start_fresh they offer", () => {
  let client: PGlite;
  let db: Database;
  const sessionOf = new Map<string, string>();
  const linkOf = new Map<string, string>();
  const agentId = randomUUID();
  const appRow = randomUUID();
  const installationId = randomUUID();
  let owed: Record<string, unknown[]>;
  // Each row's scene and turn, in the order the store gave them.
  let given: unknown[];

  beforeAll(async () => {
    client = await migratedPGlite();
    // Only the rows the outbox reads; their foreign keys are not under test.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    await db.execute(sql`
      INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
        client_id, redirect_url)
      VALUES (${appRow}::uuid, ${WORKSPACE}::uuid, 'agent', ${agentId}::uuid,
        'created', 'A0A2ROWS', '1.a2rows',
        'https://example.invalid/slack/callback')`);
    await db.execute(sql`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      VALUES (${installationId}::uuid, ${WORKSPACE}::uuid, 'A0A2ROWS', 'T0A2')`);
    let thread = 0;
    // One clock for the fixture: a turn's time is this plus its offset.
    const base = Date.now();
    for (const [name, scene] of Object.entries(SCENES)) {
      const sessionId = randomUUID();
      sessionOf.set(name, sessionId);
      const releaseId = scene.releaseLanguage
        ? `rel-${sessionId}`
        : `rel-${agentId}`;
      if (scene.releaseLanguage) {
        await db.execute(sql`
          INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
            connection_id, runtime_config_snapshot, effective_tools,
            runtime_spec, spec_source, spec_source_digest, spec_digest)
          VALUES (${releaseId}, ${agentId}::uuid, gen_random_uuid(), 'a2',
            'a2', ${JSON.stringify({ language: scene.releaseLanguage })}::jsonb,
            '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 'a2', 'a2')`);
      }
      await db.insert(sessions).values({
        id: sessionId,
        ownerId: WORKSPACE,
        workspaceId: WORKSPACE,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        agentReleaseId: releaseId,
        admissionState: scene.admission ?? "recovery_required",
        status: "failed",
        checkpointRevision: scene.checkpoint?.revision ?? null,
        contextResetCheckpointRevision: scene.reset?.revision ?? null,
        contextResetTurnSequence: scene.reset?.after ?? null,
        executionRevokedAt: scene.revoked ? new Date() : null,
        executionRevokedReason: scene.revoked ? "agent_archived" : null,
        sourceDeletedAt: scene.sourceDeleted ? new Date() : null,
        workspaceReclaimId: scene.reclaiming ? "reclaim-a2" : null,
        executionId: scene.executionId ?? null,
        podId: scene.podId ?? null,
        ...sessionPinColumns(),
        ...(scene.pinBroken ? { model: "a2-another-model" } : {}),
      });
      const personId = scene.person ? randomUUID() : null;
      if (scene.person) {
        await db.execute(sql`
          INSERT INTO users (id, email, display_name, locale)
          VALUES (${personId}::uuid, ${`${personId}@example.invalid`},
            'A2 person', ${scene.person.locale})`);
        await db.execute(sql`
          INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
            external_tenant, external_user_id, verified_via, verified_at)
          VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, ${personId}::uuid,
            'slack', 'T0A2', ${scene.person.slackUserId}, 'slack_oidc', now())`);
        // Their account in another Slack team, and one revoked in this one:
        // neither is the requester here.
        await db.execute(sql`
          INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
            external_tenant, external_user_id, verified_via, verified_at,
            status, revoked_reason, revoked_at)
          VALUES
            (gen_random_uuid(), ${WORKSPACE}::uuid, ${personId}::uuid,
              'slack', 'T0A2OTHER', ${`${scene.person.slackUserId}ELSEWHERE`},
              'slack_oidc', now(), 'active', NULL, NULL),
            (gen_random_uuid(), ${WORKSPACE}::uuid, ${personId}::uuid,
              'slack', 'T0A2', ${`${scene.person.slackUserId}REVOKED`},
              'slack_oidc', now(), 'revoked', 'unlinked', now())`);
      }
      const otherId = scene.other ? randomUUID() : null;
      if (scene.other) {
        await db.execute(sql`
          INSERT INTO users (id, email, display_name, locale)
          VALUES (${otherId}::uuid, ${`${otherId}@example.invalid`},
            'A2 other', ${scene.other.locale})`);
        await db.execute(sql`
          INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
            external_tenant, external_user_id, verified_via, verified_at)
          VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, ${otherId}::uuid,
            'slack', 'T0A2', ${scene.other.slackUserId}, 'slack_oidc', now())`);
      }
      thread += 1;
      const ts = `700.${String(thread).padStart(6, "0")}`;
      const linkId = randomUUID();
      linkOf.set(name, linkId);
      // The thread first: a turn before the link is not its thread's.
      await db.execute(sql`
        INSERT INTO session_links (id, workspace_id, owner_id, session_id,
          installation_id, surface_binding_id, surface_ref, channel_id,
          thread_id, opened_by_ts, agent_id, release_id, created_at)
        VALUES (${linkId}::uuid, ${WORKSPACE}::uuid, ${WORKSPACE},
          ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
          ${`C0A2:${ts}`}, 'C0A2', ${ts}, ${ts}, ${agentId}::uuid,
          ${`rel-${agentId}`}, now() - interval '1 hour')`);
      let sequence = 0;
      for (const turn of scene.turns) {
        sequence += 1;
        const attemptId = turn.events ? `attempt-${sequence}` : null;
        const [row] = rowsOf<{ id: string }>(
          await db.execute(sql`
            INSERT INTO turns (session_id, sequence, message, status,
              delivery_started_at, terminal_reason, ended_at, attempt_id,
              actor_id, sources, created_at)
            VALUES (${sessionId}::uuid, ${sequence}, ${`turn ${sequence}`},
              ${turn.status}, ${turn.ran ? new Date() : null},
              ${turn.terminalReason ?? null}, now(), ${attemptId},
              ${turn.byPerson ? personId : turn.byOther ? otherId : null}::uuid,
              ${turn.sources ? JSON.stringify(turn.sources) : null}::jsonb,
              ${new Date(base + askedAt(thread, sequence)).toISOString()}::timestamptz)
            RETURNING id::text AS id`),
        );
        let said = 0;
        for (const event of turn.events ?? []) {
          said += 1;
          await db.execute(sql`
            INSERT INTO events (session_id, type, payload, neutral, turn_id,
              attempt_id, source_sequence)
            VALUES (${sessionId}::uuid, ${event.type},
              ${JSON.stringify(event.payload)}::jsonb,
              ${event.neutral ? JSON.stringify(event.neutral) : null}::jsonb,
              ${row?.id}::bigint,
              ${event.earlierAttempt ? `${attemptId}-earlier` : attemptId},
              ${said})`);
        }
        if (scene.checkpoint?.covers === sequence) {
          await db.execute(sql`
            INSERT INTO checkpoints (session_id, revision, manifest_ref,
              manifest_sha256, turn_id)
            VALUES (${sessionId}::uuid, ${scene.checkpoint.revision},
              'checkpoints/a2', ${"0".repeat(64)}, ${row?.id}::bigint)`);
        }
      }
      if (
        scene.checkpoint !== undefined &&
        scene.checkpoint.covers === undefined
      ) {
        await db.execute(sql`
          INSERT INTO checkpoints (session_id, revision, manifest_ref,
            manifest_sha256)
          VALUES (${sessionId}::uuid, ${scene.checkpoint.revision},
            'checkpoints/a2', ${"0".repeat(64)})`);
      }
    }
    const rows = await createPostgresSlackOutboxStore(db).unansweredTurns(100);
    owed = {};
    for (const [name, sessionId] of sessionOf) {
      owed[name] = rows.filter((row) => row.sessionId === sessionId);
    }
    given = rows.map((row) => [
      [...sessionOf].find(([, id]) => id === row.sessionId)?.[0],
      row.turnId,
    ]);
  }, 60_000);

  afterAll(() => client.close());

  const offered = (name: string) =>
    (owed[name] as { startFreshOffered?: boolean }[]).map(
      (row) => row.startFreshOffered,
    );

  test("an unknown turn offers start_fresh where no checkpoint holds context to lose", () => {
    expect(
      Object.fromEntries(
        Object.keys(SCENES).map((name) => [name, offered(name)]),
      ),
    ).toEqual({
      "no checkpoint": [true],
      "a committed checkpoint": [false],
      "checkpoint retired by start_fresh, nothing ran since": [true],
      "checkpoint retired, a turn ran since": [false, false],
      "checkpoint retired, a turn since lost its worker": [false, true],
      "checkpoint retired, it covers a turn after the reset": [false],
      "execution revoked": [false],
      "source deleted": [false],
      "closed session": [],
      "a failed turn": [false],
      "a workspace being reclaimed": [true],
      "an active session's unknown turn": [true],
      "a paused session's unknown turn": [true],
      "a closing session's unknown turn": [],
      "a stopped session's unknown turn": [true],
      // A message is refused until the worker is seen gone: told after that.
      "an execution not yet confirmed": [],
      "a pod with no execution": [true],
      "pins the release no longer runs": [true],
      "a completed turn": [false],
      "a cancelled turn": [],
      "an unknown turn, then a failed one": [true, false],
      "a person's completed turn, its sources and what it said": [false],
      "a later turn by another person keeps the starter's language": [
        false,
        false,
      ],
      "a release that fixes its language": [false],
      "a budget refused twice": [false, false],
      "the session's own limit": [false],
    });
  });

  test("for an unknown turn of a session waiting on a recovery decision, the offer is startFreshAvailable's answer", async () => {
    let compared = 0;
    for (const [name, scene] of Object.entries(SCENES)) {
      if (
        (scene.admission ?? "recovery_required") !== "recovery_required" ||
        scene.turns.at(-1)?.status !== "outcome_unknown" ||
        scene.reclaiming === true ||
        scene.executionId !== undefined ||
        scene.podId !== undefined ||
        scene.pinBroken === true
      ) {
        continue;
      }
      const unknown = (
        owed[name] as { turnId: number; startFreshOffered?: unknown }[]
      ).find((row) => row.turnId === scene.turns.length);
      expect({ name, offered: typeof unknown?.startFreshOffered }).toEqual({
        name,
        offered: "boolean",
      });
      const available = await startFreshAvailable(
        db,
        sessionOf.get(name) as string,
      );
      expect({ name, offered: unknown?.startFreshOffered }).toEqual({
        name,
        offered: available,
      });
      compared += 1;
    }
    expect(compared).toBe(8);
  });

  test("a workspace being reclaimed keeps the offer, which the plan refuses", async () => {
    expect(offered("a workspace being reclaimed")).toEqual([true]);
    expect(
      await startFreshAvailable(
        db,
        sessionOf.get("a workspace being reclaimed") as string,
      ),
    ).toBe(false);
  });

  test("scene by scene, the offer on each owed turn and whether a start_fresh decision would be taken", async () => {
    const table: Record<string, { offered: unknown[]; plan: boolean }> = {};
    for (const [name, sessionId] of sessionOf) {
      table[name] = {
        offered: (
          owed[name] as { turnId: number; startFreshOffered?: boolean }[]
        ).map((row) => [row.turnId, row.startFreshOffered]),
        plan: await startFreshAvailable(db, sessionId),
      };
    }
    // Each pair is an owed turn and its offer. The plan is startFreshAvailable,
    // what the session detail shows and a start_fresh decision would take.
    expect(table).toEqual({
      "no checkpoint": { offered: [[1, true]], plan: true },
      "a committed checkpoint": { offered: [[1, false]], plan: false },
      "checkpoint retired by start_fresh, nothing ran since": {
        offered: [[2, true]],
        plan: true,
      },
      "checkpoint retired, a turn ran since": {
        offered: [
          [2, false],
          [3, false],
        ],
        plan: false,
      },
      "checkpoint retired, a turn since lost its worker": {
        offered: [
          [2, false],
          [3, true],
        ],
        plan: true,
      },
      "checkpoint retired, it covers a turn after the reset": {
        offered: [[2, false]],
        plan: false,
      },
      "execution revoked": { offered: [[1, false]], plan: false },
      "source deleted": { offered: [[1, false]], plan: false },
      // A session's end is all its thread hears of the turn it cut.
      "closed session": { offered: [], plan: false },
      // Nothing unknown is left: the plan reruns nothing, the offer is none.
      "a failed turn": { offered: [[1, false]], plan: true },
      // The plan refuses where the offer does not look.
      "a workspace being reclaimed": { offered: [[1, true]], plan: false },
      "an active session's unknown turn": { offered: [[1, true]], plan: false },
      "a paused session's unknown turn": { offered: [[1, true]], plan: false },
      "a closing session's unknown turn": { offered: [], plan: false },
      "a stopped session's unknown turn": { offered: [[1, true]], plan: true },
      "an execution not yet confirmed": { offered: [], plan: false },
      "a pod with no execution": { offered: [[1, true]], plan: false },
      "pins the release no longer runs": { offered: [[1, true]], plan: false },
      "a completed turn": { offered: [[1, false]], plan: true },
      // A cancelled turn is owed nothing.
      "a cancelled turn": { offered: [], plan: true },
      // The offer is each turn's; the plan, the session's.
      "an unknown turn, then a failed one": {
        offered: [
          [1, true],
          [2, false],
        ],
        plan: true,
      },
      "a person's completed turn, its sources and what it said": {
        offered: [[1, false]],
        plan: false,
      },
      "a later turn by another person keeps the starter's language": {
        offered: [
          [1, false],
          [2, false],
        ],
        plan: false,
      },
      "a release that fixes its language": {
        offered: [[1, false]],
        plan: false,
      },
      "a budget refused twice": {
        offered: [
          [1, false],
          [2, false],
        ],
        plan: false,
      },
      "the session's own limit": { offered: [[1, false]], plan: false },
    });
  });

  test("the rows come oldest turn first, across threads and within one", () => {
    expect(given.length).toBeGreaterThan(20);
    expect(given).toEqual(
      Object.entries(owed)
        .flatMap(([name, list], scene) =>
          (list as { turnId: number }[]).map((row) => ({
            name,
            turnId: row.turnId,
            at: askedAt(scene + 1, row.turnId),
          })),
        )
        .sort((a, b) => a.at - b.at)
        .map(({ name, turnId }) => [name, turnId]),
    );
  });

  test("a row says where its thread is, who asked in which language, and what the turn's last attempt said", () => {
    const name = "a person's completed turn, its sources and what it said";
    const ts = `700.${String([...sessionOf.keys()].indexOf(name) + 1).padStart(6, "0")}`;
    expect(owed[name]).toEqual([
      {
        sessionLinkId: linkOf.get(name),
        sessionId: sessionOf.get(name),
        workspaceId: WORKSPACE,
        agentId,
        slackAppId: appRow,
        installationId,
        channelId: "C0A2",
        threadTs: ts,
        turnId: 1,
        sources: SCENES[name]?.turns[0]?.sources,
        terminalReason: null,
        endsWait: false,
        sessionPaused: false,
        startFreshOffered: false,
        requesterSlackUserId: "U0A2ASKER",
        locale: "ja",
        budgetRefusal: null,
        budgetZeroReader: null,
        budgetTellable: false,
        sessionLimit: null,
        state: "completed",
        events: [
          { type: "assistant", payload: { text: "looking" } },
          { type: "tool_use", payload: { name: "Read" } },
          { type: "assistant", payload: { text: "done" } },
        ],
      },
    ]);
  });

  test("the agent's fixed language, the thread starter's language, a lost worker, a pause and each refusal reach their rows", () => {
    expect(
      owed["checkpoint retired, a turn since lost its worker"],
    ).toMatchObject([
      { terminalReason: WORKER_OWNERSHIP_LOST_REASON, sessionPaused: false },
      { terminalReason: null },
    ]);
    expect(owed["a paused session's unknown turn"]).toMatchObject([
      { sessionPaused: true },
    ]);
    expect(owed["a release that fixes its language"]).toMatchObject([
      { requesterSlackUserId: "U0A2FIXED", locale: "ko" },
    ]);
    expect(
      owed["a later turn by another person keeps the starter's language"],
    ).toMatchObject([
      { requesterSlackUserId: "U0A2STARTER", locale: "ja" },
      { requesterSlackUserId: "U0A2LATER", locale: "ja" },
    ]);
    expect(owed["a budget refused twice"]).toMatchObject([
      { state: "failed", budgetRefusal: { first: true, owner: "team" } },
      { state: "failed", budgetRefusal: { first: false, owner: "user" } },
    ]);
    expect(owed["the session's own limit"]).toMatchObject([
      { state: "failed", budgetRefusal: null, sessionLimit: "spend" },
    ]);
    expect(owed["no checkpoint"]).toMatchObject([
      { state: "failed", requesterSlackUserId: null, locale: null, events: [] },
    ]);
  });
});
