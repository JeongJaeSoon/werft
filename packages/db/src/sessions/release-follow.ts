import {
  canonicalJsonOfJson,
  LOST_WORKER_TURN_REASONS,
  RELEASE_UNAPPLIED_REASONS,
  type ReleaseUnappliedReason,
  type RuntimeKind,
  type SessionExtension,
  TURN_STORAGE_UNAVAILABLE_REASON,
  type WorkspaceMcpStart,
} from "@werft-ai/contracts";
import {
  type ClaimCatalog,
  placementRefusal,
  type SkillCallingOf,
  sessionExtensionsOf,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  type SessionStarts,
  sessionStartsNow,
} from "../access-control/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  createPostgresExtensionBundleStore,
  type SessionMcpTurn,
} from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  events,
  sessions,
  turnContinuations,
  turns,
} from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import { earlierConfigs, pinnedExtensionsOf } from "./legacy-configs.ts";
import { recordEvent } from "./session-events.ts";
import { nextMcpTurn, type SessionPlaceNow } from "./session-mcp-audience.ts";
import {
  type SessionSpecPin,
  sessionPinFromRelease,
} from "./session-spec-pin.ts";
import { START_FRESH_REASON } from "./status-sets.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";
import { queuedTurnLimitedOn } from "./turn-caller-limit.ts";
import { sameWorkspaceMcpServers } from "./workspace-mcp-egress.ts";

const held = alias(agentReleases, "held_release");

type ActiveRelease = {
  spec_source: unknown;
  runtime_spec: unknown;
  spec_source_digest: unknown;
  spec_digest: unknown;
  heldSource: unknown;
};

function runtimeKindOf(session: Pick<SessionRow, "runtimeSpec">): unknown {
  return (session.runtimeSpec?.runtime as { kind?: unknown } | undefined)?.kind;
}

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
  if (source.runtime.kind !== runtimeKindOf(session)) return "engine_changed";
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

/** What this host gives a turn boundary to judge the agent's settings by. */
export type FollowHost = {
  runnable: ClaimCatalog;
  skillCalling?: SkillCallingOf | undefined;
  /**
   * Nothing is followed unless the release moved: what gives up on a
   * session this host cannot run, which a move of the skills or the starts
   * alone leaves as it is.
   */
  releaseMovedOnly?: boolean;
};

/** `github_policy_start` but its revision: a save of the same settings moves nothing. */
const githubStartApart = (start: unknown): string =>
  canonicalJsonOfJson(
    typeof start === "object" && start !== null
      ? { ...start, revision: null }
      : start,
  );

/**
 * What the starts taken again give the session anew: other rights, or only
 * other MCP servers or tools (`mcp`); null for neither.
 */
function startsMoveFrom(
  session: SessionRow,
  starts: SessionStarts,
): "rights" | "mcp" | null {
  if (
    githubStartApart(session.githubPolicyStart) !==
      githubStartApart(starts.githubPolicyStart) ||
    session.callerLimitDigest !== starts.callerLimitDigest
  ) {
    return "rights";
  }
  return sameWorkspaceMcpServers(
    session.workspaceMcpStart,
    starts.workspaceMcpStart,
  )
    ? null
    : "mcp";
}

/** Whether an attempt has taken a turn of the session. */
async function hasRun(tx: Database, sessionId: string): Promise<boolean> {
  const [ran] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), isNotNull(turns.attemptId)))
    .limit(1);
  return ran !== undefined;
}

/**
 * A preview keeps what it started with, but its creation could not tell whose
 * MCP accounts its turns may use: until its first turn is taken, it is given
 * the tools of those on its own release.
 */
async function previewMcpStart(
  tx: Database,
  session: SessionRow,
  releaseId: string,
  nextTurn: SessionMcpTurn,
): Promise<SessionRow | null> {
  if (await hasRun(tx, session.id)) return null;
  const starts = await sessionStartsNow(tx, session, releaseId, nextTurn);
  if (
    starts === null ||
    starts === "caller_limited" ||
    sameWorkspaceMcpServers(session.workspaceMcpStart, starts.workspaceMcpStart)
  ) {
    return null;
  }
  const [moved] = await tx
    .update(sessions)
    .set({ workspaceMcpStart: starts.workspaceMcpStart })
    .where(eq(sessions.id, session.id))
    .returning();
  return moved ?? null;
}

