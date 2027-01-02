import {
  type AuthorizationSubject,
  type BoundaryStopReason,
  type ClassifierLimit,
  type ConnectedToolCall,
  type DeciderKey,
  type McpConfirmView,
  type ParkDeclinedRequest,
  type ParkedDelivery,
  type PendingQuestion,
  type PendingRequest,
  type PendingSettlement,
  type PermissionClassifier,
  type PostSessionAnswerRequest,
  type PostSessionAnswerResponse,
  type RegisterPendingRequest,
  type SettledRequest,
  type SurfaceKind,
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  type TurnFileHeld,
} from "@werft-ai/contracts";
import type { RuntimeFingerprint } from "@werft-ai/runtime-core";
import type {
  CallerLimitDimension,
  Principal,
} from "../../access-control/index.ts";
import type { WorkspaceMcpSubject } from "../../extensions/ports/workspace-mcp-store.ts";
import type {
  FenceRejection,
  WorkerFence,
  WorkerTokenHash,
} from "../../workers/ports/worker-unit-of-work.ts";
import type { StoredMcpConfirm } from "../mcp-confirm.ts";
import type {
  ApprovalPlace,
  RequestPlace,
  SessionViewer,
} from "./session-share-store.ts";

/**
 * Why a request an emergency stop of its agent cancelled closed: kept as the
 * row's settled reason and named in the receipt of each cancel.
 */
export const REQUEST_CANCELLED_BY_AGENT_STOP =
  "agent_emergency_stopped" as const;
/** The same for an emergency stop of the whole workspace. */
export const REQUEST_CANCELLED_BY_WORKSPACE_STOP =
  "workspace_emergency_stopped" as const;
/** The same for the deletion of its agent. */
export const REQUEST_CANCELLED_BY_AGENT_DELETION = TURN_AGENT_DELETED_REASON;
/** The same for an owner hiding its conversation. */
export const REQUEST_CANCELLED_BY_HIDING = TURN_CONVERSATION_HIDDEN_REASON;
/**
 * The same for a change of its agent's managing team, whose sessions go on:
 * a live one's worker is told and settles it, a parked one settles `expired`
 * so its turn can still be carried on, as a denial.
 */
export const REQUEST_CANCELLED_BY_TEAM_CHANGE =
  "managing_team_changed" as const;
/**
 * The same for a post a person was asked about that may go to its place no
 * more: outsiders read it now, or it is gone or theirs to read no longer.
 */
export const REQUEST_CANCELLED_BY_SHARING = "place_shared" as const;
export const REQUEST_CANCELLED_BY_LOST_PLACE = "place_gone" as const;
/** Those that end a request while its session goes on: no answer is taken. */
export const REQUEST_WITHDRAWN_REASONS = [
  REQUEST_CANCELLED_BY_TEAM_CHANGE,
  REQUEST_CANCELLED_BY_SHARING,
  REQUEST_CANCELLED_BY_LOST_PLACE,
] as const;
export type RequestWithdrawnReason = (typeof REQUEST_WITHDRAWN_REASONS)[number];
export const isWithdrawnReason = (
  reason: string | null,
): reason is RequestWithdrawnReason =>
  (REQUEST_WITHDRAWN_REASONS as readonly (string | null)[]).includes(reason);
/**
 * The settled reason of a request whose denial stopped its turn there. One
 * denied without it was handed to the engine, whose turn went on.
 */
export const REQUEST_DENIED = "request_denied" as const;
/** Why the requests its turn waited on beside such a one closed. */
export const REQUEST_CANCELLED_BY_DENIAL = "beside_denied" as const;
/** Every reason the platform cancels a request with, for good. */
export const REQUEST_STOP_REASONS = [
  REQUEST_CANCELLED_BY_AGENT_STOP,
  REQUEST_CANCELLED_BY_WORKSPACE_STOP,
  REQUEST_CANCELLED_BY_AGENT_DELETION,
  REQUEST_CANCELLED_BY_HIDING,
  ...REQUEST_WITHDRAWN_REASONS,
  REQUEST_CANCELLED_BY_DENIAL,
] as const;
export type RequestStopReason = (typeof REQUEST_STOP_REASONS)[number];

