// Test fixtures only: a workspace whose sessions take public packages, some of
// them shared with the owner who reads and some not.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Caller, SessionViewer } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  attempts,
  catalogRepositories,
  sessionShares,
  sessions,
  workerCredentials,
} from "../schema.ts";
import { joinFixtureTeam } from "./fixture-team.ts";
import { idOf, person } from "./people.ts";
import { queuedSession } from "./sessions.ts";
import { fixtureRelease } from "./spec-pins.ts";

export type PackagesWorld = {
  workspaceId: string;
  releaseId: string;
  agentId: string;
  owner: Caller;
  ownerUserId: string;
  /** Another owner, who started the sessions. */
  starter: Caller;
  /** The owner, as the policy judges them. */
  viewer: SessionViewer;
};

export async function packagesWorld(db: Database): Promise<PackagesWorld> {
  const workspaceId = randomUUID();
  const releaseId = await fixtureRelease(db, workspaceId);
  const owner = await person(db, workspaceId, "owner");
  const starter = await person(db, workspaceId, "owner");
  for (const one of [owner, starter]) {
    await joinFixtureTeam(db, workspaceId, idOf(one));
  }
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  const agentId = release?.agentId as string;
  return {
    workspaceId,
    releaseId,
    agentId,
    owner,
    ownerUserId: idOf(owner),
    starter,
    viewer: { userId: idOf(owner), apiKeyId: null, agentIds: [agentId] },
  };
}

/** A repository of the catalog, which any workspace may name. */
export async function packagesRepository(
  db: Database,
  id: string,
): Promise<string> {
  await db.insert(catalogRepositories).values({
    id,
    owner: "acme",
    name: id,
    url: `https://example.invalid/acme/${id}.git`,
    branch: "main",
    authKind: "none",
    source: "console",
  });
  return id;
}

/**
 * A session of the starter with a packages token. A `private` one is theirs
 * alone, so the owner does not see it.
 */
export async function packagesSession(
  db: Database,
  world: PackagesWorld,
  {
    seen,
    repositoryId,
    title,
  }: { seen: boolean; repositoryId?: string; title?: string },
): Promise<{ sessionId: string; attemptId: string; tokenHash: Uint8Array }> {
  const sessionId = await queuedSession(db, {
    principal: world.starter,
    agentReleaseId: world.releaseId,
  });
  await db
    .update(sessions)
    .set({
      title: title ?? "session",
      ...(repositoryId !== undefined && { repositoryId }),
    })
    .where(eq(sessions.id, sessionId));
  if (!seen) {
    await db.insert(sessionShares).values({
      sessionId,
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      scope: "private",
      revision: 1,
    });
  }
  const attemptId = `att-${sessionId}`;
  const tokenHash = new Uint8Array(
    createHash("sha256").update(randomBytes(24)).digest(),
  );
  await db.transaction(async (tx) => {
    // The attempt's execution is not under test.
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.insert(attempts).values({
      id: attemptId,
      sessionId,
      executionId: `exec-${sessionId}`,
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "running",
      leaseExpiresAt: new Date(Date.now() + 3_600_000),
    });
    await tx.insert(workerCredentials).values({
      tokenHash,
      attemptId,
      purpose: "packages",
      binding: "public",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  });
  return { sessionId, attemptId, tokenHash };
}
