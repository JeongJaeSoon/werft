import type { UserLocale } from "../access-control/auth.ts";
import {
  type SlackNotice,
  type SlackNoticeWord,
  slackNoticeText,
} from "./slack-notices.ts";
import {
  type SlackPublicLine,
  slackPublicLineText,
} from "./slack-public-lines.ts";

/**
 * What a line of Werft's is to its readers, the first that fits. `turn`: the
 * work goes on only once a person presses or answers. `going`: Werft is at
 * it, or waits. `own`: the answer to what one person just did, or the refusal
 * of it, which no one else needs. `log`: everything else, that something
 * failed, ended or changed.
 */
export type SlackNoticeKind = "turn" | "going" | "own" | "log";

/**
 * Who sees a kind, how it looks and what becomes of it. A notice says its kind
 * and no more; `to` and `later` on one are its exceptions.
 */
export const SLACK_NOTICE_STANDARD = {
  turn: { to: "everyone", look: "message", later: "result" },
  going: { to: "everyone", look: "grey", later: "gone" },
  own: { to: "one", look: "grey", later: "gone" },
  log: { to: "everyone", look: "grey", later: "stays" },
} as const satisfies Record<
  SlackNoticeKind,
  {
    to: "everyone" | "one";
    look: "message" | "grey";
    /** `result`: it says how it was settled, and its buttons go. */
    later: "result" | "gone" | "stays";
  }
>;

/** The six signs a notice opens with, and the one thing each says. */
export const SLACK_NOTICE_SIGNS = {
  your_turn: "👉",
  waiting: "⏳",
  done: "✅",
  not_done: "🚫",
  stopped: "🛑",
  note: "ℹ️",
} as const;
export type SlackNoticeSign = keyof typeof SLACK_NOTICE_SIGNS;

type Notice = {
  kind: SlackNoticeKind;
  sign: SlackNoticeSign;
  /** Where the kind's own readers are not its: one person, or their DM. */
  to?: "one" | "dm";
  later?: "result" | "gone";
  /** Told to one person, this is what everyone in the thread is told of it. */
  everyone?: SlackPublicLine;
  /** Said in the thread when Slack will not show it to its person alone. */
  unseen?: "thread";
};

/**
 * Words that are not a notice: part of one or of a card, a fact under an
 * answer, or the agent's own.
 */
type NotANotice = { kind: "part" };

const turn = <S extends SlackNoticeSign>(sign: S) =>
  ({ kind: "turn", sign }) as const;
const going = <S extends SlackNoticeSign>(sign: S) =>
  ({ kind: "going", sign }) as const;
const own = <S extends SlackNoticeSign>(sign: S) =>
  ({ kind: "own", sign }) as const;
const log = <S extends SlackNoticeSign>(sign: S) =>
  ({ kind: "log", sign }) as const;
/** One person's to do: the thread is told `everyone` of it. */
const turnOfOne = (everyone?: SlackPublicLine) =>
  ({ ...turn("your_turn"), to: "one", ...(everyone && { everyone }) }) as const;
const ownBeside = (sign: SlackNoticeSign, everyone: SlackPublicLine) =>
  ({ ...own(sign), everyone }) as const;
const dm = <K extends "turn" | "log", S extends SlackNoticeSign>(
  kind: K,
  sign: S,
) => ({ kind, sign, to: "dm" }) as const;
const part = { kind: "part" } as const;

type Worded = SlackNoticeWord | `everyone.${SlackPublicLine}`;

/**
 * Every notice Werft posts in Slack and its kind, by the name of its words,
 * or a dotted name where they are put together elsewhere. A message with no
 * line here does not compile, and neither does a post that names none.
 */
