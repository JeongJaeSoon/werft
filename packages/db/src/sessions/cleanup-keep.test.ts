import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { forgetUnansweredInputs } from "../conversations/conversation-turn-queue.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, turns } from "../schema.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { lastUsedAt } from "./cleanup-clock.ts";
import { cleanupKeepOf } from "./cleanup-keep.ts";
import { type CleanupFacts, cleanupVerdict } from "./cleanup-verdict.ts";
import { closeWithoutSurface } from "./close-participation.ts";

const DAY = 86_400_000;

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const keepOf = (sessionId: string) =>
  cleanupKeepOf(db, sessionId, slackSessionCloseParticipation);

/** Rows the keep reads, without the rows their foreign keys name. */
async function withoutForeignKeys(write: () => Promise<unknown>) {
  await client.exec("SET session_replication_role = replica");
  try {
    await write();
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
}

/** A session whose one turn completed 40 days ago, and nothing since. */
async function idleSession(): Promise<{ sessionId: string; turnId: number }> {
  const { sessionId } = await newPartitionedSession(db, `keep-${randomUUID()}`);
  const usedAt = new Date(Date.now() - 40 * DAY);
  await db
    .update(sessions)
    .set({ createdAt: new Date(usedAt.getTime() - DAY), lastTurnAt: usedAt })
    .where(eq(sessions.id, sessionId));
  const [turn] = await db
    .update(turns)
    .set({
      status: "completed",
      createdAt: usedAt,
      startedAt: usedAt,
      endedAt: usedAt,
    })
    .where(eq(turns.sessionId, sessionId))
    .returning({ id: turns.id });
  if (!turn) throw new Error("no turn");
  return { sessionId, turnId: turn.id };
}

async function pendingRequest(
  sessionId: string,
  turnId: number,
  expiresAt: Date,
): Promise<string> {
  const requestId = `req-${randomUUID()}`;
  await db.execute(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
      kind, payload, input_hash, expires_at)
    VALUES (${requestId}, ${sessionId}::uuid, ${turnId}, ${randomUUID()},
      'question', '{}'::jsonb, ${randomUUID()}, ${expiresAt})`);
  return requestId;
}

async function pushRequest(sessionId: string): Promise<string> {
  const id = randomUUID();
  await withoutForeignKeys(() =>
    db.execute(sql`
      INSERT INTO push_requests (id, owner_id, session_id, repository_id,
        checkpoint_revision, git_commit, target_branch, requested_by,
        request_receipt_id)
      VALUES (${id}::uuid, ${randomUUID()}, ${sessionId}::uuid, 'sample-app',
        1, ${randomBytes(20).toString("hex")}, ${`agent/${sessionId}`},
        '{}'::jsonb, ${randomUUID()}::uuid)`),
  );
  return id;
}

/**
 * A Slack thread of the session (its link closed) whose topic holds an
 * ended try that kept its input unanswered until `keptUntil`.
 */
async function unansweredInput(sessionId: string, keptUntil: Date) {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const installationId = randomUUID();
  const channelId = `C0${randomUUID().slice(0, 8).toUpperCase()}`;
  const threadTs = "900.000001";
  await withoutForeignKeys(async () => {
    await db.execute(sql`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      VALUES (${installationId}::uuid, ${workspaceId}::uuid, 'A0KEEP',
        'T0KEEP')`);
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_at, closed_at,
        closed_reason)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, ${workspaceId},
        ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
        ${`${channelId}:${threadTs}`}, ${channelId}, ${threadTs}, ${threadTs},
        ${agentId}::uuid, 'rel-keep', now() - interval '45 days',
        now() - interval '39 days', 'completed')`);
    const topicId = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_topics (id, workspace_id, agent_id,
        conversation_id, conversation_kind, slack_team_id, slack_channel_id,
        slack_thread_ts)
      VALUES (${topicId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
        ${randomUUID()}::uuid, 'channel', 'T0KEEP', ${channelId},
        ${threadTs})`);
    const endedAt = new Date(keptUntil.getTime() - 7 * DAY);
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
        topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext,
        input_kept_until, input_unanswered_at, outcome, ended_at)
      VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, 1,
        ${topicId}::uuid, 'ended', ${endedAt}, 0, ${randomBytes(12)},
        ${randomBytes(32)}, ${keptUntil}, ${endedAt},
        '{"kind":"not_taken"}'::jsonb, ${endedAt})`);
  });
}

