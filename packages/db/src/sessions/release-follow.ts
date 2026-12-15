import {
  RELEASE_UNAPPLIED_REASONS,
  type ReleaseUnappliedReason,
} from "@werft-ai/contracts";
import { type ClaimCatalog, placementRefusal } from "@werft-ai/platform";
import { and, asc, eq, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  enqueueReleaseUnappliedNotices,
  lockUnboundRefs,
} from "../access-control/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  sessions,
  turnContinuations,
  turns,
} from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import { earlierConfigs } from "./legacy-configs.ts";
import { recordEvent } from "./session-events.ts";
import {
  type SessionSpecPin,
  sessionPinFromRelease,
} from "./session-spec-pin.ts";
import { queuedTurnLimitedOn } from "./turn-caller-limit.ts";

const held = alias(agentReleases, "held_release");

type ActiveRelease = {
  spec_source: unknown;
  runtime_spec: unknown;
  spec_source_digest: unknown;
  spec_digest: unknown;
  heldSource: unknown;
};

/**
 * The pin the active release gives the session, or why it gets none. The
 * checks are a new session's on that release, but its repository: that is the
 * session's own and no release brings another.
 */
function pinOnActive(
  session: Pick<SessionRow, "model" | "runtimeSpec">,
  active: ActiveRelease,
  runnable: ClaimCatalog,
): { pin: SessionSpecPin; model: string } | ReleaseUnappliedReason {
  const named = sessionPinFromRelease(active, null);
  if (named === null) return "spec_unverified";
  const source = named.specSource;
  const offered =
    runnable.connections.find(({ id }) => id === source.connection.id)
      ?.models ?? [];
  // A session on its release's own model follows the release's model. Any
  // other was its requester's choice and stays while the connection offers it.
  const heldModel = (active.heldSource as { model?: unknown } | null)?.model;
  const model =
    session.model !== null &&
    session.model !== heldModel &&
    offered.includes(session.model)
      ? session.model
      : source.model;
  const pin =
    model === source.model ? named : sessionPinFromRelease(active, model);
  if (pin === null) return "spec_unverified";
  // A transcript resumes only on the engine that wrote it.
  const runs = (session.runtimeSpec?.runtime as { kind?: unknown } | undefined)
    ?.kind;
  if (source.runtime.kind !== runs) return "engine_changed";
  const refusal = placementRefusal(
    {
      connectionId: source.connection.id,
      model,
      runtime: source.runtime,
      repository: null,
    },
    runnable,
  );
  if (refusal !== null && refusal !== "repository_moved") return refusal;
  return { pin, model };
}

/**
 * At a turn boundary, pins the session to its agent's active release when
 * that is another than the one it holds: the turn about to start, and every
 * one after it, runs the agent's settings as they are now. The caller holds
 * the session's row lock, and no attempt is running a turn of it.
 *
 * Never a preview session, which tries one release, and never while the
 * turn first in line carries on a parked one: that is the later part of a
 * turn the held release began, and its grants are for that release's tools.
 *
 * A release the session cannot run leaves it as it is: it carries on with the
 * release it holds, and its thread is told once for that release. Every
 * boundary asks again, so the release applies at the first turn after what
 * held it back was put right.
 *
 * Gives the row as the pin left it, or null when the session keeps the
 * release it holds.
 */