export const SLACK_NOTICE_KINDS = {
  // A turn that stopped or could not go on.
  workerGone: turn("stopped"),
  workerGoneNote: part,
  ownershipLost: turn("stopped"),
  ownershipLostContinue: part,
  storageUnavailable: turn("stopped"),
  cutTurnRetrying: going("waiting"),
  cutTurnGaveUp: turn("stopped"),
  answeredUnsaved: turn("stopped"),
  answeredUnsavedNote: part,
  answeredOnWeb: part,
  answeredUnsavedAgain: part,
  cutRoutineOfGuest: turn("stopped"),
  cutRoutineUnconfirmed: turn("stopped"),
  startFresh: turn("stopped"),
  startedFresh: part,
  startedFreshOutsideUnknown: part,
  startFreshPressed: own("note"),
  startFreshGoneOn: own("note"),
  startFreshEnded: own("note"),
  failed: log("not_done"),
  toolCallLimit: turn("stopped"),
  turnStalled: turn("stopped"),
  noCapacity: log("not_done"),
  noCapacityPaused: turn("stopped"),
  sessionLimitSpend: turn("stopped"),
  sessionLimitUnknownPrice: log("not_done"),
  unknownPriceTokens: log("not_done"),
  continuesOnWeb: log("note"),
  "answer.withheld": log("not_done"),
  "answer.unconfirmed": log("note"),
  "answer.empty": log("done"),
  "answer.files_left_out": log("not_done"),
  "answer.files_on_web": log("note"),

  // What a turn went without.
  workspaceToolsSharedChannel: ownBeside("not_done", "toolsUnused"),
  workspaceToolsRequester: ownBeside("not_done", "toolsUnused"),
  workspaceToolsUnconfirmed: ownBeside("not_done", "toolsUnused"),
  workspaceToolsEarlierRequester: ownBeside("not_done", "toolsUnused"),
  githubRefused: ownBeside("not_done", "githubUnused"),
  ownAccountSignInAgent: ownBeside("note", "agentAccountUsed"),
  ownAccountSignInWorkspace: ownBeside("note", "workspaceAccountUsed"),
  ownAccountNone: part,
  ownAccountSignIn: { ...own("your_turn"), everyone: "confirmationSkipped" },
  ownAccountPage: part,
  egressDenied: ownBeside("not_done", "addressesUnopened"),
  egressDeniedMore: part,
  egressDeniedPage: part,
  egressDeniedWithheld: ownBeside("not_done", "addressesUnopened"),
  "tool.reconnect_own": turnOfOne("confirmationAwaited"),
  "tool.connect_own": turnOfOne("confirmationAwaited"),
  "tool.reconnect": { ...turnOfOne(), everyone: "serverReconnect" },
  "tool.unconnected": { ...turnOfOne(), everyone: "serverUnconnected" },
  "tool.refused_own": ownBeside("not_done", "confirmationSkipped"),
  "tool.refused": ownBeside("not_done", "serverRefused"),
  "tool.off": log("not_done"),
  "tool.passed": own("not_done"),

  // Money.
  budgetAccountUser: ownBeside("not_done", "requestUnanswered"),
  budgetAccountUserAndUnknownPrice: ownBeside("not_done", "requestUnanswered"),
  budgetAccountTeam: log("not_done"),
  budgetAccountAgent: log("not_done"),
  budgetAccountTeamAndUnknownPrice: log("not_done"),
  budgetAccountAgentAndUnknownPrice: log("not_done"),
  budgetReserve: log("not_done"),
  budgetHeld: log("not_done"),
  budgetReserveUnasked: log("not_done"),
  budgetHeldUnasked: log("not_done"),
  agentBudgetZeroAdmin: ownBeside("not_done", "requestUnanswered"),
  agentBudgetZeroAgentAdmin: ownBeside("not_done", "requestUnanswered"),
  agentBudgetZeroMember: ownBeside("not_done", "requestUnanswered"),
  agentUnavailable: own("not_done"),
  budgetUntold: own("not_done"),
  budgetAlert80: log("stopped"),
  budgetAlert100: log("stopped"),
  budgetAlert100Short: log("stopped"),

  // Who may.
  connect: own("your_turn"),
  connectInConsole: part,
  taskConnect: own("your_turn"),
  routeConnect: own("your_turn"),
  noRequestRight: own("not_done"),
  noUseRight: own("not_done"),
  noApproveRight: own("not_done"),
  answerViewOnly: own("not_done"),
  memberApprovalOnly: own("not_done"),
  lastingChoice: own("not_done"),
  restrictedByAdmin: own("not_done"),
  callerLimitedRepository: own("not_done"),
  callerLimitedCredential: own("not_done"),
  callerLimitedMcpServer: own("not_done"),
  callerLimitedTool: own("not_done"),
  taskCloseNotPermitted: own("not_done"),
  taskChannel: own("not_done"),
  taskNoRight: own("not_done"),
  routeNoRight: own("not_done"),
  guestDisabled: own("not_done"),
  membersOnly: own("not_done"),
  outOfShare: own("not_done"),
  // The one whose person may be unreachable by direct message too.
  authorUnconfirmed: { ...own("not_done"), unseen: "thread" },
  channelOff: own("not_done"),
  dmOff: own("not_done"),
  channelUnbound: own("not_done"),
  pendingApproval: own("not_done"),
  noActiveRelease: own("not_done"),
  sharedAnswerOnWeb: own("not_done"),
  sharedChannelOff: own("not_done"),
  workViewOnly: own("not_done"),
  noteRetired: own("not_done"),

  // Why work did not begin.
  credentialUnbound: ownBeside("not_done", "taskNotStarted"),
  storageLimit: ownBeside("not_done", "taskNotStarted"),
  continueEdited: own("not_done"),
  continueDeleted: own("not_done"),
  repositoryRequired: log("not_done"),
  githubRepositoryNotChosen: log("not_done"),
  githubSetupUnknown: log("not_done"),
  githubAppMissing: log("not_done"),
  releaseUnavailable: log("not_done"),
  releaseUnreadable: log("not_done"),
  agentInactive: log("stopped"),
  agentDeleted: log("stopped"),
  workspaceStopped: log("stopped"),
  rolloutLowered: log("not_done"),
  taskFailed: log("not_done"),
  taskLate: log("not_done"),
  routeFailed: log("not_done"),
  taskRepository: own("not_done"),
  taskAgentStopped: log("stopped"),
  taskWorkspaceStopped: log("stopped"),
  taskChannelStopped: log("stopped"),
  taskStopOver: log("stopped"),
  taskChannelShared: own("note"),
  replyUndelivered: turn("not_done"),
  returnsUnconfirmed: log("not_done"),
  returnsBudget: log("not_done"),

  // Work and its thread.
  taskClosingWait: going("waiting"),
  workStarted: log("note"),
  workEnded: own("note"),
  threadMovedOn: log("note"),
  threadMovedOnAlone: log("note"),
  threadEndedHere: log("done"),
  workStopped: turn("stopped"),
  workPaused: turn("stopped"),
  workPausedAwaitingInput: turn("stopped"),
  workPausedInputHeld: turn("stopped"),
  workWaitsInputHeld: own("waiting"),
  workPausedEmergencyStop: turn("stopped"),
  workPausedHeavyTokenUse: turn("stopped"),
  workPausedOverBudget: turn("stopped"),
  emergencyStop: log("stopped"),
  needsPersonInput: turn("your_turn"),
  needsPersonRecovery: turn("your_turn"),
  routeMirror: log("note"),
  routeStandalone: log("note"),

  // A mention's answer, and the wait for it.
  mentionRetrying: going("waiting"),
  startLate: going("waiting"),
  mentionFailed: log("not_done"),
  mentionTooLarge: log("not_done"),
  mentionOutputBlocked: log("not_done"),
  mentionProviderRefused: log("not_done"),
  mentionExpired: log("not_done"),
  mentionExpiredShort: log("not_done"),
  mentionUnfinished: log("not_done"),
  mentionWaiting: going("waiting"),
  mentionLate: going("waiting"),
  mentionMuted: log("note"),
  botTalkWaitsForPerson: turn("stopped"),

  // Requests to approve or answer.
  pressMismatch: own("not_done"),
  pressEarlierCard: own("not_done"),
  "request.permission": turn("your_turn"),
  "request.push": turn("your_turn"),
  "request.on_web": turn("your_turn"),
  "request.granted": log("done"),
  "request.refused": log("not_done"),
  "request.over": log("stopped"),
  "request.already": own("note"),
  "request.unavailable": own("not_done"),
  noApprover: log("not_done"),
  noApproverChannel: log("not_done"),
  requestsCancelledTeamChanged: log("stopped"),
  approvalWaitParked: turn("your_turn"),
  approvalWaitContinueThread: part,
  approvalWaitContinueWeb: part,
  approvalWaitExpired: turn("stopped"),
  approvalWaitReminder: turn("your_turn"),
  approvalWaitLastDay: turn("your_turn"),
  approvalWaitEnded: turn("stopped"),
  approvalWaitCut: turn("stopped"),
  approvalCallAbsent: part,
  approvalCallInvite: part,
  approvalCallDm: dm("turn", "your_turn"),
  approvalCallOver: dm("log", "note"),

  // An account of one's own in a channel's thread.
  "account.asked": going("waiting"),
  "account.stopped": log("stopped"),
  "account.used": own("note"),
  "account.ask": turnOfOne("confirmationAwaited"),
  "account.connect": turnOfOne("confirmationAwaited"),
  "account.hold": turnOfOne("confirmationAwaited"),
  "account.chosen": own("done"),
  "account.declined": ownBeside("not_done", "confirmationStopped"),
  "account.dropped": ownBeside("not_done", "confirmationStopped"),
  "account.changed": ownBeside("not_done", "confirmationStopped"),
  "account.silent": ownBeside("done", "finishedUnposted"),
  "account.checking": dm("log", "waiting"),
  "account.not_posted": dm("log", "not_done"),
  mcpAskExpired: own("not_done"),
  mcpAskAlreadyChosen: own("not_done"),
  mcpAskNotYours: own("not_done"),
  mcpAskChanged: own("not_done"),
  mcpAskPostNotFound: own("not_done"),

  // A channel and what the agent does in it.
  "channel.reads": log("note"),
  channelNowPublic: log("note"),
  "memory.moved": log("note"),
  agentAccountGuestPaused: turn("stopped"),
  agentAccountGuestPausedAdmin: dm("log", "stopped"),
  agentAccountGuestsLeftAdmin: dm("turn", "your_turn"),
  channelSharedAdmin: dm("turn", "stopped"),
  listenMentionOnly: part,
  listenUndo: part,
  // It has an [Undo], so it says so once there is nothing to undo.
  listenChanged: { ...log("note"), later: "result" },
  listenUndone: log("note"),
  listenUndoneAgentOff: log("note"),
  listenNoRight: own("not_done"),
  listenAlready: own("note"),
  listenUndoAlready: own("note"),
  listenUndoShared: own("not_done"),
  listenUnavailable: own("not_done"),

  // Proposals.
  proposalStart: part,
  proposalExpired: own("not_done"),
  proposalAlreadyStarted: own("note"),
  proposalUnavailable: own("not_done"),
  proposalThreadTaken: own("not_done"),
  proposalTooMuchText: own("not_done"),
  proposalRecordsGone: own("not_done"),
  proposalNotStarted: log("not_done"),
  proposalStartUnfinished: own("not_done"),
  proposalTargetGone: own("not_done"),
  proposalTargetClosed: own("not_done"),
  proposalTargetUnread: own("not_done"),
  proposalMembersOnly: own("not_done"),
  proposalStartWordsUnread: log("note"),
  proposalLaterPostsUnread: log("note"),
  proposalLaterPostsNotRead: log("note"),
  lookAroundPostHeading: part,
  lookAroundStartPost: log("note"),
  "look_around.unread": log("not_done"),
  "look_around.readable": log("note"),
  "emoji.pick": { ...turnOfOne(), later: "gone" },
  "emoji.finished": dm("log", "done"),

  // Routines and reminders. A run's first line keeps the run's thread, so it
  // turns into how the run ended.
  routineLabel: { ...going("waiting"), later: "result" },
  routinePause: part,
  routineResume: part,
  routineRunEnded: { ...going("done"), later: "result" },
  routineRunStopped: { ...going("stopped"), later: "result" },
  routineRunFailed: { ...going("not_done"), later: "result" },
  routineRunSkipped: { ...going("note"), later: "result" },
  routineSkipsContinue: log("not_done"),
  routinePausedMissed: turn("stopped"),
  routinePausedIgnored: turn("stopped"),
  routinePausedRunTokenMax: turn("stopped"),
  routinePausedThreadGone: turn("stopped"),
  routinePausedMakerUnseen: turn("stopped"),
  routineSkippedMakerUnseen: log("not_done"),
  routineRunInterrupted: turn("stopped"),
  routineRunTokenMax: turn("stopped"),
  // The overnight digest is a card; its notice is only the row's name.
  "routine.digest": log("note"),
  // A card too, drawn again from its row whenever it changes.
  "routine.card": log("your_turn"),
  routineCardNoRight: own("not_done"),
  routineCardNotInChannel: own("not_done"),
  routineCardChanged: own("not_done"),
  routineCardOver: own("note"),
  routineCardRunning: own("not_done"),
  routineCardTimePast: own("not_done"),
  routineCardUnlinked: own("your_turn"),
  routineCardUnavailable: own("not_done"),
  "routine.not_done": turn("your_turn"),
  "routine.not_continued": own("not_done"),
  routineServerDown: log("not_done"),
  routineDraftsDeleted: dm("log", "note"),
  routineBudgetShort: log("not_done"),
  routineBudgetShortOnce: log("not_done"),
  budgetMissedReminder: log("not_done"),
  budgetMissedOwnReminder: log("not_done"),
  missedReminder: log("not_done"),
  missedRoutineOnce: log("not_done"),
  missedRoutine: log("not_done"),
  routinePaused: own("done"),
  routineAlreadyPaused: own("note"),
  routineDeleted: own("note"),
  routinePauseNoRight: own("not_done"),
  routinePauseUnavailable: own("not_done"),
  routinePauseRunOver: own("note"),
  routineProposalAlreadyStarted: own("note"),
  routineProposalStartedUnposted: own("done"),
  routineProposalStartedHome: own("done"),
  routineProposalNoRight: own("not_done"),
  routineProposalSharingUnconfirmed: own("not_done"),
  routineResumed: own("done"),
  routineResumedUnposted: own("done"),
  routineAlreadyOn: own("note"),
  routineResumeNoRight: own("not_done"),
  routineResumeUnlinked: own("your_turn"),
  routineResumeInactive: own("not_done"),
  routineResumeUnavailable: own("not_done"),
  "schedule.resume_asked": turn("your_turn"),
  "schedule.stop_asked": turn("your_turn"),
  // It has a [Turn back on].
  "schedule.routine_stopped": { ...log("stopped"), later: "result" },
  "schedule.look_back": log("note"),
  followUpServerDown: log("not_done"),
  followUpCancelled: log("note"),
  followUpHeldQuiet: log("stopped"),
  followUpHeldSame: log("stopped"),
  followUpStopped: own("done"),
  followUpStopRefused: own("not_done"),
  followUpStopUnlinked: own("your_turn"),
  followUpStopUnavailable: own("not_done"),
  waitNotInDm: own("not_done"),

  // What the agent waits for.
  "wait.armed": going("waiting"),
  "wait.held": turn("stopped"),
  "wait.refused": turn("stopped"),
  "wait.resumed": log("note"),
  "wait.expired": log("stopped"),
  "wait.ended": log("stopped"),
  "wait.needs_person": turn("your_turn"),
  "wait.fixes_stopped": turn("stopped"),
  "wait.turned_off": own("done"),
  "wait.already_ended": own("note"),
  "wait.not_turned_off": own("not_done"),

  // The cleanup of sessions long unused, and hiding.
  cleanupNoticeOwn: turn("your_turn"),
  cleanupNoticeSession: turn("your_turn"),
  writeInNewThread: own("note"),
  hideInConsole: own("note"),

  // Stops, commands and states asked for in the thread.
  sessionStopped: log("stopped"),
  sessionStoppedQueued: log("stopped"),
  taskStoppedBeforeStart: log("stopped"),
  taskStoppedBeforeStartQueued: log("stopped"),
  turnStopped: log("stopped"),
  turnStoppedQueued: log("stopped"),
  sessionStoppedOthersWait: log("stopped"),
  sessionStoppedQueuedOthersWait: log("stopped"),
  nothingToStop: own("note"),
  nothingToStopOthersWait: own("note"),
  stopNotPermitted: own("not_done"),
  stopFailed: own("not_done"),
  stopGaveUp: own("not_done"),
  noAgentHere: own("not_done"),
  emojiPostUnread: own("not_done"),
  menuPostByApp: own("not_done"),
  commandHelp: own("note"),
  commandHelpStop: own("note"),
  commandUnknown: own("not_done"),
  statusRunning: own("waiting"),
  statusRetrying: own("waiting"),
  statusAnswering: own("waiting"),
  statusStarting: own("waiting"),
  statusWaitingTurn: own("waiting"),
  statusQueued: own("waiting"),
  statusLate: own("waiting"),
  statusNeedsInput: own("your_turn"),
  statusCutOff: own("stopped"),
  statusHeld: own("stopped"),
  statusWaitsAtSave: own("stopped"),
  statusIdle: own("note"),
  statusNothing: own("note"),
  statusMuted: own("note"),
  statusNoRead: own("not_done"),
  muteOn: log("note"),
  muteOff: log("note"),
  muteAlready: own("note"),
  unmuteAlready: own("note"),
  muteNotPermitted: own("not_done"),
  muteNothing: own("note"),
  restarted: log("note"),
  restartStoppedTurn: part,
  restartCancelled: part,
  restartEnded: part,
  restartUnsavedKept: part,
  restartUnsavedLost: part,
  restartNothing: own("note"),
  restartClosed: own("note"),
  restartNotPermitted: own("not_done"),
  "restart.put_back": own("done"),
  "restart.not_put_back": own("not_done"),
  "restart.under_way": own("waiting"),
  "restart.link_first": own("your_turn"),
  outsidePaused: turn("stopped"),
  outsidePausedBy: turn("stopped"),
  outsidePauseFailed: turn("stopped"),
  outsidePauseBlocked: turn("stopped"),
  outsideEnded: log("done"),
  outsideEndedBy: log("done"),
  outsideInterrupted: log("stopped"),
  outsideInterruptedBy: log("stopped"),
  outsideInterruptedNext: log("stopped"),
  outsideInterruptedNextBy: log("stopped"),
  outsideStopped: log("stopped"),
  outsideSourceDeleted: log("stopped"),

  // Code channels.
  codeChannelOpened: log("note"),
  codeChannelMoved: log("note"),
  codeChannelHeld: going("note"),
  codeChannelHeldInThread: going("note"),
  codeChannelInputHeld: own("not_done"),
  codeChannelRouted: log("note"),
  codeChannelWokenHeld: log("not_done"),
  routineCodeChannelHeld: log("not_done"),
  routineCodeChannelHeldLast: log("not_done"),
  codeChannelPullRequest: log("done"),
  codeChannelDone: log("done"),
  codeChannelEndedOnWeb: log("done"),
  codeChannelCancelled: log("stopped"),
  codeChannelLeftIdle: log("stopped"),
  codeChannelFailed: log("not_done"),
  codeChannelArchived: log("stopped"),
  codeChannelOver: own("note"),
  codeChannelHidden: log("note"),
  codeChannelNotApproved: log("note"),
  codeChannelDisabled: log("note"),
  codeChannelShared: log("note"),
  codeChannelDirect: log("note"),
  codeChannelRestricted: log("note"),
  codeChannelUserNotEnabled: log("note"),
  codeChannelKindUnknown: log("note"),
  codeChannelOpenFailed: log("note"),
  codeChannelNested: log("note"),
  codeChannelPrivateSession: own("not_done"),
  codeChannelNoThread: own("not_done"),
  codeChannelEnded: own("not_done"),
  codeChannelNotPermitted: own("not_done"),
  codeChannelThere: own("note"),
  codeChannelOpening: own("note"),
  codeChannelOnly: own("not_done"),
  // The line on handed-on work links its thread, so it stays as how it ended.
  "handoff.under_way": { ...going("waiting"), later: "result" },
  "handoff.done": { ...going("done"), later: "result" },
  "handoff.not_done": { ...going("not_done"), later: "result" },
  "handoff.stopped": { ...going("stopped"), later: "result" },
  "handoff.unavailable": own("not_done"),

  "allow.unused": log("not_done"),

  // A session's files, settings and launch.
  "model.removed": turn("stopped"),
  "save.fell_back": log("note"),
  "save.limit": going("your_turn"),
  "save.failing": going("your_turn"),
  "save.turn_waits": going("your_turn"),
  "save.under_way": going("waiting"),
  "save.dropped": turn("stopped"),
  "save.waits": turn("stopped"),
  "save.unsaved_by_shutdown": log("not_done"),
  "save.held_by_shutdown": turn("stopped"),
  "save.not_restored": log("not_done"),
  "save.replaced": log("note"),
  "transcript.full": turn("stopped"),
  "transcript.near_full": log("your_turn"),
  "session.seat_stopped": log("stopped"),
  "session.settings_kept": log("not_done"),
  "session.runtime_retired": turn("stopped"),
  "session.worker_outdated": turn("stopped"),
  "repository.base_refused": turn("stopped"),
  "repository.setup_stopped": log("not_done"),
  "repository.docker_on": dm("turn", "note"),
  dockerBlock: part,
  dockerBlockAlready: own("note"),
  dockerBlockNoRight: own("not_done"),
  dockerBlockUnavailable: own("not_done"),
  addressAsk: turnOfOne(),
  addressAskWhy: part,
  addressAskSend: part,
  addressAsked: own("done"),
  addressAskedBefore: own("note"),
  addressAskOpen: own("note"),
  addressAskShut: own("not_done"),
  addressAskNoRight: own("not_done"),
  addressAskUnavailable: own("not_done"),

  // To an owner, a publisher or a requester in a direct message.
  "published.team": log("note"),
  "published.person": dm("log", "done"),
  "ending.failing": dm("turn", "your_turn"),
  "ending.closed": dm("log", "note"),
  "ending.expired": dm("log", "stopped"),
  "ending.cut_off": dm("log", "stopped"),
  "ending.unconfirmed": dm("log", "waiting"),
  "isolation.lowered": dm("log", "note"),
  "session.signals": dm("log", "note"),
  "addresses.cancelled": dm("log", "note"),
  "addresses.decided": dm("log", "note"),

  // What everyone is told where one person is told the rest.
  "everyone.toolsUnused": log("not_done"),
  "everyone.githubUnused": log("not_done"),
  "everyone.addressesUnopened": log("not_done"),
  "everyone.requestUnanswered": log("not_done"),
  "everyone.taskNotStarted": log("not_done"),
  "everyone.confirmationAwaited": going("waiting"),
  "everyone.confirmationStopped": log("stopped"),
  "everyone.confirmationSkipped": log("not_done"),
  "everyone.finishedUnposted": log("done"),
  "everyone.serverReconnect": log("not_done"),
  "everyone.serverUnconnected": log("not_done"),
  "everyone.serverRefused": log("not_done"),
  "everyone.serverUnnamed": log("not_done"),
  "everyone.keyNotInside": log("not_done"),
  "everyone.agentAccountUsed": log("note"),
  "everyone.workspaceAccountUsed": log("note"),
} as const satisfies Record<Worded, Notice | NotANotice> &
  Record<`${string}.${string}` | PersonNotice, Notice | NotANotice>;