describe("what keeps a session from the cleanup", () => {
  test("an idle session nothing keeps reads none, and no session reads null", async () => {
    const { sessionId } = await idleSession();
    expect(await keepOf(sessionId)).toBe("none");
    expect(await keepOf(randomUUID())).toBeNull();
  });

  test("a session waiting on a person's answer is never told: an open request keeps it until it expires", async () => {
    const { sessionId, turnId } = await idleSession();
    const requestId = await pendingRequest(
      sessionId,
      turnId,
      new Date(Date.now() + DAY),
    );
    expect(await keepOf(sessionId)).toBe("person");
    await db.execute(sql`
      UPDATE pending_requests SET expires_at = now() - interval '1 second'
      WHERE request_id = ${requestId}`);
    expect(await keepOf(sessionId)).toBe("none");
    await db.execute(sql`
      UPDATE pending_requests SET expires_at = now() + interval '1 day',
        resolved_at = now()
      WHERE request_id = ${requestId}`);
    expect(await keepOf(sessionId)).toBe("none");
  });

  test("a push request waiting on a decision keeps its session, a decided one does not", async () => {
    const { sessionId } = await idleSession();
    const id = await pushRequest(sessionId);
    expect(await keepOf(sessionId)).toBe("person");
    await withoutForeignKeys(() =>
      db.execute(sql`
        UPDATE push_requests SET state = 'rejected', decided_at = now(),
          decided_by = '{}'::jsonb, decision_receipt_id = gen_random_uuid()
        WHERE id = ${id}::uuid`),
    );
    expect(await keepOf(sessionId)).toBe("none");
  });

  test("work running for it keeps it: a turn queued or running, a launch holding its slot, an admission settling", async () => {
    const { sessionId } = await idleSession();
    for (const status of ["queued", "running"] as const) {
      await db
        .update(turns)
        .set({ status })
        .where(eq(turns.sessionId, sessionId));
      expect(await keepOf(sessionId)).toBe("running");
    }
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, sessionId));

    const executionId = `exec-${randomUUID()}`;
    await db.execute(sql`
      INSERT INTO worker_launches (execution_id, generation, session_id,
        backend)
      VALUES (${executionId}, 1, ${sessionId}::uuid, 'local-docker')`);
    expect(await keepOf(sessionId)).toBe("running");
    await db.execute(sql`
      UPDATE worker_launches SET slot_released_at = now()
      WHERE execution_id = ${executionId}`);
    // The execution stays named on the session once its slot is given back.
    await db
      .update(sessions)
      .set({ executionId })
      .where(eq(sessions.id, sessionId));
    expect(await keepOf(sessionId)).toBe("none");

    for (const admissionState of [
      "pausing",
      "stopping",
      "resuming",
      "closing",
    ] as const) {
      await db
        .update(sessions)
        .set({ admissionState })
        .where(eq(sessions.id, sessionId));
      expect(await keepOf(sessionId)).toBe("running");
    }
    for (const admissionState of [
      "active",
      "paused",
      "stopped",
      "closed",
    ] as const) {
      await db
        .update(sessions)
        .set({ admissionState })
        .where(eq(sessions.id, sessionId));
      expect(await keepOf(sessionId)).toBe("none");
    }
  });

  test("a session waiting on a recovery decision is kept", async () => {
    const { sessionId } = await idleSession();
    await db
      .update(sessions)
      .set({ admissionState: "recovery_required" })
      .where(eq(sessions.id, sessionId));
    expect(await keepOf(sessionId)).toBe("recovery");
  });

  test("an unanswered input past its days but not yet let go still holds its session", async () => {
    const { sessionId } = await idleSession();
    await unansweredInput(sessionId, new Date(Date.now() - DAY));
    expect(await keepOf(sessionId)).toBe("unanswered_input");
    expect(await cleanupKeepOf(db, sessionId, closeWithoutSurface)).toBe(
      "none",
    );
    expect(await forgetUnansweredInputs(db, new Date(), 10)).toBe(1);
    expect(await keepOf(sessionId)).toBe("none");
  });

  test("a session whose thread holds an unanswered input still kept is neither told nor deleted; once that input's pass let it go, the session is judged on its clock alone", async () => {
    const { sessionId } = await idleSession();
    await unansweredInput(sessionId, new Date(Date.now() + DAY));
    const period = 30 * DAY;
    const facts = async (
      state: CleanupFacts["state"],
    ): Promise<CleanupFacts> => {
      const used = await lastUsedAt(
        db,
        sessionId,
        slackSessionCloseParticipation,
        "any",
      );
      const idle = Date.now() - (used?.getTime() ?? Date.now());
      return {
        on: true,
        state,
        noticeDue: idle >= period - 7 * DAY,
        deleteDue: idle >= period,
        usedSinceNotice: false,
        noticeSettled: true,
        deleteAfterPassed: true,
        keep: (await keepOf(sessionId)) ?? "none",
      };
    };
    expect(cleanupVerdict(await facts("none"))).toBe("wait");
    expect(cleanupVerdict(await facts("notified"))).toBe("wait");
    expect(
      await forgetUnansweredInputs(db, new Date(Date.now() + 2 * DAY), 10),
    ).toBe(1);
    expect(cleanupVerdict(await facts("none"))).toBe("notify");
    expect(cleanupVerdict(await facts("notified"))).toBe("delete");
  });
});