export async function followActiveRelease(
  tx: Database,
  session: SessionRow,
  runnable: ClaimCatalog,
  now: Date,
): Promise<SessionRow | null> {
  if (session.preview || session.agentReleaseId === null) return null;
  const [active] = await tx
    .select({
      id: agentReleases.id,
      spec_source: agentReleases.specSource,
      runtime_spec: agentReleases.runtimeSpec,
      spec_source_digest: agentReleases.specSourceDigest,
      spec_digest: agentReleases.specDigest,
      heldSource: held.specSource,
      workspaceId: agents.workspaceId,
    })
    .from(held)
    .innerJoin(agents, eq(agents.id, held.agentId))
    .innerJoin(agentReleases, eq(agentReleases.id, agents.activeReleaseId))
    .where(
      and(eq(held.id, session.agentReleaseId), ne(agentReleases.id, held.id)),
    )
    .limit(1);
  if (active === undefined) return null;
  const [next] = await tx
    .select({ parked: turnContinuations.parkedTurnId })
    .from(turns)
    .leftJoin(turnContinuations, eq(turnContinuations.turnId, turns.id))
    .where(and(eq(turns.sessionId, session.id), eq(turns.status, "queued")))
    .orderBy(asc(turns.sequence))
    .limit(1);
  if (next !== undefined && next.parked !== null) return null;

  const placed = pinOnActive(session, active, runnable);
  // The names the session itself holds, on the active release's card: what a
  // message to the session is refused for.
  const unbound =
    typeof placed === "string"
      ? []
      : await lockUnboundRefs(tx, {
          workspaceId: active.workspaceId,
          releaseId: active.id,
          sessionId: session.id,
        });
  // A turn already in line was let in against the release the session holds.
  // While the active one reaches what a requester in line may not, the
  // session keeps the release those turns were let in for.
  const judged =
    unbound.length > 0
      ? "credential_unbound"
      : typeof placed !== "string" &&
          (await queuedTurnLimitedOn(tx, session.id, active.id))
        ? "caller_limited"
        : placed;
  if (typeof judged === "string") {
    // Once for the release: a boundary that meets it again, for this reason
    // or another, writes nothing and tells no one.
    if (session.releaseUnappliedId !== active.id) {
      await tx
        .update(sessions)
        .set({ releaseUnappliedId: active.id, releaseUnappliedReason: judged })
        .where(eq(sessions.id, session.id));
      await enqueueReleaseUnappliedNotices(tx, {
        sessionId: session.id,
        releaseId: active.id,
        reason: judged,
      });
    }
    return null;
  }
  // The release, the four spec columns and the model in one statement
  // (`sessions_pin_required`), with the config the session ran until now
  // kept for the checkpoints made under it.
  const [moved] = await tx
    .update(sessions)
    .set({
      agentReleaseId: active.id,
      model: judged.model,
      ...judged.pin,
      legacyRuntimeConfigs: await earlierConfigs(tx, session.id),
      releaseUnappliedId: null,
      releaseUnappliedReason: null,
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id))
    .returning();
  if (moved === undefined) return null;
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: "agent_release_changed",
      from: session.agentReleaseId,
      to: active.id,
    },
    turnRowId: null,
    now: await dbNow(tx),
  });
  return moved;
}

/**
 * Whether a worker asking for its next turn goes instead of being handed it.
 * A worker runs the config its claim gave it, so it goes when this boundary
 * pins the session to another release, and when the session already names
 * another than the attempt claimed on: an earlier poll pinned it. The next
 * claim runs the turn. A caller that sends no catalog follows nothing.
 */
export async function leavesForRelease(
  tx: Database,
  session: SessionRow,
  attempt: { agentReleaseId: string | null },
  runnable: ClaimCatalog | undefined,
  now: Date,
): Promise<boolean> {
  if (runnable === undefined) return false;
  return (
    (await followActiveRelease(tx, session, runnable, now)) !== null ||
    (attempt.agentReleaseId !== null &&
      attempt.agentReleaseId !== session.agentReleaseId)
  );
}

/**
 * How the release a session holds stands against its agent's active one, as
 * the session's response says it. The reason is of the release active now: one
 * kept from a release activated before it says nothing of this one.
 */
export function releaseStanding(
  session: Pick<SessionRow, "releaseUnappliedId" | "releaseUnappliedReason">,
  release: { releaseId: string; activeReleaseId: string | null },
): {
  release_is_active: boolean;
  release_unapplied_reason: ReleaseUnappliedReason | null;
} {
  return {
    release_is_active: release.activeReleaseId === release.releaseId,
    release_unapplied_reason:
      session.releaseUnappliedId === release.activeReleaseId
        ? (RELEASE_UNAPPLIED_REASONS.find(
            (reason) => reason === session.releaseUnappliedReason,
          ) ?? null)
        : null,
  };
}
