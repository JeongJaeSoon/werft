import { createHash } from "node:crypto";
import type { PackageHoldOutcome, PackageHoldReport } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import {
  agentIdOfRelease,
  agentStatusOfRelease,
  packagesEnabledOfRelease,
} from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { receipts, sessions } from "../schema.ts";
import {
  creatorOf,
  insertReceipt,
  unlinkedReceipt,
} from "../sessions/index.ts";
import { sessionOfPackagesToken } from "./packages-token.ts";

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

/**
 * One attempt's hold of one release is one receipt, however often the
 * download is tried. RFC 9562 version 8 bits, or the receipt route would not
 * read it as an id.
 */
function receiptIdOf(attemptId: string, report: PackageHoldReport): string {
  const of = [attemptId, report.registry, report.package, report.version];
  // Known to be malicious only after it was held for its age: two receipts.
  if ("advisoryId" in report) of.push("known_malware");
  const bytes = createHash("sha256")
    .update(of.join("\0"))
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Why it was refused, for the receipt's result and its message. */
function refusalOf(report: PackageHoldReport) {
  if ("advisoryId" in report) {
    const what =
      report.version === "*"
        ? report.package
        : `${report.package}@${report.version}`;
    return {
      result: { advisory_id: report.advisoryId, reason_code: "known_malware" },
      message: `${what} is known to be malicious (${report.advisoryId})`,
    };
  }
  const { publishedAt, minReleaseAgeDays: days } = report;
  if (publishedAt === null) {
    return {
      result: {
        published_at: null,
        available_at: null,
        min_release_age_days: days,
        reason_code: "release_too_new",
      },
      message: `${report.package}@${report.version} is held: releases are taken once they are ${days} days old, and the registry does not say when it was published`,
    };
  }
  const availableAt = new Date(
    publishedAt.getTime() + days * DAY_MS,
  ).toISOString();
  return {
    result: {
      published_at: publishedAt.toISOString(),
      available_at: availableAt,
      min_release_age_days: days,
      reason_code: "release_too_new",
    },
    message: `${report.package}@${report.version} is held until ${availableAt}: releases are taken once they are ${days} days old`,
  };
}

/**
 * Keeps a download the packages route refused, for its release's age or as
 * known to be malicious, as a failed `fetch_package` receipt on the session,
 * in the shape a GitHub Packages refusal has: who asked, the package and
 * version, and why.
 */
export async function recordPackageHold(
  db: Database,
  report: PackageHoldReport,
): Promise<PackageHoldOutcome> {
  const row = await sessionOfPackagesToken(db, report.tokenHash, {
    ended: "refused",
  });
  if (row === null) return { outcome: "invalid_token" };
  const agentId = row.agentId ?? null;
  const why = refusalOf(report);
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
        ...why.result,
      },
      error: { code: "FORBIDDEN", message: why.message },
      actor: creatorOf(row, agentId),
    }),
  )
    .onConflictDoNothing()
    .returning({ id: receipts.id });
  return inserted.length === 0
    ? { outcome: "duplicate" }
    : { outcome: "recorded", receiptId: id };
}
