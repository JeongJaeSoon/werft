import type {
  BindingListen,
  BudgetAccountId,
  BudgetRootKind,
  ConversationCallClass,
  ConversationCallId,
  ConversationCallKey,
  ConversationCallRefusedBy,
  ConversationId,
  ConversationInputId,
  ConversationJudgmentId,
  ConversationKind,
  ConversationTopicId,
  ConversationTurnCallRefusal,
  ConversationTurnEndReason,
  ConversationTurnId,
  ConversationTurnLimit,
  ConversationTurnLimitSide,
  ConversationTurnState,
  UserId,
} from "@werft-ai/contracts";
import type {
  BudgetAmount,
  BudgetRefusedAmounts,
  BudgetRoot,
  CallNetwork,
  ModelRateBook,
  PricedBy,
  ProviderUsage,
} from "../../limits/index.ts";
import type { ConversationCallLimit } from "../conversation-call-limits.ts";
import type { ConversationTurnSurfaceSubject } from "../conversation-tasks.ts";
import type { WrittenPost } from "../text-authors.ts";

/**
 * Provider calls that serve no session (a conversation's own calls): each
 * held on a budget account when its one-call token is issued, bound to the
 * one exchange that first uses the token, and settled by that exchange's
 * usage report. Nothing here touches a session or provider_usage.
 */
