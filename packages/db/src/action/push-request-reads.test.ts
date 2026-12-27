import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { askedPush, pushNotMade, requestedPush } from "../testing/waits.ts";
import {
  pushCardOf,
  pushIntentActorOf,
  pushRequesterOf,
  pushRequestWaiting,
  sessionPushOf,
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

describe("pushCardOf", () => {
  const cardOf = ({ id, sessionId }: { id: string; sessionId: string }) =>
    pushCardOf(db, { ownerId: "owner", sessionId }, id);

  test("shows a request as it stands and who decided it", async () => {
    const decider = crypto.randomUUID();
    const open = await request({ requestedBy: {} });
    const decided = await request({
      requestedBy: {},
      decidedBy: {
        principal: { kind: "installation", id: "I1" },
        actor_user_id: decider,
      },
    });
    expect(await cardOf(open)).toEqual({
      repositoryId: "repo",
      repositoryName: null,
      targetBranch: `agent/${open.sessionId}`,
      gitCommit: "a".repeat(40),
      state: "requested",
      endedUnsent: false,
      decidedByUserId: null,
      decidedBy: null,
    });
    expect(await cardOf({ ...decided, id: decided.id.toUpperCase() })).toEqual({
      repositoryId: "repo",
      repositoryName: null,
      targetBranch: `agent/${decided.sessionId}`,
      gitCommit: "a".repeat(40),
      state: "rejected",
      endedUnsent: false,
      decidedByUserId: decider,
      decidedBy: "installation",
    });
  });

  test("names no one for a request the update ended, whoever its row names", async () => {
    const ended = await request({
      requestedBy: {},
      decidedBy: {
        principal: { kind: "user", id: "U1" },
        actor_user_id: crypto.randomUUID(),
      },
    });
    await client.query(
      "UPDATE push_requests SET decision_reason = 'push_approval_removed' WHERE id = $1",
      [ended.id],
    );
    expect(await cardOf(ended)).toMatchObject({
      state: "rejected",
      endedUnsent: true,
      decidedByUserId: null,
      decidedBy: null,
    });
  });

  test("is null outside the owner's session", async () => {
    const { id, sessionId } = await request({ requestedBy: {} });
    const other = crypto.randomUUID();
    expect(await cardOf({ id, sessionId: other })).toBeNull();
    expect(
      await pushCardOf(db, { ownerId: "someone-else", sessionId }, id),
    ).toBeNull();
    expect(await cardOf({ id: "not-an-id", sessionId })).toBeNull();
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

/** A session's pushes, each asked for in a turn of its own. */
async function pushing() {
  const sessionId = crypto.randomUUID() as SessionId;
  let turn = 0;
  const ask = async (
    options: Parameters<typeof askedPush>[2] = {},
    status = "completed",
  ) => {
    turn += 1;
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status)
       VALUES ($1, $2, 'push it', $3)`,
      [sessionId, turn, status],
    );
    return askedPush(db, sessionId, { turn, ...options });
  };
  const branch = (name: string) => `agent/${sessionId}-${name}`;
  return { sessionId, repositoryId: "acme/api", ask, branch };
}

describe("sessionPushOf", () => {
  type Pushing = Awaited<ReturnType<typeof pushing>>;
  const stood = async (
    make: (at: Pushing) => Promise<{ intentId: string }>,
  ) => {
    const at = await pushing();
    const { intentId } = await make(at);
    const push = await sessionPushOf(db, { sessionId: at.sessionId, intentId });
    if (push === null) throw new Error("no push");
    return push;
  };
  const became =
    (stands: Parameters<typeof requestedPush>[2]) =>
    async ({ ask }: Pushing) => {
      const push = await ask();
      await requestedPush(db, push, stands);
      return push;
    };
  const GOING = {
    pullRequestNumber: null,
    failure: null,
    pullRequestFailure: null,
    turnCut: false,
    pushed: false,
  };

  test("says whether a pull request is asked for, on the push or on the request made of it", async () => {
    expect(await stood(({ ask }) => ask())).toMatchObject({
      ...GOING,
      repositoryId: "acme/api",
      pullRequestAsked: true,
    });
    const none = ({ ask }: Pushing) => ask({ pullRequest: false });
    expect((await stood(none)).pullRequestAsked).toBe(false);
    expect(
      await stood(async (at) => {
        const push = await none(at);
        await requestedPush(db, push, {
          state: "pushing",
          pullRequestIntent: { title: "Fix the build" },
        });
        return push;
      }),
    ).toMatchObject({ ...GOING, pullRequestAsked: true });
  });

  test("one that did not go through says why, wherever it stopped", async () => {
    const early = await stood(async ({ ask }) => {
      const push = await ask();
      await pushNotMade(db, push, "failed", "uncommitted_changes");
      return push;
    });
    expect(early).toMatchObject({ ...GOING, failure: "uncommitted_changes" });
    for (const [stands, failure] of [
      [{ state: "failed", pushError: { refusal: "head_moved" } }, "head_moved"],
      [{ state: "failed" }, "failed"],
      [{ state: "rejected" }, "rejected"],
    ] as const) {
      expect(await stood(became(stands))).toMatchObject({ ...GOING, failure });
    }
  });

  test("one cancelled is its turn's cut only when the turn did not complete", async () => {
    const cancelledIn = (status: string) =>
      stood(async ({ ask }) => {
        const push = await ask({}, status);
        await pushNotMade(
          db,
          push,
          "cancelled",
          "turn_ended_without_checkpoint",
        );
        return push;
      });
    for (const status of ["interrupted", "failed", "cancelled"]) {
      expect((await cancelledIn(status)).turnCut).toBe(true);
    }
    const waiting = await stood(({ ask }) => ask({}, "running"));
    expect(waiting.turnCut).toBe(false);
    expect(await cancelledIn("completed")).toMatchObject({
      turnCut: false,
      failure: "turn_ended_without_checkpoint",
    });
  });

  test("pushed, its pull request is opened, on its way, or says why it will not open", async () => {
    const pushed = (stands: object) =>
      stood(became({ state: "pushed", ...stands }));
    expect(await pushed({ prState: "due" })).toMatchObject({
      ...GOING,
      pushed: true,
    });
    expect(
      await pushed({ prState: "opened", prVerifiedNumber: 7 }),
    ).toMatchObject({ ...GOING, pushed: true, pullRequestNumber: 7 });
    for (const prState of [
      "closed_unrecorded",
      "uncertain",
      "failed",
      "cancelled",
    ]) {
      expect(await pushed({ prState, prVerifiedNumber: 7 })).toMatchObject({
        pullRequestNumber: null,
        pullRequestFailure: prState,
      });
    }
    expect(
      await pushed({ prState: "failed", prError: "head_moved" }),
    ).toMatchObject({ pullRequestFailure: "head_moved" });
  });

  test("the session's open pull request from the same branch is the one it goes to", async () => {
    const { ask, branch, ...asked } = await pushing();
    const opened = async (
      number: number,
      head: string,
      state: string,
      { sessionId, repositoryId } = asked,
    ) => {
      const url = `https://github.com/${repositoryId}/pull/${number}`;
      await client.query(
        `INSERT INTO pull_requests (session_id, url, repository_id, number, head)
         VALUES ($1, $2, $3, $4, $5)`,
        [sessionId, url, repositoryId, number, head],
      );
      await client.query(
        `INSERT INTO session_outcomes (id, owner_id, session_id, type, url, state, state_changed_at)
         VALUES ($1, 'owner', $2, 'github_pull_request', $3, $4, now())`,
        [crypto.randomUUID(), sessionId, url, state],
      );
    };
    const { intentId, branch: own } = await ask();
    const number = async () =>
      (await sessionPushOf(db, { ...asked, intentId }))?.pullRequestNumber;
    await opened(3, own, "merged");
    await opened(4, branch("other"), "open");
    await opened(6, own, "open", { ...asked, repositoryId: "acme/web" });
    const theirs = crypto.randomUUID() as SessionId;
    await opened(7, own, "open", { ...asked, sessionId: theirs });
    expect(await number()).toBeNull();
    await opened(5, own, "open");
    expect(await number()).toBe(5);
  });

  test("one the update ended says so, and is not its turn's cut", async () => {
    const endedBy = (requested: boolean) =>
      stood(async ({ ask, sessionId }) => {
        const push = await ask({}, "interrupted");
        const id = requested
          ? await requestedPush(db, push, { state: "failed" })
          : push.intentId;
        if (!requested) {
          await pushNotMade(
            db,
            push,
            "cancelled",
            "turn_finalized_without_pin",
          );
        }
        await client.query(
          `INSERT INTO session_pushes (id, owner_id, session_id, request_id, actor, repository_id, ref, state, reason, ended_at)
           VALUES ($1, 'owner', $2, $3, '{}'::jsonb, 'acme/api', $4, 'refused', 'server_updated', now())`,
          [id, sessionId, id, `refs/heads/${push.branch}`],
        );
        return push;
      });
    for (const requested of [true, false]) {
      expect(await endedBy(requested)).toMatchObject({
        ...GOING,
        failure: "server_updated",
      });
    }
  });

  test("another session's is as one that is not there", async () => {
    const { ask } = await pushing();
    const { intentId } = await ask();
    const other = crypto.randomUUID();
    expect(await sessionPushOf(db, { sessionId: other, intentId })).toBeNull();
    expect(
      await sessionPushOf(db, {
        sessionId: other,
        intentId: crypto.randomUUID(),
      }),
    ).toBeNull();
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
