import {
  type RequesterAuth,
  requesterAuthSchema,
  saveBlockLine,
} from "@werft-ai/contracts";
import { type MemorySaving, UPDATE_NOT_SAVED } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { endedByUpdateLine } from "../action/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import { dbNow } from "../db-clock.ts";
import { type MemoryReaders, tellUnsavedFiles } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, turns } from "../schema.ts";
import { agentsNamedIn } from "./agent-names.ts";
import { agentsMdAtHandOut } from "./agents-md-turns.ts";
import { type AskerKindParticipation, askerNow } from "./asker-now.ts";
import { contextCoverage } from "./context-gap.ts";
import {
  deliveredTurnInput,
  type EditedWords,
  type InputSources,
  workLeftUnsaved,
} from "./cut-off-input.ts";
import {
  type CutTurnRequesterParticipation,
  requesterStands,
} from "./cut-turn-retry.ts";
import { type AttemptRow, leaseHeld, type SessionRow } from "./fence.ts";
import {
  handedOther,
  heldByWorker,
  memoryNow,
  NO_MEMORY,
} from "./memory-turns.ts";
import { cancelQueuedInput, revokedTurn, stoppedBy } from "./queued-input.ts";
import { deniedLine } from "./request-denial.ts";
import { agentIsDeleted } from "./runnable-gates.ts";
import { saveBlockOfRow } from "./save-block-row.ts";
import { carriedInput, hearsFromTheStart } from "./session-carries.ts";
import { settleStatus } from "./session-events.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import { nameTakenAlong, takenAlongLine } from "./taken-along.ts";
import { talkToldFirst } from "./talk-told.ts";
import { neverGiven } from "./unstarted-request.ts";
import type { WebAddressBox } from "./web-address-key.ts";
import { keepSentAddresses } from "./web-addresses.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

export type HandoffSources = InputSources &
  Pick<
    SessionSourceParticipation,
    | "alsoInheriting"
    | "directSourceDeletedAt"
    | "directSourceHidden"
    | "remindersToldWith"
  > &
  Pick<SessionPlaceParticipation, "place"> &
  MemoryReaders &
  CutTurnRequesterParticipation &
  AskerKindParticipation & {
    /**
     * What others' own sessions posted in the session's threads since the last
     * turn its engine holds: one the save has (`through`), or one this attempt
     * ran. Else the posts of its own, of any earlier turn, that an emergency
     * stop kept from its thread.
     */
    threadPosts: (
      tx: Database,
      turn: { sessionId: string; sequence: number },
      held: { attemptId: string; through: number },
    ) => Promise<string | null>;
    /** What the session handed on that was stopped since its last turn. */
    stoppedHandoffs: (
      tx: Database,
      turn: { sessionId: string; sequence: number },
    ) => Promise<string | null>;
    /** Which MCP servers the turn has no account for, and what to do then. */
    absentConnections: (
      tx: Database,
      turn: { sessionId: string; sequence: number },
      attemptId: string,
    ) => Promise<string | null>;
    /** Which language to answer the turn in, where that needs saying. */
    askedLanguage: (
      tx: Database,
      turn: typeof turns.$inferSelect,
    ) => Promise<string | null>;
  };

/**
 * A turn that a wait or another agent's words began, with the person it
 * carries on as they are now, not as they were when they asked: `turn` keeps
 * it, for all that reads their kind while it runs, and `judged` is what they
 * are judged on.
 */
async function wokenTurnNow(
  tx: Database,
  sources: AskerKindParticipation,
  workspaceId: string | null,
  turn: typeof turns.$inferSelect,
) {
  const auth = requesterAuthSchema.safeParse(turn.requesterAuth).data;
  if (auth?.method === "slack_link" && auth.via !== undefined) {
    const { root, known } = await askerNow(
      tx,
      workspaceId,
      {
        requester_kind: turn.requesterKind,
        requester_id: turn.requesterId,
        requester_auth: auth,
        via: [],
      },
      sources,
    );
    // Unknown, they are judged as in a message of their own.
    if (!known || root.requester_auth === auth) return { turn, judged: turn };
    const requesterAuth = root.requester_auth;
    await tx.update(turns).set({ requesterAuth }).where(eq(turns.id, turn.id));
    const now = { ...turn, requesterAuth };
    return { turn: now, judged: now };
  }
  if (
    auth?.method !== "wait" &&
    auth?.method !== "follow_up" &&
    auth?.method !== "github_mention" &&
    auth?.method !== "person_routine"
  ) {
    return { turn, judged: turn };
  }
  const now = await askerNow(tx, workspaceId, auth.root, sources);
  if (now.root === auth.root) return { turn, judged: turn };
  const requesterAuth: RequesterAuth = { ...auth, root: now.root };
  await tx.update(turns).set({ requesterAuth }).where(eq(turns.id, turn.id));
  return {
    turn: { ...turn, requesterAuth },
    judged: { ...turn, requesterAuth: { ...auth, root: now.judged } },
  };
}

