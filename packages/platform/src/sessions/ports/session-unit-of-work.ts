import type {
  AdmissionState,
  AnswerChannelsRead,
  AuditAuthorKind,
  AuthorizationSubject,
  BudgetOwnerKind,
  CarriedTurnView,
  ConversationId,
  ConversationTurnId,
  CountSessionsQuery,
  CountSessionsResponse,
  CreateSessionResponse,
  GitHubPolicySource,
  InputOrigin,
  ListSessionsQuery,
  ListTurnsQuery,
  NewSessionShareScope,
  PermissionWaitRequest,
  PostSessionMessageResponse,
  ReceiptRead,
  RequesterAuth,
  RoutineScheduleInput,
  SESSION_CARRY_REFUSALS,
  SessionDetail,
  SessionExtension,
  SessionId,
  SessionRefusedLimit,
  SessionSummary,
  SpecSource,
  SseEvent,
  SurfaceKind,
  TaskClosing,
  TaskInterpretation,
  TurnDetail,
  TurnSummary,
  WorkerRuntime,
} from "@werft-ai/contracts";
import type {
  CallerLimitDimension,
  Principal,
} from "../../access-control/index.ts";
import type { SessionForkStatus } from "../../checkpoints/ports/session-fork-store.ts";
import type { SessionBudget } from "../../limits/index.ts";
import type { SessionTitleSource } from "../../titles/ports/session-title-store.ts";
import type {
  SessionViewer,
  SessionViewerIdentity,
} from "./session-share-store.ts";
import type { AskingBot, StartPlace } from "./session-start-channels.ts";

// Checked inside the acceptance transaction, after an idempotent replay has
// been answered: a replay is never refused for a limit.
export type InputLimits = {
  storageLimitBytes: number;
  /** Left out, a person's input does not wake a heavy token use pause. */
  budget?: SessionBudget;
};

// A function is asked only for a new input and throws while the limits
// cannot be read, so a replay answers then too. Synchronous: nothing waits
// between the replay check and the insert.
export type InputLimitsSource = InputLimits | (() => InputLimits);

export function inputLimitsOf(source: InputLimitsSource): InputLimits {
  return typeof source === "function" ? source() : source;
}

// Why an input was not queued although nothing else was wrong with it: the
// message would take retained content past the installation's limit.
export type InputLimitRefusal = { outcome: "storage_exhausted" };

/** The Slack channels a session is told of; null when which is not known. */
export type ToldChannels = { channels: readonly string[] | null };

/**
 * A task session's server part, written with the session: the
 * requester's message (its input is the one turn 1 takes), the agent's
 * reading of it and the closing rules in force. What turn 1 carries of what
 * was read before it comes with the input's origin. However many tasks its
 * conversation or its agent has open, it opens.
 */
export type AcceptSessionTask = {
  requestText: string;
  interpretation: TaskInterpretation;
  closing: TaskClosing;
};

/**
 * Where an input came from. `intake` is what the surface's part in the
 * acceptance takes of it; the acceptance hands it to that part and does not
 * keep the object itself.
 */
export type SessionInputOrigin = InputOrigin & { intake?: unknown };

/**
 * What woke the conversation turn an input comes from. The input is judged
 * as the principal's, the person whose request goes on; its turn is the
 * agent's own work, with that person as its root. One that the answers of
 * other agents woke (`handoff_turn`, by its own id) is still that person's,
 * through those agents. A woken turn took no post, so a task it starts keeps
 * none as its request.
 */
export type WokenBy =
  | { method: "follow_up"; follow_up_id: string }
  | { method: "handoff_turn"; handoff_turn_id: string }
  // A run of a person's own routine: it came in on no login, so its root is
  // that person with the credential they last set the routine's words on.
  | { method: "person_routine"; routine_id: string; asked_on: RequesterAuth }
  // A comment on GitHub: its root is who wrote it, known by the account they
  // linked.
  | {
      method: "github_mention";
      mention_id: string;
      asks_change?: true;
      asked_on: RequesterAuth;
    }
  | Pick<Extract<RequesterAuth, { method: "wait" }>, "method" | "wait_id">;

