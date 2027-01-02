import type {
  AnswerChannelsRead,
  LookAroundSource,
  NamedPerson,
  RoutineHold,
  RoutineKind,
  RoutineRunReadReason,
  RoutineRunReason,
  RoutineSchedule,
  RoutineSkipReason,
  RoutineTimeZone,
  TaskProposalState,
  TurnStatus,
} from "@werft-ai/contracts";
import { CodedError } from "@werft-ai/runtime-core";
import type { Principal, RoleAction } from "../../access-control/index.ts";
import type { ListChange } from "../../list-change.ts";
import type { UpdateUnderWay } from "../../package-security/index.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { RoutineTick } from "../routine-tick.ts";
import type { LookAroundChannel } from "./look-around-channel-store.ts";
import type { LookAroundPlaceRead } from "./look-around-read-store.ts";

// Times are epoch ms, read on the database's clock.

/**
 * `paused` says why in `pausedReason`; `ended` is a one-time routine whose one
 * run is over; `deleted` keeps the row and its runs.
 */
export type RoutineState = "on" | "paused" | "ended" | "deleted";
/**
 * A person stopped it, or it stopped itself after runs missed in a row, or
 * (a look-around one) after runs in a row whose proposals were all ignored,
 * or another organization came to share the channel it posts in.
 */
export type RoutinePausedReason =
  | "person"
  | "misses"
  | "ignored"
  | "managing_team_changed"
  | "channel_shared";
/**
 * `skipped` is recorded ended; only `open` moves, to `ended`, `failed`, or
 * `skipped` when the server was down past its time.
 */
export type RoutineRunState = "open" | "ended" | "skipped" | "failed";

/** The Slack channel a routine's runs post in. */
export type ChannelRoutinePlace = {
  installationId: string;
  channelId: string;
  /** The thread its runs write in; null: a new thread under a notice each run. */
  threadTs: string | null;
  talk: null;
};

/** The agent's talk with a team, where each run is a new thread. */
export type TalkRoutinePlace = {
  installationId: null;
  channelId: null;
  threadTs: null;
  talk: {
    /** The team; its talk is closed once another manages the agent. */
    teamId: string;
    /** Who put it there, or last turned it on there: no run opens without them. */
    byUserId: string;
  };
};

export type RoutinePlace = ChannelRoutinePlace | TalkRoutinePlace;

export type ChannelRoutineRecord = RoutineFields & ChannelRoutinePlace;
export type TalkRoutineRecord = RoutineFields & TalkRoutinePlace;
export type RoutineRecord = ChannelRoutineRecord | TalkRoutineRecord;

type RoutineFields = {
  id: string;
  workspaceId: string;
  agentId: string;
  /** Kept as a record after the account is gone. */
  createdByUserId: string | null;
  name: string;
  instructions: string;
  /**
   * The channels a search found the posts in that the instructions were
   * written from; null for none, and once a person changes them.
   */
  foundBySearch: AnswerChannelsRead | null;
  /**
   * An agent told of a package update proposed it: no guest is to know of it,
   * whoever edited it since.
   */
  closedToGuests: boolean;
  schedule: RoutineSchedule;
  timeZone: RoutineTimeZone;
  /** Tokens one run may use before its session pauses; null: no such pause. */
  runTokenMax: number | null;
  kind: RoutineKind;
  /**
   * The places a `look_around` routine watches; empty while no one chose any,
   * and null for any other.
   */
  sources: LookAroundSource[] | null;
  /** The repository whose packages a `task` routine keeps updated. */
  updatesRepositoryId: string | null;
  /** Whether those are also the ones Dependabot alerts of. */
  includesDependabotAlerts: boolean;
  state: RoutineState;
  pausedReason: RoutinePausedReason | null;
  /** Null once no run is left, as after a one-time routine's run. */
  nextRunAt: number | null;
  consecutiveMisses: number;
  /**
   * Its maker was asked for in a private channel, or need not be. False on one
   * turned on by a release that did not ask then: its next run time asks.
   */
  makerChecked: boolean;
  /** Counts the saves of its name, instructions and schedule. */
  revision: number;
  createdAt: number;
  deletedAt: number | null;
};

export type RoutineCreateInput = NewRoutine & RoutinePlace;
/** One whose runs post in a Slack channel. */
export type ChannelRoutineCreateInput = NewRoutine & ChannelRoutinePlace;

type NewRoutine = Pick<
  RoutineFields,
  | "id"
  | "workspaceId"
  | "agentId"
  | "createdByUserId"
  | "name"
  | "instructions"
  | "schedule"
  | "timeZone"
  | "runTokenMax"
  | "kind"
  | "sources"
  | "nextRunAt"
