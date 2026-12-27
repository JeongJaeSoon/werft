import type {
  AuthorizationSubject,
  WorkspaceMcpStart,
} from "@werft-ai/contracts";
import {
  type AcceptSessionInput,
  type CallerLimit,
  type CallerLimitDimension,
  callerLimitDigest,
  callerLimitRefusal,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { recordCallerLimited, startReach } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases } from "../schema.ts";

/** What a turn keeps of its caller. */
export function callerRecord(
  limit: CallerLimit | null,
  subject: AuthorizationSubject | undefined,
) {
  return {
    // Kept with or without a limit, so one set on the channel later still
    // finds this turn's channel.
    callerChannel: subject?.surface.channel_id ?? null,
    callerLimitDigest: limit === null ? null : callerLimitDigest(limit),
  };
}

export async function agentOfRelease(
  tx: Database,
  releaseId: string,
): Promise<string | null> {
  const [row] = await tx
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId))
    .limit(1);
  return row?.agentId ?? null;
}

/**
 * What the caller limit, locked, refuses of a session about to start: the
 * same merge and the same coverage check as the service made. When a rule
 * moved since, this answer wins. A refusal is kept on record.
 */
export async function startLimitRefusal(
  tx: Database,
  input: AcceptSessionInput,
  held: {
    limit: CallerLimit | null;
    agentId: string | null;
    workspaceMcpStart: WorkspaceMcpStart | null;
  },
): Promise<CallerLimitDimension | null> {
  const { limit, agentId, workspaceMcpStart } = held;
  if (
    limit === null ||
    agentId === null ||
    input.agentReleaseId === undefined
  ) {
    return null;
  }
  const reach = await startReach(tx, {
    releaseId: input.agentReleaseId,
    workspaceMcpStart,
    githubPolicySource: input.githubPolicySource ?? "release",
    repositoryIds: [
      ...(typeof input.repository === "object" && input.repository !== null
        ? [input.repository.id]
        : []),
      ...(input.attachedRepositoryIds ?? []),
    ],
  });
  const dimension = reach === null ? null : callerLimitRefusal(limit, reach);
  if (dimension !== null && input.callerSubject !== undefined) {
    await recordCallerLimited(tx, {
      subject: input.callerSubject,
      ownerId: input.principal.ownerId,
      requestId: input.principal.requestId ?? "",
      agentId,
      releaseId: input.agentReleaseId,
      sessionId: null,
    });
  }
  return dimension;
}
