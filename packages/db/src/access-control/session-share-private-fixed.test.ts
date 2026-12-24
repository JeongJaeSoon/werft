import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  apiKeys,
  memberships,
  receipts,
  sessionShares,
  sessionShareTargets,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresSessionShareStore } from "./session-shares.ts";

describe("a private session is not widened", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const owner = randomUUID();
  const other = randomUUID();
  let team: string;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db.insert(workspaces).values({ id: ws, slug: "ws-pf", name: "ws" });
    for (const id of [owner, other]) {
      await db.insert(users).values({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "person",
      });
      await db.insert(memberships).values({
        workspaceId: ws,
        userId: id,
        role: "member",
      });
    }
    team = await fixtureTeam(db, ws);
  }, 60_000);

  afterAll(() => client.close());

  const store = () => createPostgresSessionShareStore(db);
  const by = callerFor(
    {
      kind: "user",
      id: owner,
      workspace_id: ws,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
  );
  // Opened private, the row a start writes (writeStartShare); null opens it
  // workspace-wide with no row.
  const session = async (start: "private" | null, preview = false) => {
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: owner,
      preview,
    });
    if (start !== null) {
      await db.insert(sessionShares).values({
        sessionId: id,
        ownerId: ws,
        workspaceId: ws,
        scope: start,
      });
    }
    return id;
  };
  const set = (
    sessionId: string,
    to:
      | { scope: "private" | "workspace" }
      | { scope: "people"; userIds: string[] }
      | { scope: "team"; teamIds: string[] },
  ) =>
    store().set({
      principal: by,
      ownerId: ws,
      workspaceId: ws,
      sessionId,
      scope: to.scope,
      userIds: "userIds" in to ? to.userIds : [],
      teamIds: "teamIds" in to ? to.teamIds : [],
      updatedBy: owner,
      receiptId: randomUUID(),
    });
  const row = async (sessionId: string) => ({
    share: await db
      .select({
        scope: sessionShares.scope,
        revision: sessionShares.revision,
        updatedBy: sessionShares.updatedBy,
      })
      .from(sessionShares)
      .where(eq(sessionShares.sessionId, sessionId)),
    targets: (
      await db
        .select({ id: sessionShareTargets.id })
        .from(sessionShareTargets)
        .where(eq(sessionShareTargets.sessionId, sessionId))
    ).length,
    receipts: (
      await db
        .select({ id: receipts.id })
        .from(receipts)
        .where(eq(receipts.operation, "share_session"))
    ).length,
  });

  test("private to the workspace, named people or a team is refused and changes nothing", async () => {
    const id = await session("private");
    const before = await row(id);
    expect(before.share).toEqual([
      { scope: "private", revision: 1, updatedBy: null },
    ]);
    for (const to of [
      { scope: "workspace" as const },
      { scope: "people" as const, userIds: [other] },
      { scope: "team" as const, teamIds: [team] },
    ]) {
      expect(await set(id, to)).toEqual({ outcome: "private_fixed" });
    }
    expect(await row(id)).toEqual(before);
    expect(await store().get(ws, id)).toMatchObject({
      scope: "private",
      revision: 1,
    });
  });

  test("a key's private session is refused the same, its admin asking", async () => {
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId: ws,
      managingTeamId: team,
      slug: "notes",
      name: "notes",
    });
    const keyId = randomUUID();
    await db.insert(apiKeys).values({
      id: keyId,
      keyHash: Buffer.from(randomUUID()),
      ownerId: ws,
      workspaceId: ws,
      kind: "agent",
      agentId,
      scopes: ["sessions:read"],
    });
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByApiKeyId: keyId,
    });
    await db.insert(sessionShares).values({
      sessionId: id,
      ownerId: ws,
      workspaceId: ws,
      scope: "private",
    });
    const admin = callerFor(
      {
        kind: "user",
        id: other,
        workspace_id: ws,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      randomUUID(),
    );
    expect(
      await store().set({
        principal: admin,
        ownerId: ws,
        workspaceId: ws,
        sessionId: id,
        scope: "workspace",
        userIds: [],
        teamIds: [],
        updatedBy: other,
        receiptId: randomUUID(),
      }),
    ).toEqual({ outcome: "private_fixed" });
  });

  test("a session no person started is not narrowed to private; one already so stays, and one taken over may be", async () => {
    const unstarted = async (start: "private" | null) => {
      const id = await session(start);
      await db
        .update(sessions)
        .set({ createdByUserId: null })
        .where(eq(sessions.id, id));
      return id;
    };
    const open = await unstarted(null);
    const before = await row(open);
    expect(await set(open, { scope: "private" })).toEqual({
      outcome: "no_starter",
    });
    expect(await row(open)).toEqual(before);
    // With a share row of its own the same.
    expect(
      await set(open, { scope: "people", userIds: [other] }),
    ).toMatchObject({ outcome: "changed" });
    expect(await set(open, { scope: "private" })).toEqual({
      outcome: "no_starter",
    });

    const kept = await unstarted("private");
    expect(await set(kept, { scope: "private" })).toMatchObject({
      outcome: "unchanged",
      share: { scope: "private" },
    });

    await db
      .update(sessions)
      .set({ createdByUserId: owner })
      .where(eq(sessions.id, open));
    expect(await set(open, { scope: "private" })).toMatchObject({
      outcome: "changed",
      share: { scope: "private" },
    });
  });

  test("private to private stays unchanged", async () => {
    const id = await session("private");
    expect(await set(id, { scope: "private" })).toMatchObject({
      outcome: "unchanged",
    });
  });

  test("a team session changes between the workspace, people and a team, narrows to private, and is then kept there", async () => {
    const id = await session(null);
    expect(await set(id, { scope: "team", teamIds: [team] })).toMatchObject({
      outcome: "changed",
      share: { scope: "team" },
    });
    expect(await set(id, { scope: "people", userIds: [other] })).toMatchObject({
      outcome: "changed",
      share: { scope: "people" },
    });
    expect(await set(id, { scope: "workspace" })).toMatchObject({
      outcome: "changed",
      share: { scope: "workspace" },
    });
    expect(await set(id, { scope: "private" })).toMatchObject({
      outcome: "changed",
      share: { scope: "private", revision: 4 },
    });
    expect(await set(id, { scope: "workspace" })).toEqual({
      outcome: "private_fixed",
    });
    expect((await row(id)).share).toEqual([
      { scope: "private", revision: 4, updatedBy: owner },
    ]);
  });

  test("a private session an earlier release widened stays widened and changes as a team session", async () => {
    const id = await session("private");
    // As the earlier release's share change left it.
    await db
      .update(sessionShares)
      .set({
        scope: "workspace",
        revision: 2,
        updatedBy: owner,
        updatedAt: new Date(),
      })
      .where(eq(sessionShares.sessionId, id));
    expect(await store().get(ws, id)).toMatchObject({
      scope: "workspace",
      revision: 2,
    });
    expect(await set(id, { scope: "team", teamIds: [team] })).toMatchObject({
      outcome: "changed",
      share: { scope: "team", revision: 3 },
    });
    expect(await set(id, { scope: "workspace" })).toMatchObject({
      outcome: "changed",
      share: { scope: "workspace", revision: 4 },
    });
  });

  test("a preview is still refused as a preview first", async () => {
    const id = await session("private", true);
    expect(await set(id, { scope: "workspace" })).toEqual({
      outcome: "preview_fixed",
    });
  });
});