export function isRequestStopReason(
  reason: string | null,
): reason is RequestStopReason {
  return (REQUEST_STOP_REASONS as readonly (string | null)[]).includes(reason);
}

/** How the key of an answer written as a reply in the work's thread begins. */
export const REPLY_ANSWER_KEY = "slack-reply:";

/** A question a reply in its thread answers. */
export type RepliedQuestion = { requestId: string; questionIds: string[] };

/** A Slack post an answer was written in, who wrote it, and its files. */
export type AnswerPost = {
  place: { teamId: string; channelId: string; ts: string };
  writer:
    | { kind: "slack_user"; id: string }
    | { kind: "bot"; id: string | null; userId?: string | undefined }
    | { kind: "unknown" };
  files?:
    | { id: string; name: string | null; held?: TurnFileHeld | undefined }[]
    | undefined;
};

export type AnswerRequestInput = {
  principal: Principal;
  sessionId: string;
  idempotencyKey: string;
  payloadHash: string;
  answer: PostSessionAnswerRequest;
  // What the approval row keeps besides the principal: where the answer
  // came from and the session.approve decision that let it through.
  approval: { surface: SurfaceKind; decisionId: string };
  /**
   * The Slack channel the answer was pressed in. A Slack answer without one is
   * held to the rule of a direct message.
   */
  channelId?: string | undefined;
  /**
   * The Slack posts the answer was written in: sources of the turn that asked
   * from then on, their files the session's to read, and an answer in a
   * deleted one is refused.
   */
  posts?: readonly AnswerPost[] | undefined;
  /**
   * Who answered, kept with an allow: each later call a session allow
   * covers, and the call a parked allow's grant is spent on, judges this
   * subject again.
   */
  answererSubject?: AuthorizationSubject;
};

export type AnswerRequestResult =
  | { outcome: "accepted" | "replayed"; response: PostSessionAnswerResponse }
  | { outcome: "conflict" | "not_found" }
  // Already answered, given up on by the worker, or past its expiry.
  | { outcome: "expired" }
  // The session is paused, not for this request: it takes an answer again
  // once the session is resumed.
  | { outcome: "session_paused" }
  // The attempt that asked no longer owns the session, so its callback is
  // gone even if the row is still open.
  | { outcome: "stale" }
  // An emergency stop of its agent or its workspace, or the agent's deletion,
  // cancelled it: no answer is ever taken, turned on again or not.
  | { outcome: "emergency_stopped"; reason: RequestStopReason }
  // The answer names something the request never offered.
  | {
      outcome: "invalid";
      reason: string;
      /** For refusals a client may explain in its own words. */
      reasonCode?: "note_not_accepted" | "answer_too_long" | "session_shared";
    }
  // A parked request whose session could not be resumed from it: refused
  // before the answer is kept, so no group is left closed on a session
  // that cannot carry it on.
  | { outcome: "recovery_required"; unconfirmedTurnId: string | null }
  | { outcome: "checkpoint_unavailable" }
  // GC holds a claim on the parked session's workspace: refused before the
  // answer is kept, so the resume it may start never mounts a volume being
  // removed. The same request goes through once the claim settles.
  | { outcome: "workspace_reclaiming" }
  // A deleted source stopped the session and its turn has ended: no turn is
  // left to take the answer. While it still drains (pausing), the turn that
  // asked may finish, so its answer is taken.
  | { outcome: "source_deleted" }
  // The session is frozen: its requester left and nobody took it over.
  | { outcome: "awaiting_takeover" }
  // Re-judged inside the write: the requester is gone, or no longer answers
  // for this session.
  | { outcome: "actor_inactive" | "role" | "member_approval_only" };