/** Of a turn cut off: its thread is sent a notice in place of an answer. */
const NOTICE_ALONE_REASONS = [
  ...LOST_WORKER_TURN_REASONS,
  TURN_STORAGE_UNAVAILABLE_REASON,
  START_FRESH_REASON,
];

/**
 * Keeps on the turn about to start the servers its person has to sign in to
 * again before the session has them, for the line under its answer: each once
 * in the session until they do, which makes the connection another. A turn cut
 * off is told of by a notice alone, with no line under it: what it kept was
 * not said, and is the next one's to say while still due. A server that goes
 * without the agent's account is told of once to each who asks, and at every
 * turn a key asks for: its results may be read one by one.
 */
async function sayWhereToSignIn(
  tx: Database,
  sessionId: string,
  turnId: number | undefined,
  start: WorkspaceMcpStart | null,
): Promise<void> {
  if (turnId === undefined) return;
  const kepts = and(
    eq(turns.sessionId, sessionId),
    isNotNull(turns.signInAgain),
  );
  await tx
    .update(turns)
    .set({ signInAgain: null })
    .where(and(kepts, inArray(turns.terminalReason, NOTICE_ALONE_REASONS)));
  const due = [
    ...(start?.sign_in_again ?? []),
    ...(start?.agent_account_off ?? []),
  ];
  if (due.length === 0) return;
  const [turn] = await tx
    .select({ requesterId: turns.requesterId })
    .from(turns)
    .where(eq(turns.id, turnId));
  const before = await tx
    .select({
      turnId: turns.id,
      servers: turns.signInAgain,
      requesterId: turns.requesterId,
    })
    .from(turns)
    .where(kepts);
  const todoOf = (one: object) => ("todo" in one ? one.todo : null);
  const unsaid = due.filter((one) => {
    const todo = todoOf(one);
    return !before.some(
      ({ turnId: told, servers, requesterId }) =>
        (todo === null ||
          told === turnId ||
          (todo === "new_session" && requesterId === turn?.requesterId)) &&
        servers?.some(
          (said) =>
            said.id === one.id &&
            said.generation === one.generation &&
            todoOf(said) === todo,
        ),
    );
  });
  if (unsaid.length === 0) return;
  const kept = before.find((row) => row.turnId === turnId)?.servers ?? [];
  await tx
    .update(turns)
    .set({ signInAgain: [...kept, ...unsaid] })
    .where(eq(turns.id, turnId));
}

/** What a turn boundary reads of a session's place, and tells its thread by. */
export type FollowSources = SessionPlaceNow & { notices: SessionThreadNotices };

/**
 * The skills the agent gives a session on the active release now, as a new
 * session of it would start with; undefined when this host says nothing of
 * how its runtimes take skills.
 */
async function skillsOnActive(
  tx: Database,
  active: { workspaceId: string; agentId: string; effectiveTools: unknown },
  runtimeKind: RuntimeKind,
  skillCalling: SkillCallingOf | undefined,
): Promise<SessionExtension[] | ReleaseUnappliedReason | undefined> {
  if (skillCalling === undefined) return undefined;
  const tools = (active.effectiveTools as { tools?: unknown } | null)?.tools;
  const resolved = await sessionExtensionsOf(
    { store: createPostgresExtensionBundleStore(tx), skillCalling },
    {
      workspaceId: active.workspaceId,
      agentId: active.agentId,
      runtimeKind,
      tools: Array.isArray(tools) ? tools : [],
    },
  );
  return resolved.ok ? resolved.extensions : "skills_unresolved";
}

/**
 * At a turn boundary, pins the session to its agent's settings as they are
 * now when they are not the ones it holds: its agent's active release, the
 * skills the agent gives a session on it, and what a session started now
 * would take of its MCP servers, GitHub settings and caller limits
 * (`sessionStartsNow`). The turn about to start, and every one after it,
 * runs them; the turn that ran before ran what its claim gave it. A change
 * that narrows reaches a running turn at its next call already: here it
 * only leaves the lists. The caller holds the session's row lock, and no
 * attempt is running a turn of it.
 *
 * Never a preview session, which tries one release (`previewMcpStart`), and
 * never while the turn first in line carries on a parked one: that is the
 * later part of a turn the held settings began, and its grants are for their
 * tools.
 *
 * Settings the session cannot run leave it as it is: it carries on with what
 * it holds, and its thread is told once for that release. Every boundary
 * asks again, so the settings apply at the first turn after what held them
 * back was put right.
 *
 * `attemptId`, the attempt this boundary sends away, goes on the record of
 * the move. Gives the row as the pin left it, or null when the session keeps
 * what it holds.
 */