export interface ConversationCallStore {
  /**
   * Whether the provider's refusal of the connection's key, or of the model
   * to it, stands: then no call that no one asked for goes out there.
   */
  providerRefused(call: {
    connectionId: string;
    model: string;
  }): Promise<boolean>;
  /**
   * Reserves on the agent's account, held to the line its root picks, and
   * records the call, in one transaction: refused, neither exists.
   */
  issueAtomic(
    input: ConversationCallIssueInput,
  ): Promise<ConversationCallIssue>;
  /**
   * The connection a grant on a one-call token would go out on, read with
   * nothing bound: null for a token no grant would take. The grant asks
   * this first and judges the connection's upstream, so that one refused
   * there leaves the call as it was issued, bound to no exchange.
   */
  peekAuthorize(input: {
    tokenHash: Uint8Array;
  }): Promise<{ connectionId: string } | null>;
  /**
   * The proxy's grant question. The first one binds the token to its
   * exchange; the same exchange asks again while the token lasts.
   */
  authorizeAtomic(input: {
    tokenHash: Uint8Array;
    exchangeId: string;
  }): Promise<ConversationCallAuthorization>;
  /**
   * A person's mention of the agent as a conversation turn: writes the turn
   * `running` with the mention as its source, its permit, and the
   * mention's engagement pointing at it, together or not at all. Neither the
   * turn nor the permit reserves anything: each call on the permit does. A
   * message already engaged (Slack's retry of the event) adds nothing.
   */
  issueMentionTurnAtomic(
    input: ConversationMentionTurnInput,
  ): Promise<ConversationMentionTurnIssue>;
  /**
   * A person's input taken from the web, in their DM with the agent, as a
   * conversation turn: writes the turn `running` with the input as its one
   * source, and its permit, together or not at all, and only while the
   * agent is active with its rollout `on`. An input with a turn adds nothing.
   */
  issueWebInputTurnAtomic(
    input: ConversationWebInputTurnInput,
  ): Promise<ConversationWebInputTurnIssue>;
  /**
   * The agent's unasked turn of a judgment that spoke: writes the
   * turn `running`, the agent its requester and root none, its sources
   * the posts whose text it holds, its permit, and the turn on the
   * judgment, together or not at all, and only while the agent's rollout is
   * `on` and no source is marked deleted. A judgment with a turn adds
   * nothing.
   */
  issueUnsolicitedTurnAtomic(
    input: ConversationUnsolicitedTurnInput,
  ): Promise<ConversationUnsolicitedTurnIssue>;
  /**
   * The connection a call on a turn's permit would go out on, read with
   * nothing counted, reserved or recorded: null for a token that is no
   * permit's. Asked first, as peekAuthorize is, so that an upstream refused
   * there makes no call of the turn.
   */
  peekTurnCall(input: {
    tokenHash: Uint8Array;
  }): Promise<{ connectionId: string } | null>;
  /**
   * The proxy's grant question on a turn's permit. A new exchange is a new
   * call of the turn: counted by the call limits, reserved on the account the
   * turn's root chooses and recorded bound to that exchange, or refused with
   * nothing held and the refusal kept on the permit. The same exchange asks
   * again while its call lasts.
   */
  authorizeTurnCallAtomic(input: {
    tokenHash: Uint8Array;
    exchangeId: string;
    /** The id the call takes if this exchange is a new one. */
    callId: ConversationCallId;
    /** The asker waits while other calls hold the budget, and asks again. */
    waitsForBudget?: boolean;
    /**
     * What one call on the permit holds; null when its connection is not
     * one this API serves, or its release a runtime this build does not run.
     */
    reserveFor(permit: {
      connectionId: string;
      model: string;
      maxTokens: number;
      maxRequestBytes: number;
      /** The stored runtime snapshot of the turn's release, as read. */
      releaseSnapshot?: unknown;
    }): {
      reserve: BudgetAmount;
      unmetered: boolean;
      pricedBy: ConversationCallPricedBy;
    } | null;
  }): Promise<ConversationTurnCallAuthorization>;
  /**
   * Ends a turn's permit, and a running turn without a decision, and
   * says what its last refused call was refused for. `limitReached` says,
   * from that refusal and whether a read tool call was refused past the
   * turn's count, which limit ended the turn, kept on its row. `endedFor`
   * says, from that refusal, why it ended, kept on its row in the same write.
   */
  endTurnAtomic(input: {
    turnId: ConversationTurnId;
    limitReached?: (
      refusal: ConversationTurnCallRefusal | null,
      toolCallRefused: boolean,
    ) => ConversationTurnLimitReached | null;
    endedFor?: (
      refusal: ConversationTurnCallRefusal | null,
    ) => ConversationTurnEnd | null;
  }): Promise<{
    ended: "recorded" | "already_ended" | "gone";
    /** The turn's state after this, as recorded now or before; null when gone. */
    state: ConversationTurnState | null;
    refusal: ConversationTurnCallRefusal | null;
    limit: ConversationTurnLimitReached | null;
  }>;
  /** Ends the turn's permit no later than `until`. */
  boundTurnPermitAtomic(input: {
    turnId: ConversationTurnId;
    until: Date;
  }): Promise<void>;
  /** The bound exchange's usage report, settled on the account once. */
  settleAtomic(input: {
    callId: ConversationCallId;
    exchangeId: string;
    usage: ProviderUsage;
    /**
     * `requestModel` is the one the call was issued for, which its request
     * names; `network` and the operator's `rates` its connection's, from
     * the connection's stored row.
     */
    priceFor(call: {
      unmetered: boolean;
      requestModel: string;
      network: CallNetwork;
      rates: ModelRateBook;
    }): {
      costUsd: number;
      convertedUsd?: number;
      pricedBy: ConversationCallPricedBy;
    };
  }): Promise<ConversationCallSettle>;
  /**
   * Releases up to `limit` reservations whose token expired unused. A call
   * the proxy used and never reported is not released: its end is unknown.
   */
  releaseExpired(input: {
    limit: number;
    /** Counts what it would release, and writes nothing. */
    dryRun: boolean;
  }): Promise<{ released: number }>;
  /**
   * Marks up to `limit` calls in flight past the provider exchange lease
   * with no report `unknown`, the call and its reservation both: still
   * held, until a late report settles them.
   */
  markUnknown(input: {
    limit: number;
    /** Counts what it would mark, and writes nothing. */
    dryRun: boolean;
  }): Promise<{ unknown: number }>;
  /**
   * Gives up a call its caller stopped waiting for, with no answer it could
   * read: one in flight becomes `timed_out`, leaving the call limits'
   * count, its reservation held as of unknown end until a late report
   * settles it (once; it is never in flight again); one no grant bound yet
   * is released, and no grant binds it after. A call already ended, or
   * none, is left as it is.
   */
  giveUpAtomic(input: {
    callId: ConversationCallId;
  }): Promise<{ outcome: "timed_out" | "released" | "ended" }>;
  /**
   * Adds one to its channel's tally of answers not in the shape asked for.
   * A number alone: nothing of the answer is kept.
   */
  countMalformed(input: { callId: ConversationCallId }): Promise<void>;
  /**
   * Times out, as giveUpAtomic does, up to `limit` calls of no turn still in
   * flight past PROVIDER_EXCHANGE_LEASE_MS from their start, the oldest
   * first: their caller died or never gave them up. Says which.
   */
  timeOutStale(input: {
    limit: number;
    /** Lists what it would time out, and writes nothing. */
    dryRun: boolean;
  }): Promise<{
    timedOut: {
      callId: ConversationCallId;
      workspaceId: string;
      agentId: string;
      startedAt: Date;
    }[];
  }>;
  /**
   * The agents holding at least `atLeast` calls of unknown end, the most
   * first, at most `limit` of them.
   */
  unknownByAgent(input: {
    atLeast: number;
    limit: number;
  }): Promise<{ workspaceId: string; agentId: string; unknown: number }[]>;
}