/**
 * The sender's own uploads an input takes, in the order they are shown.
 * `ofInputs`: they came with DM messages of theirs, whose words name them in
 * `message` already; otherwise the write puts their names under it.
 */
export type InputFiles = { ids: readonly string[]; ofInputs?: true };

/** Its files' names do not fit under the message. */
export type MessageTooLargeRefusal = { outcome: "message_too_large" };
/** A file is not the sender's to send, or a message has it already. */
export type FileUnavailableRefusal = { outcome: "file_unavailable" };

export type AcceptSessionInput = {
  files?: InputFiles;
  principal: Principal;
  wokenBy?: WokenBy;
  idempotencyKey: string;
  payloadHash: string;
  // Where the first input came from: its surface is `channel`'s.
  origin?: SessionInputOrigin;
  // What other turns read to write the message (`ReadBefore`), handed to the
  // surface's part as an origin's `intake` is.
  readBefore?: unknown;
  // The surface the creating request came from, kept as the session's
  // channel; left out, the session records none.
  channel?: SurfaceKind;
  // The request span's traceparent for turn 1; see AppendMessageInput.
  traceContext?: string;
  // As `AppendMessageInput.timeZone`, for turn 1.
  timeZone?: string;
  // As given, or derived from the message; null when neither has text.
  title?: string | null;
  // `user` when the request gave one; left out, it is `derived`.
  titleSource?: SessionTitleSource;
  // null when the catalog no longer lists the repository: a replay of an
  // earlier acceptance must still succeed, a new request must not. "none"
  // for a session started without one.
  repository: { id: string; url: string; branch: string } | "none" | null;
  // Already checked against the release; left out, the column stays null.
  attachedRepositoryIds?: string[];
  extensions?: SessionExtension[];
  // The pinned bundles the engine is given another plugin name for, kept in
  // the acceptance receipt only (`extension_plugins`); a claim works them out
  // again from the pinned versions.
  extensionPlugins?: { name: string; plugin_name: string }[];
  extensionsRefused?: true;
  /** Absent: `release`. */
  githubPolicySource?: GitHubPolicySource;
  /**
   * Set for an `agent` session: the store reads the agent's GitHub settings
   * and switch inside the creating transaction, holding the settings row so
   * they cannot change before the session exists, and keeps them as the
   * session's start snapshot.
   */
  captureGitHubPolicyStart?: true;
  // The model the session runs; the store pins the release's spec on it.
  // Left out, the session does not run (a replay only).
  model?: string;
  // The connection declared `billing: none`; fixed on the session for good.
  unmetered?: boolean;
  // The agent release the session belongs to and runs the spec of.
  agentReleaseId: string;
  // The policy found the agent private and the requester outside it:
  // only a replay of an earlier acceptance goes through. Without
  // it the write still judges the requester over locked rows. Carries the
  // visibility result and nothing else.
  agentPrivate?: true;
  callerLimited?: CallerLimitDimension;
  callerSubject?: AuthorizationSubject;
  // The chat thread's link the session is made for. Gone, no session is made
  // (`conflict`): its reservation was given up on.
  threadLinkId?: string;
  // The conversation turn whose spawn_task the session is made for. Ended with
  // no session, or stopped, no session is made (`conflict`).
  taskTurnId?: ConversationTurnId;
  // The question about a person's own account whose answer opens the session:
  // it is theirs alone, attached to the thread they were asked in, in the
  // same transaction.
  accountAskId?: string;
  // The pinned agent is paused or archived, or the release never approved:
  // only a replay of an earlier acceptance goes through.
  notRunnableReason?: "agent_inactive" | "settings_unapproved";
  // A session started in a direct message is seen by its creator alone;
  // left out, by the whole workspace.
  shareScope?: "private" | "private_channel";
  // What its creator, a person signed in to the console, chose: kept as
  // their choice for the next session in this workspace, written with the
  // session so a refused or replayed start leaves it as it was.
  rememberShareScope?: NewSessionShareScope;
  // The conversation the session belongs to, kept with it; a task's open
  // tasks are counted per conversation. Left out, none (a standalone
  // session).
  parentConversationId?: ConversationId;
  // The person's or the team's talk with the agent whose thread the session is
  // from its start; refused (`talk_closed`) unless it is open to the requester.
  // A team's is no parent: its sessions are the managing team's to see.
  talkId?: ConversationId;
  // A preview: the write refuses it unless the requester, a person, still
  // manages the release's agent over the locked rows.
  preview?: true;
  // It is told of channels other than its own: no guest ever sees it, and
  // what it says in Slack is held to those channels' readers. A fork takes its
  // source's word for it, whatever is said here.
  closedToGuests?: ToldChannels;
  // The channels a search found posts in that its message was written from:
  // its answers in Slack say so. A fork takes its source's here too.
  foundBySearch?: AnswerChannelsRead;
  // Its words stay its person's: neither it nor a session that takes them
  // from it is ever opened to anyone else.
  staysPrivate?: true;
  // The session's own waits, kept as given: a request takes the lower of
  // them and the installation's when it is raised.
  permissionWait?: PermissionWaitRequest;
  // Set for a task a conversation turn opens; needs parentConversationId,
  // and its origin, or `readBefore` naming the message it was asked in.
  task?: AcceptSessionTask;
  /**
   * Opens the session a copied fork (session_forks) waits to be: the session
   * takes the fork's id and its copied checkpoint as its first, in this one
   * transaction, and `linkId` names a surface link reserved for it, filled
   * in the same. A fork not copied yet opens nothing (`fork_not_copied`).
   */
  fork?: { id: string; linkId?: string };
  /**
   * The session carries on another's conversation: its words as the requester
   * was shown them just before. Which of them go, and whether the requester
   * still sees that session, is judged again over its locked row.
   */
  carry?: {
    sessionId: string;
    turns: readonly CarriedTurn[];
    /**
     * The new session is the next thread of the same conversation, one that
     * goes on from this ended one: `askedOf` is the thread the person spoke
     * in, which this one may come after. Where they already see a thread that
     * goes on from it, none is made (`continued`).
     */
    thread?: { askedOf: string; viewer: SessionViewer };
  };
  // The session does work another agent handed on: the handoff's id. Who
  // handed it and from where is read from that record, held here.
  handoffId?: string;
  // As `AppendMessageInput.draftId`, for a new session of the agent.
  draftId?: string;
  message: string;
  limits: InputLimitsSource;
};

