import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseAgentId,
  parseSessionId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import type { ThreadPersonalSession } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agentVersions,
  sessions,
  slackInstallations,
  threadPersonalSessions,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresThreadPersonalSessionStore } from "./thread-personal-sessions.ts";

describe("personal sessions attached to a Slack thread", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 120_000);
  afterAll(async () => {
    await client.close();
  });

  /** A workspace's agent and Slack install, and two sessions of it. */
  async function world() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role: "r",
        instructions: "i",
        model: "m",
        capabilities: { tools: null, mcp: null, forbidden: [] },
      },
      contentSha256: "0".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
      policyPins: {},
    });
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: `A${installationId.slice(0, 8).toUpperCase()}`,
      teamId: "T1",
      status: "verified",
      botUserId: "UBOT",
      verifiedAt: new Date(),
    });
    const session = async () => {
      const sessionId = randomUUID();
      await db.insert(sessions).values({
        id: sessionId,
        ownerId: workspaceId,
        repoUrl: "https://github.com/acme/app.git",
        branch: "main",
        repositoryId: "app",
        checkpointRevision: 1,
        workspaceId,
        agentReleaseId: releaseId,
        ...sessionPinColumns(),
      });
      return parseSessionId(sessionId);
    };
    const first = await session();
    const second = await session();
    const attached = (
      sessionId: string,
      requesterUserId: string,
    ): ThreadPersonalSession => ({
      sessionId: parseSessionId(sessionId),
      workspaceId: parseWorkspaceId(workspaceId),
      agentId: parseAgentId(agentId),
      installationId,
      channelId: "C0THREAD",
      threadTs: "1765900000.000100",
      requesterUserId: parseUserId(requesterUserId),
      postMode: "allow",
    });
    return { first, second, attached };
  }

  const store = () => createPostgresThreadPersonalSessionStore(db);

  test("an attached session reads back with its thread, requester and post mode", async () => {
    const { first, attached } = await world();
    const minji = randomUUID();
    const row = attached(first, minji);

    expect(await store().attach(row)).toBe(first);

    expect(await store().forSession(first)).toEqual({
      sessionId: first,
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      installationId: row.installationId,
      channelId: "C0THREAD",
      threadTs: "1765900000.000100",
      requesterUserId: parseUserId(minji),
      postMode: "allow",
    });
  });

  test("a session not attached reads as none", async () => {
    const { first } = await world();

    expect(await store().forSession(first)).toBeNull();
  });

  test("attaching the same session twice keeps one row, and its post mode", async () => {
    const { first, attached } = await world();
    const minji = randomUUID();

    await store().attach(attached(first, minji));
    const again = await store().attach({
      ...attached(first, minji),
      postMode: "review",
    });

    expect(again).toBe(first);
    const kept = await db
      .select({ postMode: threadPersonalSessions.postMode })
      .from(threadPersonalSessions)
      .where(eq(threadPersonalSessions.sessionId, first));
    expect(kept).toEqual([{ postMode: "allow" }]);
  });

  test("a second session for the same thread and person gives the first, and is not attached", async () => {
    const { first, second, attached } = await world();
    const minji = randomUUID();

    await store().attach(attached(first, minji));
    const given = await store().attach(attached(second, minji));

    expect(given).toBe(first);
    expect(await store().forSession(second)).toBeNull();
  });

  test("another person in the same thread gets their own session, never the requester's", async () => {
    const { first, second, attached } = await world();
    const minji = randomUUID();
    const jun = randomUUID();

    await store().attach(attached(first, minji));
    const juns = await store().attach(attached(second, jun));

    expect(juns).toBe(second);
    expect((await store().forSession(first))?.requesterUserId).toBe(
      parseUserId(minji),
    );
    expect((await store().forSession(second))?.requesterUserId).toBe(
      parseUserId(jun),
    );
  });

  test("a session attached for one person is not given to another in the same thread", async () => {
    const { first, attached } = await world();
    const minji = randomUUID();
    const jun = randomUUID();

    await store().attach(attached(first, minji));

    expect(await store().attach(attached(first, jun))).toBeNull();
    expect((await store().forSession(first))?.requesterUserId).toBe(
      parseUserId(minji),
    );
  });

  test("stricten turns allow into review, and finds no session not attached", async () => {
    const { first, second, attached } = await world();

    await store().attach(attached(first, randomUUID()));

    expect(await store().stricten(first)).toBe(true);
    expect((await store().forSession(first))?.postMode).toBe("review");
    expect(await store().stricten(second)).toBe(false);
    expect(await store().forSession(second)).toBeNull();
  });

  test("the session's delete takes its attachment", async () => {
    const { first, attached } = await world();
    await store().attach(attached(first, randomUUID()));

    await db.delete(sessions).where(eq(sessions.id, first));

    expect(await store().forSession(first)).toBeNull();
  });
});