export async function followActiveRelease(
  tx: Database,
  sources: FollowSources,
  session: SessionRow,
  host: FollowHost,
  now: Date,
  attemptId?: string,
): Promise<SessionRow | null> {
  if (session.agentReleaseId === null) return null;
  const nextTurn = nextMcpTurn(tx, sources, session, attemptId);
  if (session.preview) {
    return host.releaseMovedOnly === true || attemptId !== undefined
      ? null
      : previewMcpStart(tx, session, session.agentReleaseId, nextTurn);
  }
  const [active] = await tx
    .select({
      id: agentReleases.id,
      spec_source: agentReleases.specSource,
      runtime_spec: agentReleases.runtimeSpec,
      spec_source_digest: agentReleases.specSourceDigest,
      spec_digest: agentReleases.specDigest,
      effectiveTools: agentReleases.effectiveTools,
      heldSource: held.specSource,
      workspaceId: agents.workspaceId,
      agentId: agents.id,
    })
    .from(held)
    .innerJoin(agents, eq(agents.id, held.agentId))
    .innerJoin(agentReleases, eq(agentReleases.id, agents.activeReleaseId))
    .where(eq(held.id, session.agentReleaseId))
    .limit(1);
  if (active === undefined) return null;
  const releaseMoved = active.id !== session.agentReleaseId;
  if (!releaseMoved && host.releaseMovedOnly === true) return null;
  const [next] = await tx
    .select({ id: turns.id, parked: turnContinuations.parkedTurnId })
    .from(turns)
    .leftJoin(turnContinuations, eq(turnContinuations.turnId, turns.id))
    .where(and(eq(turns.sessionId, session.id), eq(turns.status, "queued")))
    .orderBy(asc(turns.sequence))
    .limit(1);
  if (next !== undefined && next.parked !== null) return null;

  // The pin stays while the release does: only the skills and starts move.
  const placed = releaseMoved
    ? pinOnActive(session, active, host.runnable)
    : null;
  // A pin the release gives runs the engine the session runs (`pinOnActive`).
  const skills =
    typeof placed === "string"
      ? undefined
      : await skillsOnActive(
          tx,
          active,
          runtimeKindOf(session) as RuntimeKind,
          host.skillCalling,
        );
  const skillsMoved =
    Array.isArray(skills) &&
    canonicalJsonOfJson(skills) !==
      canonicalJsonOfJson(pinnedExtensionsOf(session));
  const starts =
    typeof placed === "string"
      ? null
      : await sessionStartsNow(tx, session, active.id, nextTurn);
  const taken = typeof starts === "object" ? starts : null;
  await sayWhereToSignIn(
    tx,
    session.id,
    next?.id,
    taken?.workspaceMcpStart ?? null,
  );
  const startsMove = taken === null ? null : startsMoveFrom(session, taken);
  const startsMoved = startsMove !== null;
  if (
    !releaseMoved &&
    !skillsMoved &&
    !startsMoved &&
    skills !== "skills_unresolved" &&
    starts !== "caller_limited"
  ) {
    // What held it back was put right back to what it holds: nothing holds
    // the release it runs back any more.
    if (session.releaseUnappliedId === active.id) {
      await tx
        .update(sessions)
        .set({ releaseUnappliedId: null, releaseUnappliedReason: null })
        .where(eq(sessions.id, session.id));
    }
    return null;
  }
  let judged = typeof placed === "string" ? placed : skills;
  if (starts === "caller_limited" && typeof judged !== "string") {
    judged = starts;
  }
  // The turns in line were let in against what the session holds: while
  // what it would hold reaches what a requester in line may not, it keeps
  // what those turns were let in for.
  if (
    typeof judged !== "string" &&
    (releaseMoved || startsMoved) &&
    (await queuedTurnLimitedOn(tx, session.id, {
      agentReleaseId: active.id,
      ...(taken === null
        ? {}
        : {
            workspaceMcpStart: taken.workspaceMcpStart,
            githubPolicyStart: taken.githubPolicyStart,
            callerLimit: taken.callerLimit,
          }),
    }))
  ) {
    judged = "caller_limited";
  }
  if (typeof judged === "string") {
    // Once for the release: a boundary that meets it again, for this reason
    // or another, writes nothing and tells no one.
    if (session.releaseUnappliedId !== active.id) {
      await tx
        .update(sessions)
        .set({ releaseUnappliedId: active.id, releaseUnappliedReason: judged })
        .where(eq(sessions.id, session.id));
      await sources.notices.enqueueReleaseUnappliedNotices(tx, {
        sessionId: session.id,
        releaseId: active.id,
        reason: judged,
      });
    }
    return null;
  }
  // The release, the four spec columns and the model in one statement
  // (`sessions_pin_required`), with the skills, the starts and the config
  // the session ran until now kept for the checkpoints made under it.
  const [moved] = await tx
    .update(sessions)
    .set({
      ...(placed === null || typeof placed === "string"
        ? {}
        : { agentReleaseId: active.id, model: placed.model, ...placed.pin }),
      ...(judged === undefined ? {} : { extensions: judged }),
      ...(taken === null
        ? {}
        : {
            workspaceMcpStart: taken.workspaceMcpStart,
            githubPolicyStart: taken.githubPolicyStart,
            callerLimit: taken.callerLimit,
            callerLimitDigest: taken.callerLimitDigest,
          }),
      legacyRuntimeConfigs: await earlierConfigs(tx, session.id),
      releaseUnappliedId: null,
      releaseUnappliedReason: null,
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id))
    .returning();
  if (moved === undefined) return null;
  const onlyMcp = !releaseMoved && !skillsMoved && startsMove === "mcp";
  // No turn ran on the tools it was made with, before its place was known:
  // to whoever reads the session nothing changed.
  if (onlyMcp && attemptId === undefined && !(await hasRun(tx, session.id))) {
    return moved;
  }
  // The models go on the record only when they differ: the release ids alone
  // tell a reader nothing of what the session runs from here on.
  const modelMoved =
    placed !== null &&
    typeof placed !== "string" &&
    session.model !== null &&
    placed.model !== session.model;
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: "agent_release_changed",
      from: session.agentReleaseId,
      to: active.id,
      ...(modelMoved
        ? { from_model: session.model, to_model: placed.model }
        : {}),
      ...(onlyMcp ? { only: "mcp" } : {}),
    },
    turnRowId: null,
    ...(attemptId === undefined ? {} : { attemptId }),
    now: await dbNow(tx),
  });
  return moved;
}