export type PendingRequestOutcome =
  // `paused`: its session is, and it takes an answer again once resumed.
  | { state: "open" | "paused" | "closed"; kind: "permission" | "question" }
  | { state: "answered"; kind: "question" }
  | {
      state: "answered";
      kind: "permission";
      decision: "allow" | "deny";
      remember?: "session";
    };

/**
 * What a tool's input points at, read from the platform's own rows: the
 * repository's catalog name, or the agent written to. The input carries an id
 * at most.
 */
export type ToolSummaryContext = {
  repository?: string;
  agent?: string;
  /** Null: outside the session's workspace. */
  folder?: string | null;
  /** Of a connected MCP server's tool. */
  connected?: ConnectedToolCall;
};

/** The connection a connected tool's call would use as it is asked about. */
export type AskedMcpAccount = {
  serverId: string;
  subject: WorkspaceMcpSubject;
  /** Which connection of theirs it is (`usedConnectionMark`). */
  mark: string;
};

/** A request a person can still settle, as a card asks it. */
export type AskedRequest =
  | {
      kind: "permission";
      requestId: string;
      tool: string;
      input: unknown;
      context: ToolSummaryContext;
      /**
       * The rules the run offered to keep for the session, redacted for
       * display. Present, the card offers "allow for the session"; the
       * worker that registered it announced it can take the answer.
       */
      rememberOffer?: { toolName: string; ruleContent?: string }[];
      /** Auto mode refused the call: its allow is good for one more call. */
      classifier?: PermissionClassifier;
      /** It is allowed only where all of its input is shown. */
      readWhole?: true;
      /** The engine's notice in `classifier.reason`, where the run knew it. */
      classifierLimit?: ClassifierLimit;
      /** The MCP server itself asks about the call, with its own options. */
      confirm?: McpConfirmView;
      expiresAt: string;
    }
  | {
      kind: "question";
      requestId: string;
      questions: PendingQuestion[];
      expiresAt: string;
    };

/**
 * A request as a card shows it, settled or not. The input is the stored
 * one, already redacted for display. A typed answer is never here: only
 * whether there was one, since the card is read by the whole thread.
 */
export type PendingRequestDisplay = (
  | {
      kind: "permission";
      tool: string;
      input: unknown;
      context: ToolSummaryContext;
      /** Auto mode refused the call: its allow is good for one more call. */
      classifier?: PermissionClassifier;
      /** The MCP server itself asked about the call. */
      confirm?: McpConfirmView;
      /** The option it was allowed with. */
      choice?: string;
    }
  | {
      kind: "question";
      questions: PendingQuestion[];
      answers: {
        question_id: string;
        selected_option_ids: string[];
        typed: boolean;
      }[];
    }
) & {
  state: "open" | "answered" | "closed";
  decision: "allow" | "deny" | null;
  /** The allow was also kept for the session; absent or null, it was not. */
  remember?: "session" | null;
  decidedByUserId: string | null;
  /** When it was answered; absent or null, it was not. */
  decidedAt?: string | null;
  /**
   * Why a request closed with no answer, or with one nothing acted on.
   * `session_paused`: for now, until the session is resumed. `wait_ended`:
   * another its turn waited on beside it expired, which ended
   * the turn.
   */
  closedReason:
    | "expired"
    | "wait_ended"
    | "session_closed"
    | "session_paused"
    | "stale"
    | RequestStopReason
    | null;
  createdAt: string;
  expiresAt: string;
};

export interface PendingRequestDisplayReader {
  /** The request for display; null outside the owner's sessions. */
  displayOf(
    ownerId: string,
    sessionId: string,
    requestId: string,
  ): Promise<PendingRequestDisplay | null>;
}

