import { randomUUID } from "node:crypto";
import {
  ANSWERABLE_PENDING_REQUESTS_MAX,
  type EndingNoticeItem,
  type SessionId,
  type StoppedWaitItem,
  slackMessageUrl,
  type WaitId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import type {
  CancelWaitResponse,
  ListWatchesQuery,
  ListWatchesResponse,
  WaitEventItem,
  WaitItem,
  WatchItem,
} from "@werft-ai/contracts/watches-api";
import type { InboundEvent } from "../inbound/ports/inbound-event-store.ts";
import type { EndingNoticeStore } from "../sessions/ports/session-endings.ts";
import type { SessionViewer } from "../sessions/ports/session-share-store.ts";
import type {
  StoppedWaitStore,
  WaitListed,
  WaitListStore,
} from "../waits/ports/wait-list-store.ts";
import {
  type ConversationFollowUpService,
  watchReaderOf,
} from "./conversation-follow-ups.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import { requirePermitted, wouldAllow } from "./require-permitted.ts";
import { NOT_FOUND } from "./service-errors.ts";

const isoOrNull = (at: Date | null) => at?.toISOString() ?? null;

/** An event's facts by name: a key it has not is left out, not guessed. */
function eventItem({
  id,
  kind,
  facts,
  state,
  reason,
  turn,
  receivedAt,
}: InboundEvent): WaitEventItem {
  const pushFailure = facts.push_failure as string | undefined;
  // Of a push that did not go through, nothing was read on GitHub.
  const seen = pushFailure === undefined ? kind : null;
  return {
    id,
    kind,
    received_at: receivedAt.toISOString(),
    state,
    drop_reason: state === "dropped" ? reason : null,
    turn_id: turn !== null && "sequence" in turn ? String(turn.sequence) : null,
    push_failure: pushFailure ?? null,
    checks:
      seen === "pr_checks"
        ? {
            failed_count: Number(facts.failed_count ?? 0),
            failed: (facts.failed as string[] | undefined) ?? [],
          }
        : null,
    review:
      seen === "pr_review"
        ? {
            author: (facts.author as string | null | undefined) ?? null,
            state: String(facts.review_state),
          }
        : null,
    merged: seen === "pr_merged" ? facts.merged === true : null,
  };
}

function waitItem(wait: WaitListed): WaitItem {
  const { target, thread } = wait;
  return {
    id: wait.id,
    agent_id: wait.agentId,
    session_id: wait.sessionId,
    state: wait.state,
    held_reason: wait.heldReason,
    ...(wait.heldCause === null ? {} : { held_cause: wait.heldCause }),
    connection_refused: wait.connectionRefused,
    end_reason: wait.endReason,
    target: {
      kind: target.kind,
      repository: target.repository,
      pull_request_number: target.pullRequestNumber,
      branch: target.branch,
      url: target.url,
    },
    asked_by:
      wait.askedBy.kind === "user"
        ? { kind: "user", user_id: wait.askedBy.id }
        : { kind: "slack_user" },
    created_at: wait.createdAt.toISOString(),
    expires_at: wait.expiresAt.toISOString(),
    held_at: isoOrNull(wait.heldAt),
    ended_at: isoOrNull(wait.endedAt),
    slack_thread: thread && {
      team_id: thread.teamId,
      channel_id: thread.channelId,
      thread_ts: thread.ts,
      url: slackMessageUrl(thread.channelId, thread.ts),
    },
    note: wait.note,
    events: wait.events.map(eventItem),
  };
}

/** Newest first, as both stores order theirs. */
const byNewest = (
  a: { at: string; id: string },
  b: { at: string; id: string },
) =>
  a.at === b.at
    ? Number(a.id < b.id) - Number(a.id > b.id)
    : Number(a.at < b.at) - Number(a.at > b.at);

/** The sessions the person sees, by the doors the policy finds open to them. */
async function viewerOf(
  authorization: AuthorizationPolicy,
  caller: Caller,
): Promise<SessionViewer> {
  const found = await authorization.privateChannelsOf?.(
    caller.subject,
    caller.ownerId,
  );
  return {
    userId: watchReaderOf(caller),
    apiKeyId: null,
    agentIds: found?.agentIds ?? [],
    privateChannels: found?.conversationIds ?? [],
    ...(found?.guest && { guest: found.guest }),
  };
}

/** The stopped waits a person's inbox lists, until they open each. */
export function createStoppedWaitService({
  authorization,
  stopped,
}: {
  authorization: AuthorizationPolicy;
  stopped: StoppedWaitStore;
}) {
  return {
    async list(caller: Caller): Promise<StoppedWaitItem[]> {
      const askedBy = watchReaderOf(caller);
      const waits = await stopped.list({
        workspaceId: caller.ownerId as WorkspaceId,
        askedBy,
        viewer: await viewerOf(authorization, caller),
        limit: ANSWERABLE_PENDING_REQUESTS_MAX,
      });
      return waits.map((wait) => ({
        wait_id: wait.id,
        session_id: wait.sessionId,
        session_title: wait.sessionTitle,
        agent_id: wait.agentId,
        agent_name: wait.agentName,
        reason: wait.reason,
        ...(wait.heldCause === null ? {} : { held_cause: wait.heldCause }),
        repository: wait.repository,
        pull_request_number: wait.pullRequestNumber,
        stopped_at: wait.stoppedAt.toISOString(),
      }));
    },

    async markSeen(caller: Caller, id: WaitId): Promise<void> {
      const seen = await stopped.markSeen({
        workspaceId: caller.ownerId as WorkspaceId,
        askedBy: watchReaderOf(caller),
        id,
      });
      if (!seen) throw NOT_FOUND();
    },
  };
}
export type StoppedWaitService = ReturnType<typeof createStoppedWaitService>;

/**
 * The closed sessions whose unconfirmed work a person's inbox lists, until
 * they open each. One they can no longer see is listed without its title.
 */
export function createEndingNoticeService({
  authorization,
  notices,
}: {
  authorization: AuthorizationPolicy;
  notices: EndingNoticeStore;
}) {
  return {
    async list(caller: Caller): Promise<EndingNoticeItem[]> {
      const rows = await notices.list({
        workspaceId: caller.ownerId,
        userId: watchReaderOf(caller),
        viewer: await viewerOf(authorization, caller),
        limit: ANSWERABLE_PENDING_REQUESTS_MAX,
      });
      return rows.map((row) => ({
        id: row.id,
        session_id: row.sessionId,
        session: row.session,
        agent_name: row.agentName,
        asked_as: row.as,
        told_at: row.toldAt.toISOString(),
      }));
    },

    async markSeen(caller: Caller, id: string): Promise<void> {
      const userId = watchReaderOf(caller);
      if (!(await notices.markSeen({ userId, id }))) throw NOT_FOUND();
    },
  };
}
export type EndingNoticeService = ReturnType<typeof createEndingNoticeService>;

/**
 * Turns a wait off as `caller`: a signed-in person, or the one linked to the
 * Slack account that pressed [Turn off]. For the person who asked, and for
 * those with `routine.manage` on the agent, which no one has in Slack.
 */
export function createWaitCancel({
  authorization,
  waits,
}: {
  authorization: AuthorizationPolicy;
  waits: Pick<WaitListStore, "find" | "cancelAudited">;
}) {
  return async (caller: Caller, id: WaitId): Promise<CancelWaitResponse> => {
    const person =
      (caller.actor?.linkedAccount && caller.actor.userId) ||
      watchReaderOf(caller);
    const workspaceId = caller.ownerId as WorkspaceId;
    const wait = await waits.find(workspaceId, id);
    // A line the list would not show this person is not theirs to end.
    if (
      wait === null ||
      !(await wouldAllow(authorization, caller, "session.read", {
        kind: "session",
        id: wait.sessionId,
      }))
    ) {
      throw NOT_FOUND();
    }
    const asker =
      wait.askedBy.kind === "user" &&
      wait.askedBy.id.toLowerCase() === person.toLowerCase();
    if (!asker) {
      const agent = { kind: "agent", id: wait.agentId } as const;
      // One who may not even read the agent's waits learns of none.
      if (
        !(await wouldAllow(
          authorization,
          caller,
          "conversation_turn.read",
          agent,
        ))
      ) {
        throw NOT_FOUND();
      }
      await requirePermitted(authorization, caller, "routine.manage", agent);
    }
    const result = await waits.cancelAudited(
      { workspaceId, id },
      { principal: caller, receiptId: randomUUID() },
    );
    if (result === null) throw NOT_FOUND();
    return { wait: waitItem(result.wait), receipt_id: result.receiptId };
  };
}

/**
 * What agents watch, in one list: the follow-ups set for a time, as their own
 * list shows them, and the waits set for something to happen. Those inside an
 * agent read all its waits; anyone else those they asked for. A line of a DM
 * is its person's alone, and one of a private channel its members': to anyone
 * else, admins included, no row, count or page tells of it. Turning one off is
 * for those with `routine.manage` on the agent and for the person who asked.
 */
export function createWatchService(deps: {
  authorization: AuthorizationPolicy;
  followUps: Pick<ConversationFollowUpService, "rows" | "isInside">;
  waits: WaitListStore;
}) {
  const { authorization, followUps, waits } = deps;

  /** The agent of a session the caller may read; 404 for any other. */
  async function agentOfRead(caller: Caller, sessionId: SessionId) {
    await requirePermitted(authorization, caller, "session.read", {
      kind: "session",
      id: sessionId,
    });
    const agentId = await waits.agentOfSession(
      caller.ownerId as WorkspaceId,
      sessionId,
    );
    if (agentId === null) throw NOT_FOUND();
    return agentId;
  }

  return {
    async list(
      caller: Caller,
      query: ListWatchesQuery,
    ): Promise<ListWatchesResponse> {
      const { state, cursor } = query;
      const sessionId = query.session_id as SessionId | undefined;
      const agentId =
        sessionId === undefined
          ? (query.agent_id?.toLowerCase() ?? null)
          : await agentOfRead(caller, sessionId);
      // One more than the page, from each, says whether another follows.
      const limit = query.limit + 1;
      const timed = await followUps.rows(
        caller,
        { agentId, sessionId },
        { state: state === "open" ? "pending" : "ended", cursor, limit },
      );
      const person = watchReaderOf(caller);
      const scope = {
        workspaceId: caller.ownerId as WorkspaceId,
        agentId,
        sessionId: sessionId ?? null,
        askedBy:
          agentId !== null && (await followUps.isInside(caller, agentId))
            ? null
            : person,
        viewer: await viewerOf(authorization, caller),
      };
      const waiting = await waits.page({ ...scope, state, cursor, limit });
      const rows = [
        ...timed.rows.map(({ row, ...at }) => ({
          ...at,
          id: row.follow_up.id,
          item: { type: "follow_up", ...row } satisfies WatchItem,
        })),
        ...waiting.map(({ row, ...at }) => ({
          ...at,
          id: row.id,
          item: { type: "wait", wait: waitItem(row) } satisfies WatchItem,
        })),
      ].sort(byNewest);
      const page = rows.slice(0, query.limit);
      const counts = await waits.counts(scope);
      return {
        items: page.map(({ item }) => item),
        next_cursor:
          rows.length > query.limit ? (page.at(-1)?.cursor ?? null) : null,
        open_count: timed.open + counts.open,
        ended_count: timed.ended + counts.ended,
      };
    },

    cancel: createWaitCancel(deps),
  };
}

export type WatchService = ReturnType<typeof createWatchService>;
