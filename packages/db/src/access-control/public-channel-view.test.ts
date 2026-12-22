import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { lockSessionReach } from "./requester-locks.ts";
import {
  createPostgresSessionShareStore,
  sessionAudienceCount,
  sessionVisibilityBranches,
  sessionVisibleTo,
} from "./session-shares.ts";

// An agent used by one team and managed by another, with a session in a public
// channel, one made on the web and one in a channel that turned private.

const ws = randomUUID();
const TEAM = "T0VIEW";
const installationId = randomUUID();
const PEOPLE = ["inside", "usage", "outside"] as const;
type Who = (typeof PEOPLE)[number];
const users = {
  inside: randomUUID(),
  usage: randomUUID(),
  outside: randomUUID(),
};
const author = randomUUID();
const sessionIds = {
  public: randomUUID(),
  web: randomUUID(),
  private: randomUUID(),
};
const channels = { public: "C0OPEN", private: "C0PRIV" };
const usageTeam = randomUUID();

let client: PGlite;
let db: Database;
let agentId: string;
let releaseId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  releaseId = await makeFixtureRelease(db, {
    workspaceId: ws,
    model: TEST_MODEL,
  });
  agentId = (
    await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    )
  ).rows[0]?.agent_id as string;
  for (const id of [...Object.values(users), author]) {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
      [id, `${id}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [ws, id],
    );
  }
  const managingTeam = await fixtureTeam(db, ws);
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'users')",
    [usageTeam, ws],
  );
  await client.query("UPDATE agents SET managing_team_id = $2 WHERE id = $1", [
    agentId,
    managingTeam,
  ]);
  for (const [teamId, userId] of [
    [managingTeam, users.inside],
    [usageTeam, users.usage],
  ]) {
    await client.query(
      "INSERT INTO member_team_members (id, workspace_id, team_id, user_id) VALUES ($1, $2, $3, $4)",
      [randomUUID(), ws, teamId, userId],
    );
  }
  await client.query(
    "INSERT INTO agent_usage (agent_id, workspace_id, scope) VALUES ($1, $2, 'private') ON CONFLICT (agent_id) DO UPDATE SET scope = 'private'",
    [agentId, ws],
  );
  await client.query(
    "INSERT INTO agent_usage_targets (agent_id, workspace_id, team_id) VALUES ($1, $2, $3)",
    [agentId, ws, usageTeam],
  );
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0VIEW",
    teamId: TEAM,
  });
  const conversationIds = { public: randomUUID(), private: randomUUID() };
  for (const place of ["public", "private"] as const) {
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channels[place],
      surfaceKind: `${place}_channel`,
      mode: "on",
      ceilingActions: ["session.read", "session.submit"],
      ceilingDisclosure: "full",
    });
    await db.insert(schema.channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: TEAM,
      channelId: channels[place],
    });
    await db.insert(schema.conversations).values({
      id: conversationIds[place],
      workspaceId: ws,
      agentId,
      kind: "channel",
      teamId: TEAM,
      channelId: channels[place],
    });
  }
  for (const [name, parent] of [
    ["public", conversationIds.public],
    ["web", null],
    ["private", conversationIds.private],
  ] as const) {
    await db.insert(schema.sessions).values({
      id: sessionIds[name],
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: author,
      parentConversationId: parent,
      agentReleaseId: releaseId,
      // A live session needs a spec pin; no decision reads the status.
      status: "stopped",
    });
  }
});

afterAll(async () => {
  await client.close();
});

const viewerOf = (who: Who) => ({ userId: users[who], apiKeyId: null });

async function listed(who: Who): Promise<string[]> {
  const viewer = viewerOf(who);
  const rows = await db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(sessionVisibleTo(db, viewer));
  // The candidate branches must not miss a session the predicate shows.
  const branched = new Set<string>();
  for (const branch of sessionVisibilityBranches(db, viewer)) {
    for (const row of await db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(branch)) {
      branched.add(row.id);
    }
  }
  expect(rows.filter((row) => !branched.has(row.id))).toEqual([]);
  return Object.entries(sessionIds)
    .filter(([, id]) => rows.some((row) => row.id === id))
    .map(([name]) => name)
    .sort();
}

const locked = (who: Who, sessionId: string) =>
  db.transaction((tx) =>
    lockSessionReach(
      tx as unknown as Database,
      {
        ...viewerOf(who),
        role: "member",
        keyAgentId: null,
        slackBotUserId: null,
        routineId: null,
      },
      {
        id: sessionId,
        workspaceId: ws,
        createdByUserId: author,
        createdByApiKeyId: null,
        agentReleaseId: releaseId,
      },
    ),
  );

async function underLock(who: Who): Promise<string[]> {
  const names: string[] = [];
  // The private channel's door asks no one under the lock: left out.
  for (const name of ["public", "web"] as const) {
    if ((await locked(who, sessionIds[name])) === "ok") names.push(name);
  }
  return names;
}

describe("a public channel's session", () => {
  test("is listed to whoever may use its agent, a web session is not", async () => {
    expect(await listed("inside")).toEqual(["public", "web"]);
    expect(await listed("usage")).toEqual(["public"]);
    expect(await listed("outside")).toEqual([]);
  });

  test("answers the same under the write's locks", async () => {
    for (const who of PEOPLE) {
      expect([who, await underLock(who)]).toEqual([who, await listed(who)]);
    }
  });

  test("names its agent to whoever may use it", async () => {
    const detail = await createPostgresSessionReader(db).getSession(
      ws,
      sessionIds.public,
      viewerOf("usage"),
    );
    expect(detail?.agent?.id).toBe(agentId);
    expect(detail?.agent_hidden).toBe(false);
  });

  test("counts its audience by use as well", async () => {
    // The author, the insider and the usage member.
    expect(await sessionAudienceCount(db, sessionIds.public)).toBe(3);
    expect(await sessionAudienceCount(db, sessionIds.web)).toBe(2);
  });

  test("says who it reaches", async () => {
    const store = createPostgresSessionShareStore(db);
    const audienceOf = async (sessionId: string) =>
      (await store.get(ws, sessionId))?.audience;
    expect(await audienceOf(sessionIds.public)).toBe("agent_users");
    expect(await audienceOf(sessionIds.web)).toBe("managing_team");
    // A channel not public, still at `workspace`, gets no word of its own.
    expect(await audienceOf(sessionIds.private)).toBeUndefined();
    // What `workspace` would reach, whatever the scope is now.
    await db.insert(schema.sessionShares).values({
      sessionId: sessionIds.public,
      ownerId: ws,
      workspaceId: ws,
      scope: "private",
      revision: 1,
    });
    expect(await audienceOf(sessionIds.public)).toBe("agent_users");
  });

  test("stops reaching a person the agent no longer lists", async () => {
    await client.query("DELETE FROM agent_usage_targets WHERE agent_id = $1", [
      agentId,
    ]);
    try {
      expect(await listed("usage")).toEqual([]);
      expect(await underLock("usage")).toEqual([]);
    } finally {
      await client.query(
        "INSERT INTO agent_usage_targets (agent_id, workspace_id, team_id) VALUES ($1, $2, $3)",
        [agentId, ws, usageTeam],
      );
    }
  });

  test("of a kind no connection knows stays inside the agent", async () => {
    // Only a binding that is not ready may record no kind.
    const set = (status: string, kind: string | null) =>
      client.query(
        "UPDATE surface_bindings SET status = $2, surface_kind = $3 WHERE external_surface_id = $1",
        [channels.public, status, kind],
      );
    await set("failed", null);
    try {
      expect(await listed("usage")).toEqual([]);
      expect(await underLock("usage")).toEqual([]);
    } finally {
      await set("ready", "public_channel");
    }
  });
});