/** What was said in turn `turn` of a session another carries on. */
export type CarriedTurn = {
  turn: number;
  asked: string | null;
  askedBy: string | null;
  answered: string | null;
  /** The file storage lost records that some of the answer may have been in. */
  answerLost: boolean;
};

/** `not_found`: the requester does not see the session (any more). */
export type CarryRefusal =
  | "not_found"
  | (typeof SESSION_CARRY_REFUSALS)[number];

export type AcceptSessionResult =
  | { outcome: "carry_refused"; reason: CarryRefusal }
  /** Of `carry.thread`: `sessionId` goes on from it already. */
  | { outcome: "continued"; sessionId: SessionId }
  /** Of `talkId`: the requester may not speak there (any more). */
  | { outcome: "talk_closed" }
  /** The handoff no longer waits for a session: its giver was stopped. */
  | { outcome: "handoff_ended" }
  /** Of `draftId`: it is not what its person was shown, or it went already. */
  | { outcome: "draft_changed" }
  /** `status` is where the fork stands; null when the owner has no such fork. */
  | { outcome: "fork_not_copied"; status: SessionForkStatus | null }
  | { outcome: "accepted" | "replayed"; response: CreateSessionResponse }
  | { outcome: "conflict" | "unsupported" }
  | { outcome: "actor_inactive" }
  /** The agent is private and the requester is not among those who use it. */
  | { outcome: "agent_private" }
  | { outcome: "caller_limited"; dimension: CallerLimitDimension }
  /** A preview by someone who no longer manages the agent. */
  | { outcome: "preview_refused" }
  | {
      outcome: "not_runnable";
      /**
       * `workspace_stopped`: the whole workspace is emergency-stopped.
       * `agent_budget_zero`: no owner has given the agent a budget.
       */
      reason:
        | "agent_inactive"
        | "settings_unapproved"
        | "workspace_stopped"
        | "agent_budget_zero";
    }
  /** A source the input came from was deleted; no session was created. */
  | { outcome: "source_deleted" }
  /** An owner emergency-stopped the agent where the input came from. */
  | { outcome: "emergency_stopped" }
  | FileUnavailableRefusal
  | MessageTooLargeRefusal
  | InputLimitRefusal;