> &
  Partial<
    Pick<
      RoutineFields,
      "foundBySearch" | "updatesRepositoryId" | "includesDependabotAlerts"
    >
  > & {
    /** Those the turn that proposed it was told of; none for a person's own. */
    toldUpdates?: RoutineToldUpdate[];
  };

/** A package update a routine holds what is said of, never the words. */
export type RoutineToldUpdate = {
  work_id: string;
  /** Where it was said; null where that is not known. */
  channel_ids: string[] | null;
  /** False where only that there is such work was told. */
  told_words: boolean;
};

export type RoutineRunRecord = {
  id: string;
  routineId: string;
  scheduledAt: number;
  /** A person started it, at `scheduledAt`. */
  manual: boolean;
  state: RoutineRunState;
  /**
   * Why the time did not run through: set on every `skipped` run and on a
   * `failed` one, but for a run failed before reasons were kept and one closed
   * on a deleted source.
   */
  reason: RoutineSkipReason | null;
  /** Scheduled times a `server_down` record covers; 0 on every other row. */
  missedCount: number;
  /** The run's notice in the channel, or its first line in the thread. */
  noticeTs: string | null;
  /** Several runs of a thread routine name the same session. */
  sessionId: string | null;
  /** The turn the run put in its session. */
  turnSequence: number | null;
  /** The session's provider tokens when the run opened. */
  sessionTokensAtStart: number | null;
  /**
   * The session's provider tokens when the run ended; null while it is open,
   * and on a run that ended with no session or before this was kept.
   */
  sessionTokensAtEnd: number | null;
  endedAt: number | null;
};

/** A run as the console reads it. */
export type RoutineRunRead = Omit<RoutineRunRecord, "reason"> & {
  reason: RoutineRunReadReason | null;
  /** Its session's provider tokens now; read only while the run is open. */
  sessionTokensNow: number | null;
  /**
   * What its session cost, as a decimal string; null with no session, one
   * another run or earlier work shares, or one whose cost `viewer` is not told.
   */
  costUsd: string | null;
  /** The run is open and its session is paused, or pausing, for its tokens. */
  pausedForTokens: boolean;
  /**
   * The run is open and its session is paused, or pausing, on a request
   * nobody answered; or the run was skipped while the work it would have
   * joined was paused so.
   */
  pausedForInput: boolean;
  /** How many of its requests were refused, as no one could answer them. */
  unansweredCalls: number;
  /** It ended with its answer, and the work of its last turn was not saved. */
  answerNotSaved: boolean;
  /**
   * The proposals it made, by how each stands, and how many of them all never
   * went up in the channel and will not, with those held back for who shares
   * the channel and those Slack did not take; and beside them, how many
   * targets it left to the next run as `unread`. All 0 on a `task` one's.
   */
  proposals: Record<
    | TaskProposalState
    | "unread"
    | "unposted"
    | "unposted_channel_shared"
    | "unposted_sharing_unconfirmed"
    | "unposted_refused",
    number
  >;
  /** The Slack channels it watched, in id order. */
  channels: Pick<
    LookAroundChannel,
    "channelId" | "name" | "state" | "reason" | "posts"
  >[];
  /** Which places it read; null when it was not judged. */
  placeReads: LookAroundPlaceRead[] | null;
  /**
   * The open update it was skipped for, its pull request only where `viewer`
   * may see the session that made it. One made by no session has nothing the
   * store judges by: whoever shows the run judges who is told of it.
   */
  underWay: (Omit<UpdateUnderWay, "sessionId"> & { ofSession: boolean }) | null;
};

/**
 * A look-around routine's runs since a time, summed, of the time its agent's
 * present managing team has had it.
 */
export type RoutineRunSums = {
  /** When that team came to it, if after the time asked for. */
  teamSince: Date | null;
  runs: number;
  proposals: number;
  started: number;
  /**
   * What the runs' own sessions cost in that time, as a decimal string: one
   * of a run before the team came may have gone on under it.
   */
  costUsd: string;
};

export type RoutineRunPage = {
  /** Newest scheduled time first. */
  runs: RoutineRunRead[];
  /** How many runs the routine has, whichever page this is. */
  total: number;
  nextCursor: string | null;
};

export type RoutineRight = RoleAction | "session.submit";

/**
 * Who changed a routine, for the receipt the change writes with it. A change
 * carries the `rights` its person was let make it by: one who no longer holds
 * them where it is saved, or is no longer active, is refused.
 */
