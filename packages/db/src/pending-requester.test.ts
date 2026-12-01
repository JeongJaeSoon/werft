import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { pendingRequesterOf } from "./access-control/session-shares.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  pendingRequests,
  sessions,
  turns,
  users,
  workspaces,
} from "./schema.ts";

describe("pendingRequesterOf", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const sessionId = randomUUID();
  const starter = randomUUID();
  const people = { turn: randomUUID(), root: randomUUID() };
  let sequence = 0;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db
      .insert(workspaces)
      .values({ id: ws, slug: "ws-pending", name: "ws" });
    await db.insert(users).values({
      id: starter,
      email: `${starter}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "starter",
    });
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: starter,
    });
  }, 60_000);

  afterAll(() => client.close());

  async function pending(turn: {
    requesterKind: string | null;
    requesterId: string | null;
    requesterAuth?: unknown;
  }): Promise<string> {
    sequence += 1;
    const [row] = await db
      .insert(turns)
      .values({
        sessionId,
        sequence,
        message: "run it",
        status: "running",
        requesterKind: turn.requesterKind,
        requesterId: turn.requesterId,
        requesterAuth: turn.requesterAuth ?? null,
      })
      .returning({ id: turns.id });
    const requestId = `toolu_${randomUUID()}`;
    await db.insert(pendingRequests).values({
      requestId,
      sessionId,
      turnId: row?.id ?? 0,
      attemptId: "attempt-1",
      kind: "permission",
      payload: { tool: "Bash", input: { command: "ls" } },
      inputHash: "h",
      expiresAt: new Date(Date.now() + 60_000),
    });
    return requestId;
  }

  const of = (id: string, session: string = sessionId) =>
    pendingRequesterOf(db, ws, session, id);

  test("the person of the turn that asked", async () => {
    expect(
      await of(
        await pending({ requesterKind: "user", requesterId: people.turn }),
      ),
    ).toBe(people.turn);
  });

  test("a push follow-up's root person, not the agent", async () => {
    expect(
      await of(
        await pending({
          requesterKind: "agent",
          requesterId: randomUUID(),
          requesterAuth: {
            method: "push_decision",
            push_request_id: randomUUID(),
            decision: "approve",
            root: {
              requester_kind: "user",
              requester_id: people.root,
              requester_auth: null,
              via: [],
            },
          },
        }),
      ),
    ).toBe(people.root);
  });

  test("no person behind the turn: whoever started the session", async () => {
    expect(
      await of(
        await pending({ requesterKind: "api_key", requesterId: randomUUID() }),
      ),
    ).toBe(starter);
    expect(
      await of(await pending({ requesterKind: null, requesterId: null })),
    ).toBe(starter);
  });

  test("another session's request, or none, is no one's", async () => {
    const id = await pending({
      requesterKind: "user",
      requesterId: people.turn,
    });
    expect(await of(id, randomUUID())).toBeNull();
    expect(await of("toolu_missing")).toBeNull();
    expect(await of(id, "not-a-uuid")).toBeNull();
  });
});
