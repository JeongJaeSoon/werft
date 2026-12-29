import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationAction,
  type AuthorizationRequest,
  SLACK_SURFACE_ACTION_VALUES,
  scopesForRole,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  holdFixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import {
  allowGuests,
  linkSlackAccount,
  withGuestUseOpen,
} from "@werft-ai/db/testing/linked-slack";
import { idOf, person as joined } from "@werft-ai/db/testing/people";
import { queuedSession } from "@werft-ai/db/testing/sessions";
import { makeFixtureRelease, TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  AuthorizationUndecidedError,
  callerFor,
  createSessionStop,
  type SecretStore,
  SessionServiceError,
  type SurfaceAppStore,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import { wireAuthorization } from "./authorization.ts";

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
const person = randomUUID();
const stranger = randomUUID();
const dm = randomUUID();
let agentId = "";
let releaseId = "";

const logger = new StructuredLogger({ sinks: [new MemoryLogSink()] });

// What pg raises when the server is shut down under a query.
const adminShutdown = () =>
  Object.assign(
    new Error("terminating connection due to administrator command"),
    { code: "57P01" },
  );

// A database every read and write of fails as a shut-down server does.
function unreachable(): Database {
  const fail = () => {
    throw adminShutdown();
  };
  const handle: Database = new Proxy(fail, {
    get: () => handle,
    apply: fail,
  }) as unknown as Database;
  return handle;
}

const wired = (database: Database) =>
  wireAuthorization({
    db: database,
    apiUrl: "http://slack.invalid/api",
    appStore: {} as SurfaceAppStore,
    secrets: () => ({}) as SecretStore,
    logger,
  });

const callerOf = (userId: string) =>
  callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
  );