/** Those to one person that `@werft-ai/contracts/notices` has the words of. */
type PersonNotice =
  | "approvalCallDm"
  | "approvalCallOver"
  | "agentAccountGuestPausedAdmin"
  | "agentAccountGuestsLeftAdmin"
  | "channelSharedAdmin";

type Kinds = typeof SLACK_NOTICE_KINDS;

/** What a post of Werft's says it is; words that are no notice cannot be one. */
export type SlackNoticeName = {
  [N in keyof Kinds]: Kinds[N] extends { sign: SlackNoticeSign } ? N : never;
}[keyof Kinds];

/** A notice that is up only while what it says still holds. */
export type SlackStandingName = {
  [N in SlackNoticeName]: Kinds[N] extends
    | { kind: "turn" | "going" }
    | { later: "result" }
    ? N
    : never;
}[SlackNoticeName];

/** The words that are a notice of their own, not a part of one. */
export type SlackNoticeMessage = Extract<SlackNoticeWord, SlackNoticeName>;

/** Words with the notice they are. */
export type SlackSaid = { tells: SlackNoticeName; text: string };

export const slackNoticeSaid = (
  locale: UserLocale,
  notice: SlackNotice,
): SlackSaid => ({
  tells: notice.message,
  text: slackNoticeText(locale, notice),
});