type ConversationCallPlace = {
  conversationId: ConversationId;
  /** One of the conversation's topics. */
  topicId: ConversationTopicId | null;
  callClass: ConversationCallClass;
  /** The agent's active release (an agent_releases id). */
  releaseId: string | null;
  /** Unique in the agent with `attempt`; a retry takes the next attempt. */
  callKey: ConversationCallKey;
  attempt: number;
};

/** A call of the agent's own that no conversation has a part in. */
export const NO_CONVERSATION = {
  conversationId: null,
  topicId: null,
  callClass: null,
  releaseId: null,
  callKey: null,
  attempt: null,
} as const satisfies Record<keyof ConversationCallPlace, null>;

/** What a call is for: a conversation, or none of them. */
export type ConversationCallFor = (
  | ConversationCallPlace
  | typeof NO_CONVERSATION
) & {
  /** The session whose answer the call checks. */
  checkedSessionId?: string;
};

export type ConversationCallIssueInput = ConversationCallFor & {
  callId: ConversationCallId;
  tokenHash: Uint8Array;
  workspaceId: string;
  agentId: string;
  root: BudgetRoot;
  connectionId: string;
  path: string;
  model: string;
  maxTokens: number;
  maxRequestBytes: number;
  /** The most the one call may use, priced as the proxy's open prices it. */
  reserve: BudgetAmount;
  unmetered: boolean;
  /**
   * What prices the call's model. A metered call of `unknown` is refused,
   * and so is every metered call of an account (with none, of its agent)
   * whose month (UTC) already holds one marked as of unknown price: a priced
   * model can be answered by one nothing prices.
   */
  pricedBy: ConversationCallPricedBy;
  ttlMs: number;
};

/** What priced a conversation call; no call is given `fallback`. */
export type ConversationCallPricedBy = Exclude<PricedBy, "fallback">;

export type { ConversationCallRefusedBy };

export type ConversationCallIssue =
  | { outcome: "issued"; expiresAt: Date }
  // The account cannot hold it, or the agent's own work has no budget,
  // or the model or the account's month holds an unknown price.
  | {
      outcome: "refused";
      rootKind: BudgetRootKind;
      accountId: BudgetAccountId | null;
      by: ConversationCallRefusedBy;
    }
  // One of the call's keys already has its limit of calls in progress
  // (conversation-call-limits.ts); nothing is reserved.
  | {
      outcome: "concurrency_limited";
      limit: ConversationCallLimit;
      inProgress: number;
      // How many of those are of unknown end.
      unknown: number;
    }
  // No such agent in that workspace.
  | { outcome: "unknown_agent" }
  // The conversation is not the agent's, or the topic not the conversation's.
  | { outcome: "unknown_conversation" }
  // The agent already has a call of that key and attempt; none is added.
  | { outcome: "already_issued" };