/** The public half: what clients see and how they answer it. */
export interface PendingRequestStore {
  // null when the session is not visible to the owner.
  listOpen(
    ownerId: string,
    sessionId: string,
  ): Promise<PendingRequest[] | null>;
  /**
   * The session's requests an emergency stop of its agent or its workspace
   * cancelled, each with which. One closed by a denial beside it is settled.
   */
  listStopCancelled(
    ownerId: string,
    sessionId: string,
  ): Promise<
    (PendingRequest & {
      closed_reason: Exclude<
        RequestStopReason,
        typeof REQUEST_CANCELLED_BY_DENIAL
      >;
    })[]
  >;
  /**
   * The session's requests a person decided and those a denial beside them
   * closed, the latest SETTLED_REQUESTS_MAX, oldest first.
   */
  listSettled(ownerId: string, sessionId: string): Promise<SettledRequest[]>;
  /**
   * The owner's open requests across their sessions, oldest first, at most
   * `limit`, of `requestIds` alone when given; whether the caller may see or
   * answer each is not read here. An agent not named to `viewer` is hidden.
   */
  listOpenAcross(
    ownerId: string,
    viewer: SessionViewer,
    limit: number,
    requestIds?: readonly string[],
  ): Promise<
    {
      sessionId: string;
      sessionTitle: string | null;
      agentName: string | null;
      agentHidden: boolean;
      request: PendingRequest;
    }[]
  >;
  /**
   * Every open request of the owner's sessions that `listOpenAcross` would
   * list, in its order, with where it was asked: read from the open
   * requests, so its cost follows how many are open, not how many sessions
   * there are.
   */
  openPlacesAcross?(ownerId: string): Promise<
    {
      sessionId: string;
      requestId: string;
      place: RequestPlace;
    }[]
  >;
  answerAtomic(input: AnswerRequestInput): Promise<AnswerRequestResult>;
  /**
   * Where one request stands: `open` while a client can still answer it,
   * `answered` with how a permission was answered, else `closed` (expired,
   * withdrawn or invalidated). Null when the session or request is unknown.
   */
  requestOutcome(
    ownerId: string,
    sessionId: string,
    requestId: string,
  ): Promise<PendingRequestOutcome | null>;
  /**
   * Writes the failed `answer` receipt of a key refused for answering the
   * session it started and returns its id.
   */
  recordSelfApproval(input: {
    principal: Principal;
    sessionId: string;
    requestId: string;
    deciderKey: DeciderKey | null;
  }): Promise<string>;
  /** What an MCP server asked in the request; undefined for any other. */
  confirmOf(
    ownerId: string,
    sessionId: string,
    requestId: string,
  ): Promise<StoredMcpConfirm | undefined>;
  /** The same for one read, dropped with it: many go together. */
  forOneRead?(): Pick<PendingRequestStore, "confirmOf">;
}

export type RegisterPendingInput = {
  fence: WorkerFence;
  turnId: string;
  requestId: string;
  inputHash: string;
  request: RegisterPendingRequest["request"];
  // Present: the store writes the `question` event with the row.
  announce?: RegisterPendingRequest["announce"];
  // A lifetime on the storage clock, never a caller deadline. Asked only
  // for a new row, and it throws when the setting could not be read: a
  // replayed registration keeps its expiry, so that does not refuse it.
  // Synchronous, so nothing waits between the lease check and the insert.
  ttlMs: () => number;
  // The approval-wait checkpoint taken while the engine waits on this
  // request, already verified like a finalize's.
  checkpoint?: ApprovalCheckpointCommit;
  // Why it waits without one the worker tried to take: a new row records
  // the `approval_checkpoint_failed` event with it.
  checkpointFailure?: RegisterPendingRequest["checkpoint_failure"];
  // Nobody may answer it where it was asked: a new row is refused with
  // `no_approver`, and only the people's notice of the refusal is written,
  // once per request; a replay of a row already written stands. `unattended`:
  // no one was there to ask at all, which the session's record alone says.
  noApprover?: { place: ApprovalPlace; unattended?: true };
  // An MCP server's question. Only a turn a person asked for waits on one: a
  // new row of any other is refused with `no_approver`, and nobody is told,
  // since the turn goes on and says so itself.
  confirm?: StoredMcpConfirm;
  account?: AskedMcpAccount;
  // The tool's switch is off, so an allow would run nothing: a new row is
  // refused with `switched_off`; a replay of a row already written stands.
  switchedOff?: true;
  // Present only when the worker said it parks on a timer and the waits
  // could be read: a new row with a checkpoint may get a park time and the longer
  // expiry it takes once parked. Its live expiry stays as without.
  timedPark?: TimedParkSettings;
};