export type RoutineAudit = {
  principal: Principal;
  receiptId: string;
  rights?: readonly RoutineRight[];
  /** Asked of an agent in words: how it was done, for the receipt. */
  asked?: Record<string, string>;
};

export type RoutineCreateAudit = RoutineAudit & {
  idempotencyKey: string;
  payloadHash: string;
};

export type RoutineCreateResult =
  | {
      outcome: "created" | "replayed";
      routine: RoutineRecord;
      receiptId: string;
    }
  | { outcome: "conflict" }
  | { outcome: "team_changed" };

export type RoutineTurnOn = {
  to: "on";
  nextRunAt: number | null;
  makerChecked: boolean;
  teamChangedAt: string | null;
  /** Where its runs go from now on; left out, where they went. */
  place?: RoutinePlace | undefined;
};

/** What a person saves of a routine; what is left out stays as it is. */
export type RoutineSave = {
  instructions: string;
  name?: string;
  /** Another schedule than it had, with that one's next time. */
  times?: Pick<RoutineRecord, "schedule" | "timeZone" | "nextRunAt">;
  includesDependabotAlerts?: boolean;
  /** Where its runs go from now on. */
  place?: RoutinePlace;
  /** The revision the person read; with another now, nothing is saved. */
  revision?: number | undefined;
};

/** `receiptId` is null when the routine was already where it was asked to go. */
export type RoutineMoveResult = {
  routine: RoutineRecord;
  receiptId: string | null;
};

/** The routine beside the last change of its agent's managing team. */
export type RoutineTeam = {
  /** When that change was; null when there was none. */
  changedAt: string | null;
  /** It was made before that change: whoever made it may stop it, not start. */
  madeForEarlier: boolean;
  /** Its agent was deleted, so it runs no more. */
  agentDeleted: boolean;
};

export type ClaimedRoutine = {
  routine: RoutineRecord;
  nowMs: number;
  /** The routine has a run still `open`. */
  previousRunOpen: boolean;
};

/** A mark `lookAroundShouldOpen` compares, as a look-around run keeps it. */
export type LookAroundRunMark = { sourceId: string; mark: string | null };

/** What a pass does with the routine it holds: `routineTick`'s answer. */
export type RoutineClaimDecision = RoutineTick & {
  /**
   * What the pass found of a maker not asked for yet: `in` marks it asked,
   * `unseen` also pauses the routine for misses with the time it records.
   */
  maker?: "in" | "unseen" | undefined;
  /** A look-around routine's marks when its time came, kept with the run. */
  marks?: LookAroundRunMark[] | undefined;
  /** The open update a time recorded as `unchanged` was skipped for. */
  underWay?: UpdateUnderWay | undefined;
};

export type RoutineClaim = {
  routine: RoutineRecord;
  /** Null when the decision recorded nothing or the time already had its run. */
  run: RoutineRunRecord | null;
  /**
   * The skip it recorded paused the routine for misses in a row, or, for a
   * maker not seen, paused it or ended a one-time one.
   */
  stopped: boolean;
};

export type RoutineRunFinish = {
  run: RoutineRunRecord;
  /** The routine, when this end paused it for misses in a row. */
  stopped: RoutineRecord | null;
};

export type RoutineRunSession = {
  sessionId: string;
  sessionTokensAtStart: number;
  turnSequence: number | null;
  noticeTs: string | null;
};

/** A session a run adds its turn to, as the run finds it. */
export type RoutineJoinedSession = {
  /** The status of its last turn; null with no turn. */
  lastTurn: TurnStatus | null;
  /** A turn of it waits on a person, the last or one before queued ones. */
  awaitsInput: boolean;
  /** A message a turn of it came from was deleted: it takes no turn again. */
  sourceDeleted: boolean;
  /** `sourceDeleted`, and no turn of it runs or waits on a person's answer. */
  stoppedOnDeletedSource: boolean;
  /** What it has spent so far. */
  providerTokens: number;
};

/** A run still `open`, with what ends it. */
export type OpenRoutineRun = {
  routine: RoutineRecord;
  /** The name of the person who made the routine; null once unknown. */
  createdByName: string | null;
  run: RoutineRunRecord;
  /**
   * The statuses of the turns the run's routine asked for in the run's
   * session, from the run's own turn on, oldest first; empty with no session.
   */
  turns: TurnStatus[];
};

/** Scheduled times of one reason that did not run. */
export type RoutineSkipCount = { reason: RoutineSkipReason; count: number };