export type ConversationTurnPermitInput = {
  turnId: ConversationTurnId;
  tokenHash: Uint8Array;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  releaseId: string | null;
  connectionId: string;
  path: string;
  model: string;
  /** What each call of the turn may use. */
  maxTokens: number;
  maxRequestBytes: number;
  callKey: ConversationCallKey;
  ttlMs: number;
};

export type ConversationMentionTurnInput = ConversationTurnPermitInput & {
  /** Who mentioned the agent, as the server knows them: the turn's requester and its budget root. */
  requesterUserId: string;
  installationId: string;
  /** The mention: the turn's source and the message it engages. */
  message: { teamId: string; channelId: string; ts: string };
  /** Who wrote the mention and each post of `carried`; a try again names none. */
  written: readonly WrittenPost[];
  /** The Slack subject the mention was judged on, for a task it asks for. */
  surfaceSubject?: ConversationTurnSurfaceSubject | null;
  /**
   * The mention's earlier try, tried again as this turn: the
   * mention's engagement moves to this turn and that one's thread status is
   * marked set back, held by this one; `duplicate` once it moved already.
   */
  retryOf?: ConversationTurnId;
  /**
   * The mention's event row's traceparent, kept on the turn; a try again
   * keeps the try it follows' instead.
   */
  traceContext?: string;
  /**
   * Posts behind the mention in its thread, released with it and taken into
   * its one turn: the mentions among them are engaged by this turn, and
   * their inbox rows end with it. A try again carries none.
   */
  carried?: {
    /** Every post it carries; the mentions among them. */
    posts: readonly string[];
    mentions: readonly string[];
    inboundEventIds: readonly string[];
  };
};

export type ConversationWebInputTurnInput = ConversationTurnPermitInput & {
  /** Who wrote the input, signed in: the turn's requester and its budget root. */
  requesterUserId: UserId;
  /** The input taken: the turn's one source, written by that person in its topic. */
  inputId: ConversationInputId;
  /**
   * The input's try this turn follows, tried again: written only while that
   * try is the input's newest; `duplicate` once another follows it.
   */
  retryOf?: ConversationTurnId;
  /**
   * `turnId` is the input's try its writer never queued, still running:
   * its permit takes this token in place of the one lost, and the turn is
   * marked queued again, once. `duplicate` once it was, or it is queued or
   * ended; nothing else is written.
   */
  requeue?: true;
};

export type ConversationWebInputTurnIssue =
  | ConversationTurnPermitIssue
  // The input has its turn already, or the try followed has its next.
  | { outcome: "duplicate" }
  // No web input of that person in that topic.
  | { outcome: "unknown_input" }
  | { outcome: "rollout_off" }
  // The agent's one-to-one conversations are off.
  | { outcome: "dm_off" }
  // The agent is paused or archived.
  | { outcome: "agent_inactive" };

export type ConversationUnsolicitedTurnInput = ConversationTurnPermitInput & {
  judgmentId: ConversationJudgmentId;
  teamId: string;
  channelId: string;
  /** Slack ts of the channel's posts whose text the turn holds. */
  sources: readonly string[];
  /**
   * The judgment's turn its topic's place was refused to: this is its next
   * try, holding its sources, the judgment moved to it.
   */
  retryOf?: ConversationTurnId;
};

export type ConversationUnsolicitedTurnIssue =
  // `listen`: the channel's, read with its binding as the turn was written.
  | (Extract<ConversationTurnPermitIssue, { outcome: "issued" }> & {
      listen: BindingListen;
    })
  | Exclude<ConversationTurnPermitIssue, { outcome: "issued" }>
  // The judgment has its turn already.
  | { outcome: "duplicate" }
  | { outcome: "source_deleted" }
  | { outcome: "rollout_off" }
  // The channel has no live binding of the agent's to answer through.
  | { outcome: "no_binding" }
  // A person handed the post to an agent since: that one answers it.
  | { outcome: "handed" };

