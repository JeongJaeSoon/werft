import { randomUUID } from "node:crypto";
import {
  type EnvironmentBuildStore,
  hashToken,
  type RunningEnvironment,
} from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { endEnvironmentBuild } from "./build-end.ts";
import { factsOf, readEnvironments } from "./facts.ts";
import { environmentBuilds, repositoryEnvironments } from "./schema.ts";

const RUNNING = {
  id: environmentBuilds.id,
  operationId: environmentBuilds.operationId,
  image: environmentBuilds.image,
  state: environmentBuilds.state,
  claimed: sql<boolean>`${environmentBuilds.claimedAt} IS NOT NULL`,
  fetched: sql<boolean>`${environmentBuilds.fetchedAt} IS NOT NULL`,
  reportedAt: environmentBuilds.reportedAt,
  startedAt: environmentBuilds.startedAt,
};

/** What the scheduler runs preparations with. */
export const createPostgresEnvironmentBuildStore = (
  db: Database,
): EnvironmentBuildStore => ({
  async standing() {
    const [row] = await db
      .select(RUNNING)
      .from(environmentBuilds)
      .where(isNull(environmentBuilds.releasedAt));
    return row ?? null;
  },

  async candidates(under) {
    await db
      .update(repositoryEnvironments)
      .set({ image: under.image })
      .where(
        or(
          isNull(repositoryEnvironments.image),
          ne(repositoryEnvironments.image, under.image),
        ),
      );
    const found = await readEnvironments(
      db,
      sql`e.plan IS NOT NULL AND jsonb_array_length(e.plan -> 'commands') > 0`,
    );
    return found.flatMap((one) => factsOf(one, under));
  },

  async start(facts, { image, stops }) {
    const id = randomUUID();
    const [row] = await db
      .insert(environmentBuilds)
      .values({
        id,
        workspaceId: facts.workspaceId,
        repositoryId: facts.repositoryId,
        commitSha: facts.commitSha,
        plan: facts.plan,
        baseHash: facts.baseHash,
        image,
        stops,
        operationId: `environment-${id}`,
      })
      .onConflictDoNothing()
      .returning(RUNNING);
    return (row satisfies RunningEnvironment | undefined) ?? null;
  },

  async issueNonce(id) {
    const nonce = mint("launchToken");
    const [row] = await db
      .update(environmentBuilds)
      .set({ nonceHash: hashToken(nonce) })
      .where(
        and(
          eq(environmentBuilds.id, id),
          eq(environmentBuilds.state, "running"),
          isNull(environmentBuilds.claimedAt),
        ),
      )
      .returning({ id: environmentBuilds.id });
    if (row === undefined) throw new Error(`Preparation ${id} has ended`);
    return nonce;
  },

  async nonceHash(id) {
    const [row] = await db
      .select({ hash: environmentBuilds.nonceHash })
      .from(environmentBuilds)
      .where(eq(environmentBuilds.id, id));
    return row?.hash ?? null;
  },

  end: (id, state) => endEnvironmentBuild(db, id, state),

  async released(id) {
    await db
      .update(environmentBuilds)
      .set({ releasedAt: DB_NOW })
      .where(eq(environmentBuilds.id, id));
  },
});