/** The installation's timed-park waits, read before the transaction. */
export type TimedParkSettings = { parkAfterMs: number; parkedTtlMs: number };

export type ApprovalCheckpointCommit = {
  revision: number;
  manifestRef: string;
  manifestSha256: string;
  manifestVersion?: string;
  versionsHeld: boolean;
  transcriptBytes?: number;
  runtime?: RuntimeFingerprint;
  remoteBaseAttached?: string[];
  remoteBaseCommit?: string;
  answersThrough: number;
};

export type RegisterPendingResult =
  | {
      outcome: "registered" | "replayed";
      expiresAt: Date;
      expiresInMs: number;
    }
  | { outcome: "turn_not_found" }
  // The turn has an interrupt waiting on it: nothing new may hold it open.
  | { outcome: "turn_interrupted" }
  // `scheduled`: the turn is a run of a person's routine, which asks no one,
  // and nobody is told of the refusal but its result. `onGitHub`: a comment
  // there asked for it, and its answer tells what was not done.
  | { outcome: "no_approver"; scheduled?: true; onGitHub?: true }
  | { outcome: "switched_off" }
  // The id is taken by a different request, or by this one after it closed.
  | { outcome: "conflict" }
  | FenceRejection;

export type DeliveredAnswer = {
  sequence: number;
  answer: PostSessionAnswerRequest;
  inputHash: string;
  answerSurface?: SurfaceKind | null;
  /**
   * On an allow, whom it is judged on again before it is handed over,
   * whether auto mode refused the call (`classifier`), whether the allow was
   * withdrawn before (`withdrawAllowAtomic`), and whether it has ended: the
   * same call was denied since, or the session it was kept for started over.
   */
  allow?: {
    ownerScope: string;
    subject: unknown;
    refusedCall?: boolean;
    withdrawn?: boolean;
    ended?: boolean;
    /** The MCP server's question the allow answers. */
    confirm?: StoredMcpConfirm | undefined;
  };
};

/**
 * The settled reason of an allow whose giver the policy no longer lets
 * approve: its call, which auto mode refused, stays refused as if denied.
 * Written before the request settles; the settling keeps it.
 */
export const ALLOW_WITHDRAWN = "allow_refused";

export type PendingControlInput = {
  fence: WorkerFence;
  answersAfter: number;
  settled: PendingSettlement[];
  // How parked answers reached the turn this attempt carries on with.
  delivered?: ParkedDelivery[];
  // Present when the worker reads a boundary stop; `declined` is the public
  // id of the turn it will not stop. Absent, an open ask is declined for it.
  boundaryStop?: { declined?: string };
};

/**
 * A control intent the attempt owes an answer to. An interrupt names its
 * turn (the public turn id); a pause names none: it asks the attempt to
 * finish the one it has and take no other, and its id is the pause receipt's.
 * A park is the platform's pause for a turn left waiting on its requests,
 * and stops that turn where it waits. A boundary stop names the running turn
 * it asks to stop before its next tool, and why.
 */
export type DeliveredControl =
  | { controlId: string; kind: "interrupt"; turnId: string; issuedAt: Date }
  | { controlId: string; kind: "pause" | "park"; turnId: null; issuedAt: Date }
  | {
      controlId: string;
      kind: "boundary_stop";
      turnId: string;
      issuedAt: Date;
      reason: BoundaryStopReason;
    };