/**
 * An emergency stop holds the session: one of its Slack channel or its
 * agent, or, with `workspaceStopped`, one of its whole workspace, whose
 * refusal left the failed receipt `receiptId`.
 */
export type EmergencyStoppedRefusal =
  | { outcome: "emergency_stopped"; workspaceStopped?: undefined }
  | { outcome: "emergency_stopped"; workspaceStopped: true; receiptId: string };

/** The session's agent was deleted: the session is only read from then on. */
export type AgentDeletedRefusal = { outcome: "agent_deleted" };

/** What came back of a handoff, as its record names it. */
export type HandedReturn = {
  id: string;
  state: string;
  messageId: string | null;
  emptied: boolean;
  notForAll: boolean;
};

export type AppendMessageInput = {
  files?: InputFiles;
  principal: Principal;
  wokenBy?: WokenBy;
  sessionId: string;
  idempotencyKey: string;
  payloadHash: string;
  message: string;
  limits: InputLimitsSource;
  // Where the input came from, as AcceptSessionInput.origin.
  origin?: SessionInputOrigin;
  // Where the input came from; left out, the turn records none.
  channel?: SurfaceKind;
  // The request span's W3C traceparent, stored with the turn as opaque text;
  // platform never parses it.
  traceContext?: string;
  // The IANA zone the sender's browser was in, kept with the turn: its days
  // are counted there. Left out where none was sent, or no such zone is known.
  timeZone?: string;
  // As `AcceptSessionInput.agentPrivate`: only a replay goes through.
  agentPrivate?: true;
  callerSubject?: AuthorizationSubject;
  // As `AcceptSessionInput.foundBySearch`: the session's answers say so from
  // here on, beside any it was opened with.
  foundBySearch?: AnswerChannelsRead;
  // As `AcceptSessionInput.staysPrivate`, from this message on: one given to a
  // session its person alone sees.
  staysPrivate?: true;
  /**
   * Asks to undo a message taken out, which was this turn: work that rests
   * goes on resting.
   */
  undoes?: number;
  /**
   * The conversation turn that hands this message to the session:
   * the turn is the request's key, in a scope of its own that no key a
   * caller sends for a message can name, so `idempotencyKey` is not used.
   */
  conversationTurnId?: ConversationTurnId;
  /**
   * The public id of a turn of this session that its worker's lost lease
   * ended (`WORKER_OWNERSHIP_LOST_REASON`): the new turn takes that turn's
   * input, read from the turn, and `message` is not used. `not_found` for
   * any other turn, `superseded` once any later turn follows it. The caller is
   * judged as for any input of their own. The
   * turn is the request's key, apart from every key sent for a message, so
   * `idempotencyKey` is not used either: one lost turn, one continuation.
   */
  continueTurn?: number;
  /**
   * What the agent that handed the session its work wrote back to it, by its
   * id in the handoff's record. The one input such a session takes: any
   * other is `handed_work`.
   */
  handoffMessageId?: string;
  /**
   * What came back of work this session handed on, each by its record. The
   * input is refused (`handoff_ended`) when any of it changed since.
   */
  handoffReturns?: readonly HandedReturn[];
  /**
   * The message is one the assistant sends in its person's name, by its
   * draft. It is refused (`draft_changed`) unless it is that text, and the
   * place and who reads there are as its person was shown them.
   */
  draftId?: string;
  /** A session the assistant asked for by this draft is over, and it is told. */
  draftEndedId?: string;
  // As `AcceptSessionInput.readBefore`.
  readBefore?: unknown;
};

