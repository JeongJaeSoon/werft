import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationAction,
  type AuthorizationRequest,
  scopesForRole,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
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
    identity: true,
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
  const releaseId = await makeFixtureRelease(db, {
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
    for (const path of ["../api/server.ts", "../slack/main.ts"]) {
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
});