const asks = (
  userId: string,
  action: AuthorizationAction,
  id: string,
): AuthorizationRequest => ({
  subject: callerOf(userId).subject,
  action,
  resource: { kind: "conversation", id, owner_scope: workspaceId },
  request_id: randomUUID(),
});

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  releaseId = await makeFixtureRelease(db, {
    workspaceId,
    model: TEST_MODEL,
  });
  agentId = (
    await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    )
  ).rows[0]?.agent_id as string;
  for (const user of [person, stranger]) {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
      [user, `${user}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [workspaceId, user],
    );
  }
  await client.query(
    "INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id) VALUES ($1, $2, $3, 'dm', $4)",
    [dm, workspaceId, agentId, person],
  );
}, 60_000);

afterAll(async () => {
  await client?.close();
});

describe("the api and slack roles' one authorization policy", () => {
  test("both roles build their policy with wireAuthorization and neither calls createAuthorizationPolicy itself", async () => {
    const calls = async (path: string) => {
      const source = ts.createSourceFile(
        path,
        await Bun.file(new URL(path, import.meta.url)).text(),
        ts.ScriptTarget.Latest,
      );
      const names: string[] = [];
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          names.push(node.expression.text);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return {
        wireAuthorization: names.filter((name) => name === "wireAuthorization")
          .length,
        createAuthorizationPolicy: names.filter(
          (name) => name === "createAuthorizationPolicy",
        ).length,
      };
    };
    for (const path of [
      "../api/server.ts",
      "../slack/main.ts",
      "../slack/session-services.ts",
    ]) {
      expect({ path, ...(await calls(path)) }).toEqual({
        path,
        wireAuthorization: 1,
        createAuthorizationPolicy: 0,
      });
    }
  });

  test("a web DM is decided for its person, and refused as not found for anyone else, not as an error", async () => {
    const { authorization } = wired(db);
    expect(
      await authorization.authorize(asks(person, "conversation.view", dm)),
    ).toMatchObject({ outcome: "allow", reason_code: "ok" });
    expect(
      await authorization.authorize(asks(stranger, "conversation.view", dm)),
    ).toMatchObject({ outcome: "deny", reason_code: "not_found" });
  });

  test("a store that cannot be read leaves the decision undecided, not refused", async () => {
    const { authorization } = wired(unreachable());
    const failure = await authorization
      .authorize({
        ...asks(person, "session.control", randomUUID()),
        resource: {
          kind: "session",
          id: randomUUID(),
          owner_scope: workspaceId,
        },
      })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AuthorizationUndecidedError);
  });

  test("a stop word met by a store that cannot be read is asked again later, not refused as not permitted", async () => {
    const { authorization } = wired(unreachable());
    const stops = createSessionStop({
      authorization,
      stops: {} as Parameters<typeof createSessionStop>[0]["stops"],
      interrupts: {} as Parameters<typeof createSessionStop>[0]["interrupts"],
    });
    const failure = await stops
      .stop(callerOf(person), randomUUID(), { idempotencyKey: "stop-1" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SessionServiceError);
    expect((failure as SessionServiceError).code).toBe("BACKEND_UNAVAILABLE");
  });

  test("a private channel's member check met by a store that cannot be read fails, not hiding the channel", async () => {
    const { channelMembers } = wired(unreachable());
    const failure = await channelMembers
      .isMember({
        workspaceId,
        agentId,
        channelId: "C0PRIVATE",
        userId: person,
      })
      .catch((error: unknown) => error);
    expect((failure as { code?: unknown }).code).toBe("57P01");
  });

  describe("with the workspace's guest setting stored on", () => {
    let asked = "";
    beforeAll(async () => {
      await allowGuests(db, workspaceId, true);
      await holdFixtureTeam(db, workspaceId);
      asked = await queuedSession(db, {
        principal: await joined(db, workspaceId, "admin"),
        agentReleaseId: releaseId,
      });
      await db.insert(schema.sessionShares).values({
        sessionId: asked,
        ownerId: workspaceId,
        workspaceId,
        scope: "workspace",
      });
      const [turn] = await db
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, asked));
      await db.insert(schema.pendingRequests).values({
        requestId: "req-1",
        sessionId: asked,
        turnId: turn?.id as number,
        attemptId: "attempt-1",
        kind: "permission",
        payload: { tool: "Bash", input: { command: "ls" } },
        inputHash: "h",
        expiresAt: new Date(Date.now() + 60_000),
      });
    }, 60_000);

    type Standing = "member" | "agent manager" | "workspace owner";
    /** The person's requests by each way in, on a member's console session. */
    async function waysOf(kind: "guest" | "member", standing: Standing) {
      const caller = await joined(
        db,
        workspaceId,
        standing === "workspace owner" ? "admin" : "member",
      );
      const userId = idOf(caller);
      await joinFixtureTeam(db, workspaceId, userId);
      await linkSlackAccount(db, { workspaceId, agentId, userId, kind });
      if (standing === "agent manager") {
        await db
          .insert(schema.agentAdmins)
          .values({ workspaceId, agentId, userId });
      }
      const made = randomUUID();
      const scopes = [...scopesForRole("member")];
      await db.insert(schema.apiKeys).values({
        id: made,
        keyHash: Buffer.from(made),
        ownerId: workspaceId,
        workspaceId,
        scopes,
        kind: "personal",
        createdByUserId: userId,
      });
      const principal = {
        id: made,
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes,
      };
      const subjects: Record<string, AuthorizationRequest["subject"]> = {
        console: caller.subject,
        "personal key": {
          principal: { kind: "api_key", ...principal },
          actor_user_id: userId,
          surface: { kind: "api" },
        },
        Slack: {
          principal: {
            kind: "installation",
            ...principal,
            scopes: ["sessions:read", "sessions:write", "sessions:approve"],
          },
          actor_user_id: userId,
          surface: {
            kind: "slack",
            slack_user_kind: kind,
            agent_id: agentId,
            channel_id: "C0ANY",
            ceiling: {
              actions: [...SLACK_SURFACE_ACTION_VALUES],
              disclosure: "full",
            },
          },
        },
      };
      const { authorization } = wired(db);
      return async (
        way: string,
        action: "session.submit" | "session.approve",
      ) => {
        const start = action === "session.submit";
        const decision = await authorization.authorize({
          subject: subjects[way] as AuthorizationRequest["subject"],
          action,
          resource: {
            kind: "session",
            id: start ? null : asked,
            owner_scope: workspaceId,
            ...(start
              ? { agent_id: agentId, release_id: releaseId }
              : { pending_request_id: "req-1" }),
          },
          request_id: randomUUID(),
        });
        return decision.reason_code;
      };
    }

    test("a guest starts nothing by any way in, nor answers a member's request, whatever they are an owner of; a member's stay as they are", async () => {
      for (const standing of [
        "member",
        "agent manager",
        "workspace owner",
      ] as const) {
        const guest = await waysOf("guest", standing);
        for (const way of ["console", "personal key", "Slack"]) {
          for (const action of ["session.submit", "session.approve"] as const) {
            expect({
              standing,
              way,
              action,
              reason: await guest(way, action),
            }).toEqual({ standing, way, action, reason: "guest_disabled" });
            expect(await withGuestUseOpen(() => guest(way, action))).not.toBe(
              "guest_disabled",
            );
          }
        }
        const member = await waysOf("member", standing);
        expect(await member("console", "session.submit")).toBe("ok");
        expect(await member("personal key", "session.submit")).toBe("ok");
        expect(await member("console", "session.approve")).toBe(
          standing === "member" ? "role" : "ok",
        );
      }
    }, 60_000);
  });
});