export type AppendMessageResult =
  | { outcome: "accepted" | "replayed"; response: PostSessionMessageResponse }
  /** The session does another agent's work and takes only its answers. */
  | { outcome: "handed_work" }
  /** The handoff no longer waits for the answer. */
  | { outcome: "handoff_ended" }
  /** As of `AcceptSessionResult`. */
  | { outcome: "draft_changed" }
  /** `view_only`: the sender may only view the session now (`shareAccess`). */
  | { outcome: "conflict" | "not_found" | "view_only" }
  /** A continuation of a lost turn that a later turn of the session follows. */
  | { outcome: "superseded" }
  /** A continuation of a turn whose message was edited after the turn took it. */
  | { outcome: "source_edited" }
  /** A continuation asked for on the console, of a turn that names no person. */
  | { outcome: "writer_unnamed" }
  /** A session the requester sees, of an agent they may not use. */
  | { outcome: "agent_private" }
  /** No owner has given the session's agent a budget. */
  | { outcome: "agent_budget_zero" }
  | { outcome: "caller_limited"; dimension: CallerLimitDimension }
  /** A preview session's sender no longer manages its agent. */
  | { outcome: "preview_refused" }
  // The session exists but its admission state does not take new input.
  | { outcome: "rejected"; admissionState: Exclude<AdmissionState, "active"> }
  // The session cannot be checkpointed (blocking pending reason): a turn run
  // now could never be reported as durably finished, so none is accepted.
  // `reason` is the stored text, which may be one a newer build recorded.
  | { outcome: "checkpoint_unavailable"; reason: string }
  | { outcome: "awaiting_takeover" }
  // An owner emergency-stopped the agent where the session came from, or
  // its whole workspace.
  | EmergencyStoppedRefusal
  | AgentDeletedRefusal
  | { outcome: "actor_inactive" }
  // The input would revive a failed session that has no spec pin on its own
  // model, which an authoritative pin refuses; nothing is recorded.
  | { outcome: "pin_required" }
  /**
   * The turn would carry a source that was deleted: the input's own,
   * or one an earlier turn of the session came from. sessionStopped when
   * the session is stopped for it (source_deleted_at) and takes no input at
   * all. Nothing is recorded.
   */
  | { outcome: "source_deleted"; sessionStopped?: true }
  | FileUnavailableRefusal
  | MessageTooLargeRefusal
  | InputLimitRefusal;

// Storage rows carry the session's spec source; the service turns it into
// the runtime view. Null for a session with no spec pin.
export type StartingRoutine = {
  id: string;
  name: string;
  agentId: string;
  scheduleText: string;
  schedule: RoutineScheduleInput;
  timeZone: string;
  deleted: boolean;
};

export type SessionRecord = Omit<
  SessionSummary,
  "runtime" | "routine_source"
> & {
  spec: SpecSource | null;
  /** Undefined for other sessions, null when the starting routine is gone. */
  startingRoutine?: StartingRoutine | null;
  // Where the session started in Slack, for the service to name the channel
  // for the viewer. Never exposed.
  slackPlace?: StartPlace | null;
};
// A turn as stored; `slackPlace` and `startingRoutine` as on SessionRecord,
// `slackBot` for the service to name the bot that asked, `agentId` the
// session's agent for it to read a Slack text's names as, `askedByUserId` the
// person whose request it is, also of a turn the agent goes on with by itself.
// Never exposed.
export type TurnRecord<T extends TurnSummary = TurnSummary> = T & {
  agentId?: string | null;
  startingRoutine?: StartingRoutine | null;
  /** The routine of the session's own person that opened it, if one did. */
  personRoutine?: { routineId: string; name: string; deleted: boolean };
  slackPlace?: StartPlace | null;
  slackBot?: AskingBot | null;
  askedByUserId?: string | null;
};
export type SessionDetailRecord = Omit<
  SessionDetail,
  "runtime" | "routine_source"