/** A move the state table does not allow, such as anything out of `deleted`. */
export class RoutineTransitionRefusedError extends CodedError {
  constructor(
    readonly subject: "routine" | "run",
    readonly id: string,
    readonly to: string,
  ) {
    super(
      "ROUTINE_TRANSITION_REFUSED",
      `routine store: ${subject} ${id} cannot move to ${to}`,
    );
  }
}

export interface RoutineStore {
  /** Inserts the routine `on`. */
  create(input: RoutineCreateInput): Promise<RoutineRecord>;
  find(workspaceId: string, routineId: string): Promise<RoutineRecord | null>;
  /**
   * Why no run of the routine may open until a member saves its instructions;
   * null when one may.
   */
  holdOf(routineId: string): Promise<RoutineHold | null>;
  teamOf(routineId: string): Promise<RoutineTeam>;
  /**
   * Whether runs of a routine in a team's talk may open there now. `closed`:
   * another team manages the agent, or none. `writer_gone`: the talk is open,
   * and who put the routine in it may not write there.
   */
  talkStanding(routineId: string): Promise<"open" | "closed" | "writer_gone">;
  /** The same two for one read, dropped with it: many go together. */
  forOneRead?(): Pick<RoutineStore, "holdOf" | "teamOf">;
  /** When the agent's managing team last changed; null when it never did. */
  teamChangedAt(agentId: string): Promise<string | null>;
  /**
   * The `on` routines whose next run time has come, earliest first, `limit`
   * at most. Nothing is held: `claim` reads each again.
   */
  due(limit: number): Promise<RoutineRecord[]>;
  /**
   * The marks of the routine's latest run that ended, as it kept them; null
   * before one ended with marks. A run that failed read nothing, so the next
   * one does not compare with it. Null too while Slack did not take a proposal
   * of that latest run: nobody saw it, so the next run looks again. Null too
   * when that run left a target to the next one, or is not on record to have
   * read every place, but for one it asked nothing of once the channel was
   * told so: what changed there since it was last read is not seen.
   */
  lastMarks(routineId: string): Promise<LookAroundRunMark[] | null>;
  /**
   * Holds one `on` routine whose next run time has come, skipping any another
   * pass holds, and in the same transaction records what `decide` says: at
   * most one run per scheduled time, the next run time, the misses in a row
   * (`nextFailStreak`), and the pause they call for. With `only`, that
   * routine or none. Null when none is due.
   */
  claim(
    decide: (claimed: ClaimedRoutine) => RoutineClaimDecision,
    only?: { routineId: string },
  ): Promise<RoutineClaim | null>;
  /**
   * The runs still `open`, earliest scheduled time first, `limit` at most;
   * with `after`, those past that run in the same order.
   */
  openRuns(limit: number, after?: RoutineRunRecord): Promise<OpenRoutineRun[]>;
  /**
   * What did not run between the routine's last run that opened and this
   * one, by reason; a `server_down` record counts every time it covers.
   */
  skipsBefore(run: RoutineRunRecord): Promise<RoutineSkipCount[]>;
  /** The session a run would join; null when there is none. */
  joinedSession(sessionId: string): Promise<RoutineJoinedSession | null>;
  /** The session made under the run's own key; null when none was. */
  openedSession(
    run: Pick<RoutineRunRecord, "id">,
    workspaceId: string,
  ): Promise<string | null>;
  /** `on` to `paused`. */
  /** Never `channel_shared`: recording a share pauses its channel's routines. */
  pause(
    routineId: string,
    reason: Exclude<RoutinePausedReason, "channel_shared">,
  ): Promise<RoutineRecord>;
  /**
   * `paused` to `on` from `nextRunAt`, with no misses in a row. The maker
   * counts as asked for only when `makerChecked`; otherwise the flag stays.
   */
  resume(
    routineId: string,
    nextRunAt: number | null,
    makerChecked: boolean,
  ): Promise<RoutineRecord>;
  /** `on`, `paused` or `ended` to `deleted`. */
  remove(routineId: string): Promise<RoutineRecord>;
  /**
   * Notes the session an `open` run put its turn in, and what repository that
   * session updates when its routine does.
   */
  attachRunSession(
    runId: string,
    session: RoutineRunSession,
  ): Promise<RoutineRunRecord>;
  /**
   * `open` to `ended`, which clears the misses in a row, or to `failed` for
   * `reason`, which adds one and pauses an `on` routine it brings to the stop;
   * for `source_deleted` the misses in a row stay as they are.
   * A one-time routine with no time left is `ended` instead, however its run
   * went: here, and where `claim` or `skipRun` skips it. A run a person
   * started changes nothing of its routine.
   */
  finishRun(runId: string, state: "ended"): Promise<RoutineRunFinish>;
  finishRun(
    runId: string,
    state: "failed",
    reason: RoutineRunReason,
  ): Promise<RoutineRunFinish>;
  /**
   * Whether a budget refused a model call of a turn the run's routine asked
   * for in the run's session: a budget account or a limit of the session.
   */
  runBudgetRefused(run: RoutineRunRecord): Promise<boolean>;
  /**
   * `open` to `skipped`, as one time the server was down, for who is in the
   * channel or could not be told to be, or with nothing left to do that is
   * known of: the misses in a row stay as they are.
   */
  skipRun(
    runId: string,
    reason:
      | "server_down"
      | "sharing_unconfirmed"
      | "membership_unconfirmed"
      | "channel_guests"
      | "unchanged"
      | "source_unreadable",
    underWay?: UpdateUnderWay,
  ): Promise<RoutineRunRecord>;
  /** The routine's runs, newest scheduled time first. */
  runs(routineId: string): Promise<RoutineRunRecord[]>;
  /** The agent's routines not deleted, newest first. */
  list(workspaceId: string, agentId: string): Promise<RoutineRecord[]>;
  /** Who made the routine, by name; none for no member of its workspace. */
  makerOf(
    routine: Pick<RoutineRecord, "workspaceId" | "createdByUserId">,
  ): Promise<NamedPerson[]>;
  /**
   * A page of the routine's runs, `size` at most. A run whose session `viewer`
   * may not see is there, its `sessionId` null.
   */
  runPage(
    routineId: string,
    page: { viewer: SessionViewer; cursor?: string; size: number },
  ): Promise<RoutineRunPage>;
  /** The routine's runs scheduled at `since` or after: see the type. */
  runSums(routineId: string, since: number): Promise<RoutineRunSums>;
  /**
   * `create` with a `create_routine` receipt, once per idempotency key: the
   * key again with the same payload answers the routine it made. It was judged
   * as of `teamChangedAt`: `team_changed` when the agent's managing team
   * changed since, nothing made. One that updates a repository takes the place
   * of the workspace's present one, which is deleted with its own receipt.
   */
  createAudited(
    input: RoutineCreateInput,
    teamChangedAt: string | null,
    audit: RoutineCreateAudit,
  ): Promise<RoutineCreateResult>;
  /**
   * `pause` (by a person), `resume` or `remove` of a routine of the
   * workspace, with its receipt. Null when the workspace has no such routine.
   * Turning it on was judged as of `teamChangedAt` (`RoutineTeam.changedAt`):
   * `team_changed` when its agent's managing team changed since, nothing done.
   */
  moveAudited(
    workspaceId: string,
    routineId: string,
    move: { to: "paused" } | RoutineTurnOn | { to: "deleted" },
    audit: RoutineAudit,
  ): Promise<RoutineMoveResult | "team_changed" | null>;
  /**
   * Changes the channels a look-around routine watches as they are then, its
   * other places as they are; one it watched already keeps its id. Writes a
   * `set_routine_channels` receipt with the ids before and after, or none
   * when they are the same. Null when the workspace has no such routine.
   */
  setChannelsAudited(
    workspaceId: string,
    routineId: string,
    change: ListChange,
    audit: RoutineAudit,
  ): Promise<RoutineMoveResult | "list_changed" | null>;
  /**
   * The one way a routine's instructions are saved: they are the word of
   * whoever saves them from then on, changed or not, and whatever else is
   * saved with them. Its receipt names what changed and none of the words.
   * Null when the workspace has no such routine that may still run. Judged as
   * of `teamChangedAt`, as turning one on is.
   */
  saveAudited(
    workspaceId: string,
    routineId: string,
    save: RoutineSave,
    audit: RoutineAudit & {
      operation: "save_routine_instructions" | "edit_routine";
      teamChangedAt: string | null;
    },
  ): Promise<
    | { routine: RoutineRecord; receiptId: string }
    | "moved"
    | "team_changed"
    | null
  >;
  /**
   * Opens a run now, its next time as it was, unless one is open or `block`
   * is in the way: that is answered, with a failed receipt and no run. Null
   * when the workspace has no such routine that may still run. Judged as of
   * `teamChangedAt`, as turning one on is.
   */
  runNowAudited(
    workspaceId: string,
    routineId: string,
    way: { block: RoutineRunReadReason | null; marks?: LookAroundRunMark[] },
    audit: RoutineAudit & { teamChangedAt: string | null },
  ): Promise<
    { runId: string } | { block: RoutineRunReadReason } | "team_changed" | null
  >;
}