/**
 * What goes ahead of every input while another organization shares, or is
 * invited to, a Slack channel the session answers in. Said each turn: a
 * restored engine may not hold the one it was said in before.
 */
const SHARED_CHANNEL_LINE =
  "The Slack channel your answers go to is shared with another organization, or an invitation to one is pending. Do not put into your answers what you read elsewhere before it was shared.";

async function answersOutside(
  tx: Database,
  sources: HandoffSources,
  session: SessionRow,
): Promise<boolean> {
  if (session.agentReleaseId === null) return false;
  const [release] = await tx
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, session.agentReleaseId));
  if (release === undefined) return false;
  const place = await sources.place(tx, {
    sessionId: session.id,
    agentId: release.agentId,
    parentConversationId: session.parentConversationId,
  });
  return place === "external";
}

/**
 * What goes ahead of an input whose session was handed memory before that this
 * turn is not: the engine's transcript still lists its files. Said each turn,
 * as SHARED_CHANNEL_LINE is.
 */
export const WITHDRAWN_MEMORY_LINE =
  "Some of the memory you were given earlier in this session is not given to you now. Do not use it, and do not mention its files, their names or descriptions, or that it exists.";

/**
 * What goes ahead of an input whose turn saves nothing to the agent's memory,
 * so that it is never said to be saved. It gives no reason, and has none
 * given: why would tell of who spoke here, or of memory kept for others. A
 * package update's is no secret to who reads the session.
 */
export function unsavedMemoryLine(
  saving: MemorySaving | null,
  place: "thread" | "session",
): string | null {
  if (saving === null || saving === "here") return null;
  if (saving === "update") return UPDATE_NOT_SAVED;
  const answer =
    saving === "new_thread"
      ? `say only that you cannot save to memory in this ${place}, and ask them to say it again in a new ${place}`
      : "say only that you cannot save to memory here and that nothing was saved";
  return `This turn cannot save anything to your memory. When someone asks you to remember something, or to change or forget what you remember, never say or suggest that you did: ${answer}. Give no reason and guess at none, and do not say that there is other memory.`;
}

/** Recheck the first delivery under the session lock. A redelivery repeats
 * the same attempt's decision, including the memory it was handed. A turn that
 * reads other memory than the attempt's worker holds is `other_memory`: that
 * worker goes, and the next one takes it.
 */