export type ConversationMentionTurnIssue =
  | ConversationTurnPermitIssue
  // The message is engaged already: its turn was written before.
  | { outcome: "duplicate" }
  // The message is marked deleted.
  | { outcome: "source_deleted" }
  // A try again whose agent's rollout is no longer on.
  | { outcome: "rollout_off" }
  // A try again whose agent is paused now.
  | { outcome: "agent_inactive" };

export type ConversationTurnPermitIssue =
  // `place`: the conversation's kind, which says what the turn may decide.
  | { outcome: "issued"; expiresAt: Date; place: ConversationKind }
  | { outcome: "unknown_agent" }
  // The conversation is not the agent's, or the topic not the conversation's.
  | { outcome: "unknown_conversation" }
  // An owner stopped the agent in the conversation's channel, or the agent
  // as a whole.
  | { outcome: "channel_stopped" };

/** The limit that ended a turn, and who held the turn there. */
export type ConversationTurnLimitReached = {
  limit: ConversationTurnLimit;
  by: ConversationTurnLimitSide;
};

/** Why a turn ended with no decision, and the engine's word for it. */
export type ConversationTurnEnd = {
  reason: ConversationTurnEndReason;
  detail: string | null;
};

export type ConversationTurnCallAuthorization =
  | (Extract<ConversationCallAuthorization, { outcome: "ok" }> & {
      turnId: ConversationTurnId;
    })
  | {
      outcome: "refused";
      turnId: ConversationTurnId;
      rootKind: BudgetRootKind;
      accountId: BudgetAccountId | null;
      by: ConversationCallRefusedBy;
      // Other calls hold what this one needs: it fits once they end.
      held?: true;
      amounts?: BudgetRefusedAmounts;
    }
  // Refused so for now, to an asker that waits: it asks again.
  | { outcome: "budget_held"; turnId: ConversationTurnId }
  | (Extract<ConversationCallIssue, { outcome: "concurrency_limited" }> & {
      turnId: ConversationTurnId;
    })
  // The turn had made as many calls as a turn may.
  | { outcome: "turn_limited"; turnId: ConversationTurnId }
  // The permit's connection is gone from this API's catalog.
  | { outcome: "unavailable" }
  // Unknown, expired, its turn ended, or the exchange is another call's.
  | { outcome: "invalid_token" };

export type ConversationCallAuthorization =
  | {
      outcome: "ok";
      callId: ConversationCallId;
      connectionId: string;
      path: string;
      model: string;
      maxTokens: number;
      maxRequestBytes: number;
    }
  // Unknown, expired, settled, released, or bound to another exchange.
  | { outcome: "invalid_token" };

export type ConversationCallSettle =
  | {
      outcome: "settled" | "already_settled";
      costUsd: number;
      // The reservation was on an unmetered connection, so nothing was priced.
      unmetered: boolean;
      // The model the call was issued for: with the answer's, what says
      // which rates settled it, on a replay as on the first report.
      model: string;
      // What settled it as stored, which a replay answers with; null on a
      // call an older image settled.
      pricedBy: ConversationCallPricedBy | null;
      // With a null `pricedBy`, the operator's rates on the call's connection
      // as it is now, which the answer is read again by.
      rates?: ModelRateBook;
    }
  | { outcome: "unknown_call" }
  // Another exchange's call, or the same exchange reported other usage.
  | { outcome: "conflict" };

/**
 * What a turn carries of the rows behind its own changed under it: one was
 * deleted, taken by another turn, or claimed. The turn is undone, and its own
 * row is looked at again soon, its try not spent.
 */
export class CarriedInboundChanged extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CarriedInboundChanged";
  }
}

/**
 * The post a turn would come from is another turn's already: a claim that
 * lost its lease while another's turn took it, or a later event of a post an
 * earlier session took. Nothing more is done with it; its row ends.
 */
export class InboundPostTaken extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InboundPostTaken";
  }
}
