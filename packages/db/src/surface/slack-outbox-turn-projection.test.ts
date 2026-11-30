import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { WORKER_OWNERSHIP_LOST_REASON } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions } from "../schema.ts";
import { startFreshAvailable } from "../sessions/recovery-control.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// What the outbox reads of the work behind a thread: each ended turn it owes
// an answer, with its state and whether the answer offers a start_fresh.
// That offer is the revoke, source and checkpoint checks of
// recovery-control's startFreshPlan, spelled in SQL for an unknown turn. The
// plan refuses more (a workspace being reclaimed, a live execution, pins),
// which the offer does not read, so the two agree for an unknown turn of a
// session waiting on a recovery decision only where none of those holds.
// The rows are main's, from before these reads moved behind Kiel's
// projections.

const GOLDEN = join(
  import.meta.dir,
  "../../../../tests/fixtures/golden/db/a2-outbox-rows.json",
);

type TurnSeed = {
  status: "completed" | "failed" | "outcome_unknown" | "cancelled";
  ran?: boolean;
  terminalReason?: string;
};

type Scene = {
  admission?: "recovery_required" | "closed" | "active";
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
};

const WORKSPACE = "00000000-0000-4000-8000-0000000000a2";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

describe("the ended turns a thread is owed, and the start_fresh they offer", () => {
  let client: PGlite;
  let db: Database;
  const sessionOf = new Map<string, string>();
  let owed: Record<string, unknown[]>;

  beforeAll(async () => {
    client = await migratedPGlite();
    // Only the rows the outbox reads; their foreign keys are not under test.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    const agentId = randomUUID();
    const appRow = randomUUID();
    const installationId = randomUUID();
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
        admissionState: scene.admission ?? "recovery_required",
        status: "failed",
        checkpointRevision: scene.checkpoint?.revision ?? null,
        contextResetCheckpointRevision: scene.reset?.revision ?? null,
        contextResetTurnSequence: scene.reset?.after ?? null,
        executionRevokedAt: scene.revoked ? new Date() : null,
        executionRevokedReason: scene.revoked ? "agent_archived" : null,
        sourceDeletedAt: scene.sourceDeleted ? new Date() : null,
        workspaceReclaimId: scene.reclaiming ? "reclaim-a2" : null,
        ...sessionPinColumns(),
      });
      thread += 1;
      const ts = `700.${String(thread).padStart(6, "0")}`;
      // The thread first: a turn before the link is not its thread's.
      await db.execute(sql`
        INSERT INTO session_links (id, workspace_id, owner_id, session_id,
          installation_id, surface_binding_id, surface_ref, channel_id,
          thread_id, opened_by_ts, agent_id, release_id, created_at)
        VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, ${WORKSPACE},
          ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
          ${`C0A2:${ts}`}, 'C0A2', ${ts}, ${ts}, ${agentId}::uuid,
          ${`rel-${agentId}`}, now() - interval '1 hour')`);
      let sequence = 0;
      for (const turn of scene.turns) {
        sequence += 1;
        const [row] = rowsOf<{ id: string }>(
          await db.execute(sql`
            INSERT INTO turns (session_id, sequence, message, status,
              delivery_started_at, terminal_reason, ended_at)
            VALUES (${sessionId}::uuid, ${sequence}, ${`turn ${sequence}`},
              ${turn.status}, ${turn.ran ? new Date() : null},
              ${turn.terminalReason ?? null}, now())
            RETURNING id::text AS id`),
        );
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
      "closed session": [false],
      "a failed turn": [false],
      "a workspace being reclaimed": [true],
    });
  });

  test("for an unknown turn of a session waiting on a recovery decision, the offer is startFreshAvailable's answer", async () => {
    let compared = 0;
    for (const [name, scene] of Object.entries(SCENES)) {
      if (
        (scene.admission ?? "recovery_required") !== "recovery_required" ||
        scene.turns.at(-1)?.status !== "outcome_unknown" ||
        scene.reclaiming === true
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

  test("the rows main owed, column by column (golden)", async () => {
    const names: Record<string, string> = {};
    for (const [name, id] of sessionOf) names[id] = `<session: ${name}>`;
    let made = 0;
    const text = JSON.stringify(owed).replace(UUID, (found) => {
      names[found] ??= `<id ${++made}>`;
      return names[found] as string;
    });
    const normalized = JSON.parse(text, (key, value) =>
      key === "turnRowId" || key === "attemptId" ? "<kept>" : value,
    );
    expect(normalized).toEqual(await Bun.file(GOLDEN).json());
  });
});