> & {
  spec: SpecSource | null;
  startingRoutine?: StartingRoutine | null;
  slackPlace?: StartPlace | null;
  // The channel whose emergency stop holds the session, named as `slackPlace`
  // is. Never exposed.
  stoppedPlace?: StartPlace | null;
  // What the session has spent; the service turns it into `attention`
  // against the current limit, so a changed limit applies at once.
  spent_usd: number;
  provider_tokens: number;
  // What the claim matches against the catalog, so the service can say the
  // catalog no longer allows it. Never exposed: the URL may embed
  // a credential. Null for a session accepted without a repository.
  repo_url: string | null;
  branch: string | null;
  // The row's own value: `none` for a session accepted without a
  // repository, `repository` for every other, a row from before the catalog
  // included. Never exposed.
  repository_mode: "repository" | "none";
  github_policy_source: string;
  // Whether the session row names an execution now. `execution` alone cannot
  // say: once released it still shows the last attempt's. Never exposed.
  holds_execution: boolean;
  // The runtime of the worker running the session now; null or absent when
  // none does. Never exposed: the service makes it `isolation_level`.
  running_runtime?: WorkerRuntime | null;
  // Whose budget account refused one of the session's calls since its last
  // completed turn; null when none did. The service makes it `attention`
  // only below the session's own limit, which outranks it. `reserveCostUsd`:
  // only the call's reserve took the account over the budget, at that cost,
  // with `budgetLeftUsd` left of it; neither for a refusal an older image kept.
  // `timeZone`: the one its month lifts in; none for a refusal an older
  // image kept, which lifts in UTC. `liftsOn`: the day there.
  budget_account_refused: {
    owner: BudgetOwnerKind;
    reserveCostUsd: number | null;
    budgetLeftUsd?: number | null;
    timeZone?: string | null;
    liftsOn?: string | null;
    /** Other calls held what the call needed until its wait ended. */
    held?: boolean;
  } | null;
  // Which of the session's own limits refused a call at its open since its
  // last completed turn; null when none did. Never exposed as is.
  session_limit_refused: SessionRefusedLimit | null;
};

export interface SessionUnitOfWork {
  acceptInputAtomic(input: AcceptSessionInput): Promise<AcceptSessionResult>;
  appendInputAtomic(input: AppendMessageInput): Promise<AppendMessageResult>;
}
export type InputAcceptance = Pick<
  SessionUnitOfWork,
  "acceptInputAtomic" | "appendInputAtomic"
>;

// A page cursor the reader did not issue; the routes answer it with 400.
export class InvalidCursorError extends Error {
  constructor() {
    super("Invalid cursor");
  }
}

export type AuditMcpAccounts = {
  /**
   * The turn's tools on record, by server and the server's own name for the
   * tool: `personal` once any call of it used a person's own connection,
   * `unrecorded` once one that went out does not say whose it used.
   */
  tools: readonly {
    server: string;
    tool: string;
    account: "shared" | "personal" | "unrecorded";
  }[];
  /**
   * Whether any turn so far has a tool that is not `shared`, those of the
   * sessions its workspace was copied from included.
   */
  beforeOrIn: boolean;
};