/**
 * Whether a worker asking for its next turn goes instead of being handed it.
 * A worker runs the config its claim gave it, so it goes when this boundary
 * pins the session to other settings, and when an earlier poll of its own
 * did, whose answer it never got: the session names another release than
 * the attempt claimed on, or the move names the attempt. The next claim runs
 * the turn. A caller that sends no catalog follows nothing.
 */
export async function leavesForRelease(
  tx: Database,
  sources: FollowSources,
  session: SessionRow,
  attempt: { id: string; agentReleaseId: string | null },
  host: Partial<FollowHost>,
  now: Date,
): Promise<boolean> {
  const { runnable } = host;
  if (runnable === undefined) return false;
  if (
    (await followActiveRelease(
      tx,
      sources,
      session,
      { runnable, skillCalling: host.skillCalling },
      now,
      attempt.id,
    )) !== null ||
    (attempt.agentReleaseId !== null &&
      attempt.agentReleaseId !== session.agentReleaseId)
  ) {
    return true;
  }
  const [sentAway] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.sessionId, session.id),
        eq(events.attemptId, attempt.id),
        eq(events.type, "system"),
        sql`${events.payload}->>'subtype' = 'agent_release_changed'`,
      ),
    )
    .limit(1);
  return sentAway !== undefined;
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
  settings_is_active: boolean;
  settings_unapplied_reason: ReleaseUnappliedReason | null;
} {
  return {
    settings_is_active: release.activeReleaseId === release.releaseId,
    settings_unapplied_reason:
      session.releaseUnappliedId === release.activeReleaseId
        ? (RELEASE_UNAPPLIED_REASONS.find(
            (reason) => reason === session.releaseUnappliedReason,
          ) ?? null)
        : null,
  };
}
