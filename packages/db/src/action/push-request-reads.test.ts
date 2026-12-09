import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  pushDeciderKind,
  pushIntentActorOf,
  pushRequesterOf,
  pushRequestWaiting,
} from "./push-request-reads.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // The session and receipts a request names are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

async function request(input: {
  requestedBy: unknown;
  decidedBy?: unknown;
}): Promise<{ id: string; sessionId: string }> {
  const id = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const decided = input.decidedBy !== undefined;
  await client.query(
    `INSERT INTO push_requests (id, owner_id, session_id, repository_id, checkpoint_revision, git_commit, target_branch, state, requested_by, request_receipt_id, decided_by, decided_at, decision_receipt_id)
     VALUES ($1, 'owner', $2, 'repo', 0, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      sessionId,
      "a".repeat(40),
      `agent/${sessionId}`,
      decided ? "rejected" : "requested",
      JSON.stringify(input.requestedBy),
      crypto.randomUUID(),
      decided ? JSON.stringify(input.decidedBy) : null,
      decided ? new Date().toISOString() : null,
      decided ? crypto.randomUUID() : null,
    ],
  );
  return { id, sessionId };
}

describe("pushDeciderKind", () => {
  test("reads the kind of the principal that decided the request", async () => {
    const slack = await request({
      requestedBy: { actor_user_id: crypto.randomUUID() },
      decidedBy: { principal: { kind: "installation", id: "I1" } },
    });
    const web = await request({
      requestedBy: { actor_user_id: crypto.randomUUID() },
      decidedBy: { principal: { kind: "user", id: "U1" } },
    });
    expect(await pushDeciderKind(db, slack.id)).toBe("installation");
    expect(await pushDeciderKind(db, web.id)).toBe("user");
  });

  test("finds a request named in upper case", async () => {
    const slack = await request({
      requestedBy: { actor_user_id: crypto.randomUUID() },
      decidedBy: { principal: { kind: "installation", id: "I1" } },
    });
    expect(await pushDeciderKind(db, slack.id.toUpperCase())).toBe(
      "installation",
    );
  });

  test("is null for an undecided request, a decision with no principal, and no request", async () => {
    const open = await request({
      requestedBy: { actor_user_id: crypto.randomUUID() },
    });
    const bare = await request({
      requestedBy: { actor_user_id: crypto.randomUUID() },
      decidedBy: { reason: "policy" },
    });
    expect(await pushDeciderKind(db, open.id)).toBeNull();
    expect(await pushDeciderKind(db, bare.id)).toBeNull();
    expect(await pushDeciderKind(db, crypto.randomUUID())).toBeNull();
  });
});

describe("pushRequesterOf", () => {
  test("is the actor requested_by names for a request no intent made", async () => {
    const actor = crypto.randomUUID();
    const { id, sessionId } = await request({
      requestedBy: { actor_user_id: actor },
    });
    const [row] = rowsOf<{ requester: string | null }>(
      await db.execute(
        sql`SELECT ${pushRequesterOf(sql`${sessionId}::uuid`, sql`${id}::text`)} AS requester`,
      ),
    );
    expect(row?.requester).toBe(actor);
  });

  test("is null for a request of another session", async () => {
    const { id } = await request({
      requestedBy: { actor_user_id: crypto.randomUUID() },
    });
    const [row] = rowsOf<{ requester: string | null }>(
      await db.execute(
        sql`SELECT ${pushRequesterOf(sql`${crypto.randomUUID()}::uuid`, sql`${id}::text`)} AS requester`,
      ),
    );
    expect(row?.requester).toBeNull();
  });
});

describe("pushIntentActorOf", () => {
  test("is the sender of the intent's turn in its own session, and null from another session", async () => {
    const actor = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const intentId = crypto.randomUUID();
    const {
      rows: [turn],
    } = await client.query<{ id: number }>(
      `INSERT INTO turns (session_id, sequence, message, status, actor_id)
       VALUES ($1, 1, 'push it', 'completed', $2) RETURNING id`,
      [sessionId, actor],
    );
    await client.query(
      `INSERT INTO push_intents (id, owner_id, session_id, turn_id, attempt_id, repository_id, target_branch, actor)
       VALUES ($1, 'owner', $2, $3, 'attempt', 'repo', $4, '{}'::jsonb)`,
      [intentId, sessionId, turn?.id, `agent/${sessionId}`],
    );
    const actorOf = async (asked: string) => {
      const [row] = rowsOf<{ actor: string | null }>(
        await db.execute(
          sql`SELECT ${pushIntentActorOf(sql`${asked}::uuid`, sql`${intentId}::text`)} AS actor`,
        ),
      );
      return row?.actor;
    };
    expect(await actorOf(sessionId)).toBe(actor);
    expect(await actorOf(crypto.randomUUID())).toBeNull();
  });
});

describe("pushRequestWaiting", () => {
  const waits = async (id: string, sessionId: string) => {
    const [row] = rowsOf<{ waits: boolean }>(
      await db.execute(
        sql`SELECT EXISTS (${pushRequestWaiting(sql`${id}::text`, sql`${sessionId}::uuid`)}) AS waits`,
      ),
    );
    return row?.waits;
  };

  test("holds while the request is requested, in its own session", async () => {
    const open = await request({
      requestedBy: { actor_user_id: crypto.randomUUID() },
    });
    expect(await waits(open.id, open.sessionId)).toBe(true);
    expect(await waits(open.id, crypto.randomUUID())).toBe(false);
  });

  test("ends once the request is decided", async () => {
    const decided = await request({
      requestedBy: { actor_user_id: crypto.randomUUID() },
      decidedBy: { principal: { kind: "user", id: "U1" } },
    });
    expect(await waits(decided.id, decided.sessionId)).toBe(false);
  });
});
