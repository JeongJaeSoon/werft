import { randomUUID } from "node:crypto";
import {
  type SessionId,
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
import type { PageRow } from "../conversations/ports/follow-up-store.ts";
import type { InboundEvent } from "../inbound/ports/inbound-event-store.ts";
import type {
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
  return {
    id,
    kind,
    received_at: receivedAt.toISOString(),
    state,
    drop_reason:
      state === "dropped" ? (reason as WaitEventItem["drop_reason"]) : null,
    turn_id: turn !== null && "sequence" in turn ? String(turn.sequence) : null,
    checks:
      kind === "pr_checks"
        ? {
            failed_count: Number(facts.failed_count ?? 0),
            failed: (facts.failed as string[] | undefined) ?? [],
          }
        : null,
    review:
      kind === "pr_review"
        ? {
            author: (facts.author as string | null | undefined) ?? null,
            state: String(facts.review_state),
          }
        : null,
    merged: kind === "pr_merged" ? facts.merged === true : null,
  };
}

function waitItem(wait: WaitListed, withheld: boolean): WaitItem {
  const { target, thread } = wait;
  return {
    id: wait.id,
    agent_id: wait.agentId,
    session_id: wait.sessionId,
    state: wait.state,
    held_reason: wait.heldReason,
    end_reason: wait.endReason,
    target: withheld
      ? null
      : {
          kind: target.kind,
          repository: target.repository,
          pull_request_number: target.pullRequestNumber,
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
    note: withheld ? null : wait.note,
    withheld,
    events: withheld ? [] : wait.events.map(eventItem),
  };
}

/** Newest first, as both stores order theirs. */
const byNewest = (
  a: PageRow<unknown> & { id: string },
  b: PageRow<unknown> & { id: string },
) =>
  a.at === b.at
    ? Number(a.id < b.id) - Number(a.id > b.id)
    : Number(a.at < b.at) - Number(a.at > b.at);

/**
 * What agents watch, in one list: the follow-ups set for a time, as their own
 * list shows them, and the waits set for something to happen. An agent's
 * admins read all its waits; anyone else those they asked for. One armed in a
 * session the reader may not open is listed without what it is on. Turning
 * one off is for those with `routine.manage` on the agent and for the person
 * who asked.
 */
export function createWatchService(deps: {
  authorization: AuthorizationPolicy;
  followUps: Pick<ConversationFollowUpService, "rows" | "isAdmin">;
  waits: WaitListStore;
}) {
  const { authorization, followUps, waits } = deps;

  const withheldFrom = async (caller: Caller, wait: WaitListed) =>
    !(
      (await wouldAllow(authorization, caller, "agent.read", {
        kind: "agent",
        id: wait.agentId,
      })) &&
      (await wouldAllow(authorization, caller, "session.read", {
        kind: "session",
        id: wait.sessionId,
      }))
    );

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
      const scope = {
        workspaceId: caller.ownerId as WorkspaceId,
        agentId,
        sessionId: sessionId ?? null,
        askedBy:
          agentId !== null && (await followUps.isAdmin(caller, agentId))
            ? null
            : watchReaderOf(caller),
      };
      const waiting = await waits.page({ ...scope, state, cursor, limit });
      const rows = [
        ...timed.rows.map(({ row, ...at }) => ({
          ...at,
          id: row.follow_up.id,
          row: async (): Promise<WatchItem> => ({ type: "follow_up", ...row }),
        })),
        ...waiting.map(({ row, ...at }) => ({
          ...at,
          id: row.id,
          row: async (): Promise<WatchItem> => ({
            type: "wait",
            wait: waitItem(row, await withheldFrom(caller, row)),
          }),
        })),
      ].sort(byNewest);
      const page = rows.slice(0, query.limit);
      const counts = await waits.counts(scope);
      return {
        items: await Promise.all(page.map(({ row }) => row())),
        next_cursor:
          rows.length > query.limit ? (page.at(-1)?.cursor ?? null) : null,
        open_count: timed.open + counts.open,
        ended_count: timed.ended + counts.ended,
      };
    },

    async cancel(caller: Caller, id: WaitId): Promise<CancelWaitResponse> {
      const person = watchReaderOf(caller);
      const workspaceId = caller.ownerId as WorkspaceId;
      const wait = await waits.find(workspaceId, id);
      if (wait === null) throw NOT_FOUND();
      const asker =
        wait.askedBy.kind === "user" &&
        wait.askedBy.id.toLowerCase() === person.toLowerCase();
      if (!asker) {
        // A line the list would not show this person is not theirs to end.
        if (!(await followUps.isAdmin(caller, wait.agentId))) throw NOT_FOUND();
        await requirePermitted(authorization, caller, "routine.manage", {
          kind: "agent",
          id: wait.agentId,
        });
      }
      const result = await waits.cancelAudited(
        { workspaceId, id },
        { principal: caller, receiptId: randomUUID() },
      );
      if (result === null) throw NOT_FOUND();
      return {
        wait: waitItem(result.wait, await withheldFrom(caller, result.wait)),
        receipt_id: result.receiptId,
      };
    },
  };
}

export type WatchService = ReturnType<typeof createWatchService>;
