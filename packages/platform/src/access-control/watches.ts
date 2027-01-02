import { randomUUID } from "node:crypto";
import {
  ANSWERABLE_PENDING_REQUESTS_MAX,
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
  TurnOnWaitResponse,
  WaitEventItem,
  WaitItem,
  WatchItem,
} from "@werft-ai/contracts/watches-api";
import type { InboundEvent } from "../inbound/ports/inbound-event-store.ts";
import type { SessionViewer } from "../sessions/ports/session-share-store.ts";
import type {
  StoppedWaitStore,
  WaitListed,
  WaitListStore,
} from "../waits/ports/wait-list-store.ts";
import { askerInChannels, type ChannelAskable } from "./asker-channels.ts";
import {
  type ConversationFollowUpService,
  watchReaderOf,
} from "./conversation-follow-ups.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import { requirePermitted, wouldAllow } from "./require-permitted.ts";
import { NOT_FOUND, SessionServiceError } from "./service-errors.ts";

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
  const author = (facts.author as string | null | undefined) ?? null;
  const isComment = facts.comment_id !== undefined;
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
      seen === "pr_review" && !isComment
        ? { author, state: String(facts.review_state) }
        : null,
    ...(isComment && { comment: { author } }),
    merged: seen === "pr_merged" ? facts.merged === true : null,
  };
}

function waitItem(wait: WaitListed): WaitItem {
  const { target, thread } = wait;
  return {
    id: wait.id,
    agent_id: wait.agentId,
    session_id: "sessionId" in wait.place ? wait.place.sessionId : null,
    state: wait.state,
    ...(wait.followsReviews && { follows: true as const }),
    held_reason: wait.heldReason,
    ...(wait.heldCause === null ? {} : { held_cause: wait.heldCause }),
    connection_refused: wait.connectionRefused,
    end_reason: wait.endReason,
    target: {
      kind: target.kind,
      ...(target.dueAt && { due_at: target.dueAt.toISOString() }),
      repository: target.repository,
      pull_request_number: target.pullRequestNumber,
      commit_sha: target.commitSha,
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
    ...(wait.canTurnOn && { can_turn_on: true as const }),
    slack_thread: thread && {
      team_id: thread.teamId,
      channel_id: thread.channelId,
      thread_ts: thread.ts,
      url: slackMessageUrl(thread.channelId, thread.ts),
    },
    // One a restart ended has its note yet, for whoever arms it again.
    note: wait.state === "ended" ? null : wait.note,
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
export async function watchViewerOf(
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
        viewer: await watchViewerOf(authorization, caller),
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
        repository: wait.repository ?? "",
        pull_request_number: wait.pullRequestNumber,
        commit_sha: wait.commitSha,
        ...(wait.dueAt && { due_at: wait.dueAt.toISOString() }),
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

const NOT_TOLD_YET = () =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    "This could not be turned on right now, retry later",
    { afterSeconds: 5 },
  );

/**
 * Turns a wait off, and one that may be turned on again on, as `caller`: a
 * signed-in person, or the one linked to the Slack account that pressed the
 * button. For the person who asked, and for those with `routine.pause` on the
 * agent, which no one has in Slack.
 * `inThread`: they pressed it in the wait's own thread and may write there.
 * No one views a conversation as Slack's caller, so that says they see it.
 * Turned on only while who asked could have the agent go on themself; where
 * not, the answer is the wait as it is, which says no more than that.
 */
export function createWaitSwitch({
  authorization,
  waits,
  members,
}: {
  authorization: AuthorizationPolicy;
  waits: Pick<
    WaitListStore,
    "find" | "cancelAudited" | "askerOf" | "turnOnAudited"
  >;
  members: ChannelAskable;
}) {
  /** The wait, named for the store, once the caller may turn it off and on. */
  async function requireMaySwitch(
    caller: Caller,
    id: WaitId,
    inThread: boolean,
  ) {
    const person =
      (caller.actor?.linkedAccount && caller.actor.userId) ||
      watchReaderOf(caller);
    const workspaceId = caller.ownerId as WorkspaceId;
    const wait = await waits.find(workspaceId, id);
    if (wait === null) throw NOT_FOUND();
    // A line the list would not show this person is not theirs to end.
    const { place } = wait;
    const seen =
      "sessionId" in place
        ? await wouldAllow(authorization, caller, "session.read", {
            kind: "session",
            id: place.sessionId,
          })
        : inThread ||
          (await wouldAllow(authorization, caller, "conversation.view", {
            kind: "conversation",
            id: place.conversationId,
          }));
    if (!seen) throw NOT_FOUND();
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
      await requirePermitted(authorization, caller, "routine.pause", agent);
    }
    return wait;
  }
  const auditOf = (caller: Caller) => ({
    principal: caller,
    receiptId: randomUUID(),
  });

  return {
    async cancel(
      caller: Caller,
      id: WaitId,
      { inThread = false } = {},
    ): Promise<CancelWaitResponse> {
      const result = await waits.cancelAudited(
        await requireMaySwitch(caller, id, inThread),
        auditOf(caller),
      );
      if (result === null) throw NOT_FOUND();
      return {
        wait: waitItem(result.wait),
        receipt_id: result.receiptId,
        ...(result.turnGoesOn && { turn_goes_on: true as const }),
      };
    },

    async turnOn(
      caller: Caller,
      id: WaitId,
      { inThread = false } = {},
    ): Promise<TurnOnWaitResponse> {
      const wait = await requireMaySwitch(caller, id, inThread);
      // The store judges the rest of whether who asked could ask for it now.
      if (wait.canTurnOn) {
        const asker = await waits.askerOf(wait);
        switch (await askerInChannels(members, { ...wait, asker })) {
          case "no":
            return { wait: waitItem(wait), receipt_id: null };
          case "unconfirmed":
            throw NOT_TOLD_YET();
        }
      }
      const result = await waits.turnOnAudited(wait, auditOf(caller));
      if (result === null) throw NOT_FOUND();
      return { wait: waitItem(result.wait), receipt_id: result.receiptId };
    },
  };
}

/**
 * What agents watch, in one list: the follow-ups set for a time, as their own
 * list shows them, and the waits set for something to happen. Those inside an
 * agent read all its waits; anyone else those they asked for. A named
 * session's are read by whoever reads the session, also without the agent
 * being theirs to see. A line of a DM is its person's alone, and one of a
 * private channel its members': to anyone else, owners included, no row, count
 * or page tells of it. Turning one off or on is for those with
 * `routine.pause` on the agent and for the person who asked.
 */
export function createWatchService(deps: {
  authorization: AuthorizationPolicy;
  followUps: Pick<ConversationFollowUpService, "rows" | "isInside">;
  waits: WaitListStore;
  members: ChannelAskable;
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
      const person = watchReaderOf(caller);
      const viewer = await watchViewerOf(authorization, caller);
      const { privateChannels = [], ...who } = viewer;
      const timed = await followUps.rows(
        caller,
        {
          agentId,
          session: sessionId && {
            id: sessionId,
            viewer: { ...who, presentIn: privateChannels },
          },
        },
        { state: state === "open" ? "pending" : "ended", cursor, limit },
      );
      const scope = {
        workspaceId: caller.ownerId as WorkspaceId,
        agentId,
        sessionId: sessionId ?? null,
        // Reading the session, asked above, is reading what it waits for.
        askedBy:
          sessionId !== undefined ||
          (agentId !== null && (await followUps.isInside(caller, agentId)))
            ? null
            : person,
        viewer,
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

    ...createWaitSwitch(deps),
  };
}

export type WatchService = ReturnType<typeof createWatchService>;