export async function prepareTurnHandoff(
  tx: Database,
  of: HandoffSources,
  {
    session,
    attempt,
    turn: queued,
    redelivery,
    now,
    box,
  }: {
    /** For the web addresses in a request edited since, of the assistant's. */
    box: WebAddressBox;
    session: SessionRow;
    attempt: AttemptRow;
    turn: typeof turns.$inferSelect;
    redelivery: boolean;
    now: Date;
  },
) {
  const edited: EditedWords[] = [];
  const sources: HandoffSources = {
    ...of,
    gaveEdited: (given) => edited.push(given),
  };
  const { turn, judged } = redelivery
    ? { turn: queued, judged: queued }
    : await wokenTurnNow(tx, sources, session.workspaceId, queued);
  const { checkpointedTurn } = await contextCoverage(tx, session);
  const delivered = await deliveredTurnInput(
    tx,
    {
      turn,
      attemptId: attempt.id,
      workspaceId: session.workspaceId,
      redelivery,
      unsaved: await workLeftUnsaved(tx, session),
    },
    sources,
  );
  if (await hearsFromTheStart(tx, session, turn, attempt.id)) {
    const carried = await carriedInput(tx, sources, session);
    if (carried !== null) {
      delivered.message = `${carried}\n\n${delivered.message}`;
    }
    const talk = await talkToldFirst(tx, sources, session);
    if (talk !== null) delivered.message += `\n\n${talk}`;
  }
  const named = await agentsNamedIn(tx, session.id, [delivered.message]);
  delivered.message = named(delivered.message);
  const reminders = await sources.remindersToldWith(tx, turn);
  await nameTakenAlong(tx, turn, sources, reminders);
  const block = saveBlockOfRow(session);
  for (const line of [
    await sources.threadPosts(tx, turn, {
      attemptId: attempt.id,
      through: Math.max(
        checkpointedTurn ?? 0,
        session.contextResetTurnSequence ?? 0,
      ),
    }),
    await endedByUpdateLine(tx, turn),
    // Another worker's workspace is not the one that could not be saved.
    session.checkpointPendingAttemptId === attempt.id && block !== null
      ? saveBlockLine(block)
      : null,
    await takenAlongLine(tx, turn, session.workspaceId, sources, reminders),
    await sources.stoppedHandoffs(tx, turn),
    await deniedLine(tx, turn),
    await sources.absentConnections(tx, turn, attempt.id),
  ]) {
    if (line !== null) delivered.message = `${line}\n\n${delivered.message}`;
  }
  if (await answersOutside(tx, sources, session)) {
    delivered.message = `${SHARED_CHANNEL_LINE}\n\n${delivered.message}`;
  }
  const askedIn = await sources.askedLanguage(tx, turn);
  if (askedIn !== null) delivered.message += `\n\n${askedIn}`;
  const judgedNow = await memoryNow(
    tx,
    {
      session,
      turn,
      prepended: delivered.putFirst === null ? [] : [delivered.putFirst],
      quoted: delivered.quoted,
    },
    sources,
  );
  const memory = redelivery ? null : judgedNow;
  const held =
    memory === null ? "same" : await heldByWorker(tx, attempt.id, memory);
  if (held === "other") return "other_memory";
  if (
    memory?.withdrawn ??
    (await handedOther(tx, session.id, turn.memoryFolderIds ?? []))
  ) {
    delivered.message = `${WITHDRAWN_MEMORY_LINE}\n\n${delivered.message}`;
  }
  // A worker handed no memory, or a turn handed out as reading only, saves
  // nothing even where one judged now would.
  const saves =
    held !== "none" && (memory !== null || turn.memoryAccess === "read_write");
  const unsaved = unsavedMemoryLine(
    judgedNow.saving === "here" && !saves ? "nowhere" : judgedNow.saving,
    session.parentConversationId === null && turn.slackMessage === null
      ? "session"
      : "thread",
  );
  if (unsaved !== null) {
    delivered.message = `${unsaved}\n\n${delivered.message}`;
  }
  const preface = await agentsMdAtHandOut(tx, session, turn, attempt.id);
  const revoked =
    !redelivery &&
    session.workspaceId !== null &&
    (turn.requesterKind !== null || turn.actorId !== null) &&
    !(await requesterStands(tx, session, judged, sources));
  // A source deletion can hold the input read past the end of the lease.
  if (!leaseHeld(attempt, await dbNow(tx))) return "lease_expired";
  if (!revoked) {
    // Its asker's own words, as when it came, and only now that they are given.
    for (const { requesterId, text } of edited) {
      const asked = { sessionId: session.id, requesterId };
      await keepSentAddresses(tx, box, asked, [text]);
    }
    // A worker that was handed none reads none, whatever the turn may.
    const handed = held === "none" ? NO_MEMORY : memory;
    const notSaved = await tellUnsavedFiles(
      tx,
      {
        sessionId: session.id,
        sequence: turn.sequence,
        attemptId: attempt.id,
        folderIds:
          handed === null
            ? (turn.memoryFolderIds ?? [])
            : handed.read.map(({ id }) => id),
      },
      neverGiven,
    );
    const told = {
      ...(preface === undefined ? {} : { preface }),
      ...(notSaved === null ? {} : { memoryUnsaved: notSaved }),
    };
    return { delivered, memory: handed, told };
  }
  // One queued before deletions ended what waits lost no permission.
  const deleted = await agentIsDeleted(tx, session.agentReleaseId);
  await cancelQueuedInput(tx, {
    sessionId: session.id,
    now,
    ...(deleted ? stoppedBy("agent deletion") : revokedTurn(turn.id)),
  });
  await settleStatus(tx, { sessionId: session.id, now });
  await notifyAfterCommit(tx, "session_events", session.id);
  return "revoked";
}