export type ParkDeclinedInput = {
  fence: WorkerFence;
  pauseControlId: string;
  reason: ParkDeclinedRequest["reason"];
};

// `reverted`: the park was the open pause and the session is active again.
export type ParkDeclinedResult =
  | { outcome: "ok"; reverted: boolean }
  | FenceRejection;

export type InvalidateApprovalCheckpointInput = {
  fence: WorkerFence;
  manifestRef: string;
};

// `invalidated` is false when this attempt committed no such checkpoint.
export type InvalidateApprovalCheckpointResult =
  | { outcome: "ok"; invalidated: boolean }
  | FenceRejection;

export type SessionAllowInput = {
  fence: WorkerFence;
  grantRequestId: string;
  /** The turn whose call the allow would cover: only its requester's. */
  turnId: string;
  /**
   * `session`: an allow kept for the session. `grant`: the allow a parked
   * request left for this turn, not yet spent.
   */
  allow: "session" | "grant";
  /** The call's input hash: a grant allows only the call it was asked for. */
  inputHash: string;
  /** Where the call is made: a grant that names its folder allows it there. */
  folder?: string | null;
};

// `grant` is null when the request is not such an allow of this session
// with its giver on record. `callerLimited` names what the turn's
// requester's caller limits refuse now, read only for an allow that stands
// otherwise.
export type SessionAllowResult =
  | {
      outcome: "ok";
      grant: { ownerScope: string; subject: unknown } | null;
      callerLimited?: CallerLimitDimension;
    }
  | FenceRejection;

export type PendingControlResult =
  | {
      outcome: "ok";
      answers: DeliveredAnswer[];
      control: DeliveredControl | null;
      /** This attempt's requests cancelled under it and not settled yet. */
      cancelled?: string[];
    }
  | FenceRejection;

export type PendingControlQuiet = "empty" | "stale" | "ask";

/** The worker half, fenced like every other post-claim call. */
export interface WorkerPendingStore {
  registerAtomic(input: RegisterPendingInput): Promise<RegisterPendingResult>;
  pendingControlAtomic(
    input: PendingControlInput,
  ): Promise<PendingControlResult>;
  // Read without a lock: whether pendingControlAtomic would hand anything
  // over or refuse the fence. True sends the poll to the fenced read.
  pendingControlDue(input: PendingControlInput): Promise<boolean>;
  // One read for a poll that reports nothing, judged without a lock.
  // "empty": the bearer token is a live gateway token of the fence's own
  // attempt, nothing is due, and no repository attachment waits. "stale": the
  // same token on a live attempt whose own epochs are the fence's, but the
  // session's epochs moved past it: they only rise, so the fenced read would
  // refuse it the same. "ask" sends the poll the whole way, which judges the
  // token and the fence as it always did.
  pendingControlQuiet(
    input: PendingControlInput & { tokenHash: WorkerTokenHash },
  ): Promise<PendingControlQuiet>;
  parkDeclinedAtomic(input: ParkDeclinedInput): Promise<ParkDeclinedResult>;
  invalidateApprovalCheckpointAtomic(
    input: InvalidateApprovalCheckpointInput,
  ): Promise<InvalidateApprovalCheckpointResult>;
  /** The giver of a session allow, read under this attempt's fence. */
  sessionAllowAtomic(input: SessionAllowInput): Promise<SessionAllowResult>;
  /**
   * Records that the policy refused the giver of an allow for a call auto
   * mode refused: `sessionAllowAtomic` then finds no grant, and the call
   * stands refused. Changes nothing for an allow spent, a request settled or
   * one that has a reason already.
   */
  withdrawAllowAtomic(input: {
    fence: WorkerFence;
    requestId: string;
  }): Promise<{ outcome: "ok" } | FenceRejection>;
}