export interface SessionReader {
  // Only the sessions visible to `viewer`.
  listSessions(
    ownerId: string,
    query: ListSessionsQuery,
    viewer: SessionViewer,
  ): Promise<{ items: SessionRecord[]; next_cursor: string | null }>;
  // What listSessions would return across every page, per status.
  countSessions(
    ownerId: string,
    query: CountSessionsQuery,
    viewer: SessionViewer,
  ): Promise<CountSessionsResponse>;
  // With `viewer`, a session whose agent the viewer may not use carries no
  // agent (`agent_hidden`); without, the read is internal and shows it.
  getSession(
    ownerId: string,
    sessionId: string,
    viewer?: SessionViewer,
  ): Promise<SessionDetailRecord | null>;
  // The sessions whose title an audit read leaves out; null when the
  // workspace leaves no Slack text out of audit reads.
  auditHiddenTitles(
    ownerId: string,
    sessionIds: readonly string[],
  ): Promise<ReadonlySet<string> | null>;
  // Tool names and call counts of the turns named, by turn id.
  auditToolCalls(
    ownerId: string,
    sessionId: string,
    turnIds: readonly string[],
  ): Promise<ReadonlyMap<string, { name: string; count: number }[]>>;
  // Whose connections the MCP calls of the session went out on, up to the last
  // one a result stored on the turn named can hold, also after its end.
  auditMcpAccounts(
    ownerId: string,
    sessionId: string,
    turnId: string,
  ): Promise<AuditMcpAccounts>;
  // The stored instruction, end reason and answer of the turns named, by turn
  // id, also for a turn every other read shows without them.
  auditStoredTexts(
    ownerId: string,
    sessionId: string,
    turnIds: readonly string[],
  ): Promise<
    ReadonlyMap<
      string,
      {
        message: string;
        // Null for an instruction no person sent in Slack.
        author_kind: AuditAuthorKind | null;
        terminal_reason: string | null;
        answer: string | null;
        answer_archived: boolean;
      }
    >
  >;
  // Of the turns named, those that carry answers: whether a person wrote any
  // in Slack. One whose surfaces do not say is left out.
  auditAnsweredInSlack(
    ownerId: string,
    sessionId: string,
    turnIds: readonly string[],
  ): Promise<ReadonlyMap<string, boolean>>;
  // null when the session is not visible to the owner.
  listTurns(
    ownerId: string,
    sessionId: string,
    query: ListTurnsQuery,
    readBy?: ReadBy,
  ): Promise<{
    items: TurnRecord[];
    next_cursor: string | null;
  } | null>;
  /**
   * What was said in the session `sessionId` carries on; empty for none.
   * With `said`, its own words, what a session carrying it on now would take.
   */
  carriedTurns(
    ownerId: string,
    sessionId: string,
    said?: readonly CarriedTurn[],
  ): Promise<CarriedTurnView[]>;
  // null when the session or the turn is not visible to the owner.
  getTurn(
    ownerId: string,
    sessionId: string,
    turnId: string,
    readBy?: ReadBy,
  ): Promise<TurnRecord<TurnDetail> | null>;
  // null when the receipt does not exist or belongs to another owner.
  getReceipt(ownerId: string, receiptId: string): Promise<ReceiptRead | null>;
  /** The agent a routine is of, deleted or not; null for no such routine. */
  routineAgent(ownerId: string, routineId: string): Promise<string | null>;
  /**
   * Which of these agents and releases `viewer` is not told of: the ids
   * given that name such an agent or a release of one, and, when `sessionId`
   * is given, that session's own agent and release when it is one; for
   * `routineId`, the routine's agent. An id of no agent is not hidden; there
   * is nothing to hide.
   */
  hiddenAgentRefs(
    ownerId: string,
    viewer: SessionViewerIdentity & Pick<SessionViewer, "guest">,
    refs: {
      agentIds: readonly string[];
      releaseIds: readonly string[];
      sessionId: string | null;
      routineId?: string;
    },
  ): Promise<{
    agentIds: ReadonlySet<string>;
    releaseIds: ReadonlySet<string>;
  }>;
  /**
   * Whether the reader, who `manages` its agent or not, reads the memory file
   * where it is now, and which of its agent's folders; null, that it was in
   * none, by whether they read all it is from. A file that is gone is read by
   * nobody: nothing says who read it.
   */
  memoryFileShown(
    reader: { viewer: SessionViewer; manages: boolean },
    named: { documentId: string | null; folderIds: readonly (string | null)[] },
  ): Promise<{ file: boolean; folderIds: ReadonlySet<string | null> }>;
  // Events after the cursor in session order: at most `limit` rows and,
  // past the first row, at most `maxBytes` of payload, so one page never
  // holds more memory than that whatever the history looks like. `more` is
  // false only when the page reached the high-watermark; a page cut short by
  // either bound says true so the caller keeps replaying instead of waiting.
  // null when the session is not visible to the owner.
  readEvents(
    ownerId: string,
    sessionId: string,
    query: ReadEventsQuery,
    readBy?: ReadBy,
  ): Promise<EventPage | null>;
}

/**
 * Whoever a session's turns or events are read for: what an agent wrote in a
 * session they cannot see is left out of them. Asked only where there is any.
 * Without it the read is internal, or an audit's, and shows them whole.
 */
export type ReadBy = () => Promise<SessionViewer>;

export type ReadEventsQuery = {
  after?: string;
  limit: number;
  maxBytes: number;
  // Only the events of this turn; the page is null when the session has no
  // such turn.
  turnId?: string;
};

export type EventPage = {
  items: SseEvent[];
  more: boolean;
};
