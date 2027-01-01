import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { requestPlace } from "./access-control/session-shares.ts";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  apiKeys,
  pendingRequests,
  sessions,
  turns,
  users,
  workspaces,
} from "./schema.ts";
import { slackSessionInputParticipation } from "./surface/session-input-participation.ts";
import {
  slackAcceptanceStage,
  slackStart,
} from "./testing/slack-acceptance.ts";

// Whose tool permission or question request is: the person of the turn that
// asked (its root for a push follow-up), else
// whoever started the session. The approver table answers by them.
describe("the requester of a request's place", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const sessionId = randomUUID();
  const starter = randomUUID();
  const people = { turn: randomUUID(), root: randomUUID() };
  const actor = randomUUID();
  let sequence = 0;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db
      .insert(workspaces)
      .values({ id: ws, slug: "ws-pending", name: "ws" });
    await db.insert(users).values(
      [starter, actor].map((id) => ({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: id === starter ? "starter" : "actor",
      })),
    );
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
    actorId?: string;
    channel?: "web" | "api" | "slack";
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
        actorId: turn.actorId ?? null,
        channel: turn.channel ?? null,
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

  const of = async (id: string, session: string = sessionId) =>
    (await requestPlace(db, async () => [], ws, session, id))
      ?.requesterUserId ?? null;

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

  test("a turn a wait woke: the person who armed it, or the maker of the key whose turn armed it", async () => {
    const wait = (root: Record<string, unknown>) => ({
      requesterKind: "agent",
      requesterId: randomUUID(),
      requesterAuth: {
        method: "wait",
        wait_id: randomUUID(),
        root: { requester_auth: null, via: [], ...root },
      },
    });
    expect(
      await of(
        await pending(
          wait({ requester_kind: "user", requester_id: people.root }),
        ),
      ),
    ).toBe(people.root);
    const keyId = randomUUID();
    await db.insert(apiKeys).values({
      id: keyId,
      keyHash: Buffer.from(randomUUID()),
      ownerId: ws,
      workspaceId: ws,
      kind: "personal",
      createdByUserId: actor,
      scopes: ["sessions:write"],
    });
    expect(
      await of(
        await pending(wait({ requester_kind: "api_key", requester_id: keyId })),
      ),
    ).toBe(actor);
  });

  test("a GitHub comment's turn on work a key started: the maker of that key", async () => {
    const keyId = randomUUID();
    await db.insert(apiKeys).values({
      id: keyId,
      keyHash: Buffer.from(randomUUID()),
      ownerId: ws,
      workspaceId: ws,
      kind: "personal",
      createdByUserId: actor,
      scopes: ["sessions:write"],
    });
    expect(
      await of(
        await pending({
          requesterKind: "agent",
          requesterId: randomUUID(),
          requesterAuth: {
            method: "github_mention",
            mention_id: randomUUID(),
            root: {
              requester_kind: "api_key",
              requester_id: keyId,
              requester_auth: null,
              via: [],
            },
          },
        }),
      ),
    ).toBe(actor);
  });

  test("a turn a bot asked for, or a key that is gone, has no requester", async () => {
    expect(
      await of(
        await pending({ requesterKind: "slack_bot", requesterId: "UBOT" }),
      ),
    ).toBeNull();
    expect(
      await of(
        await pending({ requesterKind: "api_key", requesterId: randomUUID() }),
      ),
    ).toBeNull();
  });

  test("a turn from before requesters were kept: its actor, else whoever started the session", async () => {
    expect(
      await of(
        await pending({
          requesterKind: null,
          requesterId: null,
          actorId: actor,
        }),
      ),
    ).toBe(actor);
    expect(
      await of(await pending({ requesterKind: null, requesterId: null })),
    ).toBe(starter);
  });

  test("a turn is placed where it was asked, not where the session began", async () => {
    const placeOf = async (channel: "web" | "api") =>
      (
        await requestPlace(
          db,
          async () => [],
          ws,
          sessionId,
          await pending({
            requesterKind: "user",
            requesterId: people.turn,
            channel,
          }),
        )
      )?.place;
    expect(await placeOf("api")).toBe("api");
    expect(await placeOf("web")).toBe("console");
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

// A routine's run can go into a session a person opened, in that session's
// thread: the place is the asking turn's, not the session's.
describe("the place of a request in a public channel session a person opened", () => {
  let client: PGlite;
  let db: Database;
  let ownerId: string;
  let sessionId: string;
  let personTurnId: number;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    const made = await createPostgresSessionUnitOfWork(
      db,
      slackSessionInputParticipation,
    ).acceptInputAtomic(slackStart(await slackAcceptanceStage(db)));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    sessionId = made.response.session_id;
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    ownerId = session?.ownerId ?? "";
    const [first] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence));
    personTurnId = first?.id ?? 0;
  }, 60_000);

  afterAll(() => client.close());

  async function askedBy(turnId: number) {
    const requestId = `toolu_${randomUUID()}`;
    await db.insert(pendingRequests).values({
      requestId,
      sessionId,
      turnId,
      attemptId: "attempt-1",
      kind: "question",
      payload: { questions: [] },
      inputHash: "h",
      expiresAt: new Date(Date.now() + 60_000),
    });
    return requestPlace(db, async () => [], ownerId, sessionId, requestId);
  }

  test("a question a routine's turn asked goes where only the agent's managers answer", async () => {
    const [routineTurn] = await db
      .insert(turns)
      .values({
        sessionId,
        sequence: 2,
        message: "the weekly summary",
        status: "running",
        requesterKind: "routine",
        requesterId: randomUUID(),
      })
      .returning({ id: turns.id });
    expect(await askedBy(routineTurn?.id ?? 0)).toMatchObject({
      place: "scheduled",
      requesterUserId: null,
    });
  });

  test("a question the person's turn of the same session asked stays in the public channel", async () => {
    expect((await askedBy(personTurnId))?.place).toBe("public_channel");
  });
});
