import { createHash } from "node:crypto";
import { TOLD_ERRORS_MAX, type ToldError } from "@werft-ai/contracts";
import { agentErrorIdOf } from "@werft-ai/contracts/agent-error";
import type { ToldErrorStore } from "@werft-ai/platform";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, toldErrors, workerCredentials } from "../schema.ts";

/** The egress tokens whose requests an agent's own commands and tools make. */
const AGENT_PURPOSES = ["egress_report", "packages", "repository", "mcp"];

/** What a connection made later puts right. */
const UNREACHED_CODES = [
  "address_certificate_unverified",
  "address_not_connected",
  "address_not_resolved",
  "address_unreached",
];

const digestOf = ({ error, names }: ToldError) =>
  createHash("sha256")
    .update(JSON.stringify([error.code, error.message, names]))
    .digest();

/** ToldErrorStore over its one table. */
export function createPostgresToldErrors(db: Database): ToldErrorStore {
  const keep: ToldErrorStore["keep"] = async (attempt, told) => {
    // One statement cannot write a row twice: of two alike, the later stays.
    const rows = new Map(
      told.map(({ error, names }) => {
        const digest = digestOf({ error, names });
        const row = {
          sessionId: attempt.sessionId,
          attemptId: attempt.attemptId,
          digest,
          error,
          names: [...names],
          at: DB_NOW,
        };
        return [digest.toString("hex"), row];
      }),
    );
    if (rows.size === 0) return;
    await db
      .insert(toldErrors)
      .values([...rows.values()])
      .onConflictDoUpdate({
        target: [toldErrors.sessionId, toldErrors.digest],
        set: {
          attemptId: attempt.attemptId,
          error: sql`excluded.error`,
          at: DB_NOW,
        },
      });
  };
  return {
    keep,

    async keepByToken(tokenHash, told, reached = []) {
      const [attempt] = await db
        .select({ attemptId: attempts.id, sessionId: attempts.sessionId })
        .from(workerCredentials)
        .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
        .where(
          and(
            eq(workerCredentials.tokenHash, tokenHash),
            inArray(workerCredentials.purpose, AGENT_PURPOSES),
            isNull(workerCredentials.revokedAt),
            gt(workerCredentials.expiresAt, DB_NOW),
          ),
        );
      if (attempt === undefined) return false;
      if (reached.length > 0) {
        await db
          .delete(toldErrors)
          .where(
            and(
              eq(toldErrors.attemptId, attempt.attemptId),
              inArray(sql`${toldErrors.error} ->> 'code'`, UNREACHED_CODES),
              or(...reached.map((host) => eq(toldErrors.names, [host]))),
            ),
          );
      }
      await keep(attempt, told);
      return true;
    },

    async ofAttempt(attemptId, sinceMs) {
      const rows = await db
        .select()
        .from(toldErrors)
        .where(
          and(
            eq(toldErrors.attemptId, attemptId),
            gt(
              toldErrors.at,
              sql`${DB_NOW} - ${sinceMs}::int * interval '1 millisecond'`,
            ),
          ),
        )
        .orderBy(desc(toldErrors.at))
        .limit(TOLD_ERRORS_MAX);
      return rows.reverse().map(({ id, error, names }) => ({
        error: { ...error, id: error.id ?? agentErrorIdOf(id) },
        names,
      }));
    },
  };
}