/**
 * What the thread is told of a notice one person alone reads; null where the
 * notice leaves the thread out. For the lines with nothing to fill in.
 */
export function slackEveryoneSaid(
  locale: UserLocale,
  tells: SlackNoticeName,
): SlackSaid | null {
  const { to, everyone } = slackNoticeShown(tells);
  return to !== "one" || everyone === null
    ? null
    : {
        tells: `everyone.${everyone}`,
        text: slackPublicLineText(locale, everyone),
      };
}

export type SlackNoticeShown = {
  kind: SlackNoticeKind;
  sign: SlackNoticeSign;
  to: "everyone" | "one" | "dm";
  look: "message" | "grey";
  later: "result" | "gone" | "stays";
  everyone: SlackPublicLine | null;
};

/** Whether the thread may read it where Slack does not show it to its person. */
export function slackNoticeMayFallToThread(name: SlackNoticeName): boolean {
  const said: Notice = SLACK_NOTICE_KINDS[name];
  return slackNoticeShown(name).to === "everyone" || said.unseen === "thread";
}

/** The notice as the standard has it, its own exceptions over its kind's. */
export function slackNoticeShown(name: SlackNoticeName): SlackNoticeShown {
  const said: Notice = SLACK_NOTICE_KINDS[name];
  const standard = SLACK_NOTICE_STANDARD[said.kind];
  const to = said.to ?? standard.to;
  return {
    kind: said.kind,
    sign: said.sign,
    to,
    // A direct message is the whole of what its person is told.
    look: to === "dm" ? "message" : standard.look,
    later: said.later ?? standard.later,
    everyone: said.everyone ?? null,
  };
}
