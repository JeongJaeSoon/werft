import { createHash } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import {
  agentIdOfRelease,
  agentStatusOfRelease,
  packagesEnabledOfRelease,
} from "../agents/index.ts";
import { DB_NOW } from "../db-clock.ts";
import { creatorOf } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { attempts, receipts, sessions, workerCredentials } from "../schema.ts";
import { insertReceipt, unlinkedReceipt } from "./receipt-writes.ts";

const DAY_MS = 86_400_000;

export type SessionPackagesSwitch = {
  enabled: boolean;
  /** Null for a session with no agent. */
  agentId: string | null;
  agentStatus: string | null;
};

/**
 * Whether the session's agent has the public package registries on, read
 * as it is now, with the agent a refusal names. A session with no agent has
 * no switch to turn on, and one whose agent is deleted or inactive has it off.
 */
export async function sessionPackagesSwitch(
  db: Database,
  sessionId: string,
): Promise<SessionPackagesSwitch> {
  const [row] = await db
    .select({
      enabled: packagesEnabledOfRelease(sessions.agentReleaseId),
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      agentStatus: agentStatusOfRelease(sessions.agentReleaseId),
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return {
    enabled: row?.enabled === true,
    agentId: row?.agentId ?? null,
    agentStatus: row?.agentStatus ?? null,
  };
}

export type PackageHoldReport = {
  /** sha256 of the packages token the refused request carried. */
  tokenHash: Uint8Array;
  registry: string;
  package: string;
  version: string;
  publishedAt: Date;
  minReleaseAgeDays: number;
};

export type PackageHoldOutcome =
  | { outcome: "recorded"; receiptId: string }
  | { outcome: "duplicate" }
  /** Unknown, revoked, expired, or a token of another purpose. */
  | { outcome: "invalid_token" };

/**
 * One attempt's hold of one release is one receipt, however often the
 * download is tried. RFC 9562 version 8 bits, or the receipt route would not
 * read it as an id.
 */
function receiptIdOf(attemptId: string, report: PackageHoldReport): string {
  const bytes = createHash("sha256")
    .update(
      [attemptId, report.registry, report.package, report.version].join("\0"),
    )
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Keeps a download the packages route refused for its release's age as a
 * failed `fetch_package` receipt on the session, in the shape a GitHub
 * Packages refusal has: who asked, the package and version, and why.
 */
export async function recordPackageHold(
  db: Database,
  report: PackageHoldReport,
): Promise<PackageHoldOutcome> {
  const [row] = await db
    .select({
      attemptId: workerCredentials.attemptId,
      sessionId: sessions.id,
      ownerId: sessions.ownerId,
      releaseId: sessions.agentReleaseId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      createdByUserId: sessions.createdByUserId,
      createdByApiKeyId: sessions.createdByApiKeyId,
    })
    .from(workerCredentials)
    .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
    .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
    .where(
      and(
        eq(workerCredentials.tokenHash, report.tokenHash),
        eq(workerCredentials.purpose, "packages"),
        isNull(workerCredentials.revokedAt),
        gt(workerCredentials.expiresAt, DB_NOW),
      ),
    )
    .limit(1);
  if (!row) return { outcome: "invalid_token" };
  const agentId = row.agentId ?? null;
  const publishedAt = report.publishedAt.toISOString();
  const availableAt = new Date(
    report.publishedAt.getTime() + report.minReleaseAgeDays * DAY_MS,
  ).toISOString();
  const id = receiptIdOf(row.attemptId, report);
  const inserted = await insertReceipt(
    db,
    unlinkedReceipt({
      id,
      ownerId: row.ownerId,
      // The worker's report of a hold: no request asked for the fetch.
      requestId: null,
      operation: "fetch_package",
      targetRef: { session_id: row.sessionId, turn_id: null, request_id: null },
      status: "failed",
      result: {
        attempt_id: row.attemptId,
        agent_id: agentId,
        release_id: row.releaseId,
        registry: report.registry,
        package: report.package,
        version: report.version,
        published_at: publishedAt,
        available_at: availableAt,
        min_release_age_days: report.minReleaseAgeDays,
        reason_code: "release_too_new",
      },
      error: {
        code: "FORBIDDEN",
        message: `${report.package}@${report.version} is held until ${availableAt}: releases are taken once they are ${report.minReleaseAgeDays} days old`,
      },
      actor: creatorOf(row, agentId),
    }),
  )
    .onConflictDoNothing()
    .returning({ id: receipts.id });
  return inserted.length === 0
    ? { outcome: "duplicate" }
    : { outcome: "recorded", receiptId: id };
}
