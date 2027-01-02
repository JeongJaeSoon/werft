import {
  AGENT_BUDGET_ZERO_REASON,
  type AuthorizationReason,
  type AuthorizationRequest,
  type AuthorizationSubject,
  callerLimitedMessage,
  type LookAroundWithdrawnReason,
  parseSessionId,
  parseUserId,
  type SlackNotice,
  type SlackNoticeMessage,
  type TaskProposalId,
  type TaskProposalStartResult,
  type UserLocale,
} from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import { textLanguage } from "@werft-ai/system";
import {
  type AuthorizationPolicy,
  reasonCodeOf,
  SessionServiceError,
} from "../access-control/index.ts";
import { LANGUAGE_NAMES } from "../agents/index.ts";
import type { LookAroundTargetVerdict } from "../routines/index.ts";
import {
  type InboundContext,
  inboundHandling,
  type LifecycleStop,
} from "../surface/index.ts";
import type {
  SessionLinkRecord,
  SessionLinkStore,
} from "../surface/ports/session-link-store.ts";
import type {
  ChannelReadAudience,
  ChannelReadGate,
} from "./channel-read-gate.ts";
import {
  type CodeChannelJudge,
  keptFromCodeChannel,
} from "./code-channel-work.ts";
import {
  type AgentRepositoriesOf,
  type ConversationTaskStore,
  callerOf,
  draftBlock,
  draftRepositoryId,
  fitsSessionMessage,
  openThreadTask,
  RETRYABLE_SESSION_CODES,
  standingRefusalLine,
  taskRefusalNotice,
  taskTerms,
  type UnopenedThreadTask,
} from "./conversation-tasks.ts";
import { type MessageIntake, messageOrigin } from "./message-origin.ts";
import type {
  StartableTaskProposal,
  TaskProposalStore,
} from "./ports/task-proposal-store.ts";
import {
  isStoredSourceSet,
  SESSION_READ_TOO_MUCH,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
  withDirectSources,
} from "./source-sets.ts";
import type { TaskProposalMessages } from "./task-proposal-expiry.ts";
import {
  type LaterPost,
  type LaterPosts,
  laterPostsBlock,
  sourceRoom,
} from "./task-proposal-later-posts.ts";
import type { AuthorStanding, CarriedAuthors } from "./text-authors.ts";
import type { ThreadOpening, ThreadSessionRouter } from "./thread-sessions.ts";

/** A press of a proposal's [Start], as Slack sent it. */
export type TaskProposalPress = {
  proposalId: string;
  agentId: string;
  workspaceId: string;
  teamId: string;
  slackUserId: string;
  channelId: string;
  threadTs: string;
};

/**
 * The presser judged as a mention of theirs is: `dropped` when the press
 * reached no agent of the app, or a channel the bot is out of.
 */
export type ProposalPresserJudgment =
  | { status: "dropped" }
  | { status: "refused"; reason: AuthorizationReason }
  | { status: "allowed"; subject: AuthorizationSubject };

/**
 * A reply that started the proposal: its text, which the task's first turn
 * carries after the draft, and its place, which the task came from too. Its
 * judgment let the held text go, so the place is all its sources keep.
 */
export type ProposalStarterWords = {
  text: string;
  ts: string;
};

/** What the task's first turn says before the starter's own words. */
export const STARTER_WORDS_LABEL =
  "What the person who started this said, which wins wherever it differs from the above:";

/** What the task's first turn says before the places its proposal read. */
export const PROPOSAL_READS_LABEL =
  "Where the proposal read before it was made, by place only: read them again in your workspace.";

function placeLine(place: RepositoryReadLocation): string {
  const where = `${place.kind} ${place.repository}`;
  switch (place.kind) {
    case "tree":
      return `- ${where} ${place.path === "" ? "/" : place.path} at ${place.commit}`;
    case "file":
      return `- ${where} ${place.path} at ${place.commit}`;
    case "pull_request":
      return `- ${where} #${place.number}${place.path === null ? "" : ` ${place.path}`}`;
    case "ci_status":
      return place.number === null
        ? `- ${where} at ${place.commit}`
        : `- ${where} pull request #${place.number}`;
    case "ci_log":
      return `- ${where} run ${place.number}`;
  }
}

/** What the task's first turn says before the proposal's draft. */
export const PROPOSED_TASK_LINE =
  "Your task, as a conversation proposed it and a person started it:";

/**
 * What the task's first turn says after the draft of a proposal that would
 * change something, whatever end the draft names; the starter's own words
 * come after it and win. How a change ends is the session's instructions'
 * to say, as for every other session.
 */
export const CHANGES_LINE =
  "Whoever started this knew that it changes something: the change is asked for, so do not wait to be asked again. Changes to a repository's files end as your instructions say a change ends, whether or not the end above says so.";

/** The same as earlier releases wrote it, which their tasks' first turns still hold. */
export const EARLIER_CHANGES_LINE =
  "Changes this makes to a repository's files end in a pull request that people can look at, whether or not the end above says so. You are asked for that here, so do not wait to be asked again: commit them on a branch of their own, push it and open the pull request. When the task is to change a pull request that is already open, such as to mend its failing checks, open no other: push your commits to that pull request's own branch. Do so to one somebody else opened only when a person asked for it or the task above names it as the one to change. Where that branch does not take your push, open a new pull request instead, and say in it and in your answer why, and which one it is for. Never merge any. The thread is told by itself, with the link, once the pull request is open. Open none when a person wants none, when you may not push there, or when you have no tool that opens one: then show in your answer what you changed, and say that it is only in this session's workspace, which no person can open or push from, and what a person can do for you to open one.";

/**
 * What the first turn says in place of `CHANGES_LINE` when the agent may use
 * no repository: where people get what the task makes.
 */
export const RESULT_FILES_LINE =
  "This work has no repository. Put every file people should get in `out/`: they can download it from this session's page in the web console. Name those files in your answer.";

/** What follows a draft that says all there is to say of its task. */
export type ProposalNotes = {
  /** Whether it would change something. */
  changes: boolean;
  /** Whether the agent may use any repository. */
  repository: boolean;
  /** What its card was written in; null when the card does not say. */
  language: UserLocale | null;
};
export const NO_PROPOSAL_NOTES: ProposalNotes = {
  changes: false,
  repository: true,
  language: null,
};

/**
 * The task's first words: the proposal's draft, then what holds of its
 * changes and the language its card spoke. A draft may be in another one, and
 * nobody has written to the task yet for it to answer in theirs.
 */
export function proposedHead(
  brief: { goal: string; doneWhen?: string },
  { changes, repository, language }: ProposalNotes,
  changesLine = CHANGES_LINE,
): string {
  const notes = [
    ...(repository ? (changes ? [changesLine] : []) : [RESULT_FILES_LINE]),
    ...(language === null
      ? []
      : [
          `This was offered to people in ${LANGUAGE_NAMES[language]}. Write to them in ${LANGUAGE_NAMES[language]}, unless your settings or your instructions name another language to answer in, or a person writes to you in another.`,
        ]),
  ];
  return [`${PROPOSED_TASK_LINE}\n${draftBlock(brief)}`, ...notes].join("\n\n");
}

/** When a task asked only what its proposal's card says is done. */
export const CARD_DONE_WHEN =
  "What was offered above is done, and its result is told in the thread.";

/**
 * The proposal's goal and when it is done, its notes, then what was `said`
 * since. When it is done is left out when it would take the message past a
 * session message's size, then the notes, so the task still opens.
 */
function draftMessage(
  { goal, doneWhen, changes = false }: StartableTaskProposal["draft"],
  { offered, repository }: { offered: string; repository: boolean },
  said: string,
  leftOut: () => void,
): string {
  const notes = { changes, repository, language: textLanguage(offered) };
  const message = `${proposedHead({ goal, doneWhen }, notes)}${said}`;
  if (fitsSessionMessage(message)) return message;
  leftOut();
  const shorter = `${proposedHead({ goal }, notes)}${said}`;
  return fitsSessionMessage(shorter)
    ? shorter
    : `${proposedHead({ goal }, NO_PROPOSAL_NOTES)}${said}`;
}

/** The places a proposal read, as they end the task's first message. */
export function readPlacesBlock(
  places: readonly RepositoryReadLocation[],
): string {
  return places.length === 0
    ? ""
    : `\n\n${PROPOSAL_READS_LABEL}\n${places.map(placeLine).join("\n")}`;
}

/**
 * The task's first message: its draft and starter's words, then the places
 * its proposal read, never what was read there. Left out when they would
 * take the message past a session message's size, so the task still opens.
 */
function withReadPlaces(
  text: string,
  places: readonly RepositoryReadLocation[],
  dropped: (count: number) => void,
): string {
  if (places.length === 0) return text;
  const message = `${text}${readPlacesBlock(places)}`;
  if (fitsSessionMessage(message)) return message;
  dropped(places.length);
  return text;
}

/**
 * What was said since the card, as the task's first turn carries it: the
 * starting reply alone as its starter's words, or in its place among what
 * else people said. The oldest go first where the sources or the message
 * have no room, never the starting reply.
 */
function saidSince(
  proposal: StartableTaskProposal,
  draft: StartableTaskProposal["draft"],
  repository: boolean,
  words: ProposalStarterWords | undefined,
  posts: readonly LaterPost[],
  starter: string,
): { said: string; posts: LaterPost[]; leftOut: number } {
  const own = words && { ...words, slackUserId: starter };
  const others = posts.filter(({ ts }) => ts !== own?.ts);
  const room = sourceRoom(proposal.sources) - (own === undefined ? 0 : 1);
  for (
    let leftOut = Math.max(0, others.length - Math.max(0, room));
    leftOut < others.length;
    leftOut += 1
  ) {
    const kept = [...others.slice(leftOut), ...(own ? [own] : [])].sort(
      (a, b) => Number(a.ts) - Number(b.ts),
    );
    const said = `\n\n${laterPostsBlock(kept, leftOut, starter)}`;
    let fits = true;
    const { offered } = proposal;
    draftMessage(draft, { offered, repository }, said, () => {
      fits = false;
    });
    if (fits) return { said, posts: kept, leftOut };
  }
  return {
    said: own === undefined ? "" : `\n\n${STARTER_WORDS_LABEL}\n${own.text}`,
    posts: own === undefined ? [] : [own],
    leftOut: others.length,
  };
}

/** The proposal's sources, with those of `posts` among the direct. */
function withPosts(
  proposal: StartableTaskProposal,
  posts: readonly LaterPost[],
): StoredSourceSet | null | "overflow" {
  if (posts.length === 0) return proposal.sources;
  const { teamId, channelId } = proposal.thread;
  const set = withDirectSources(
    sourceSetOf(proposal.sources),
    posts.map(({ ts }) => ({
      inputId: null,
      place: { teamId, channelId, ts },
    })),
  );
  return set.overflow ? "overflow" : storedSourceSet(set);
}

/** What of the channel the handling table reads for the press. */
export type ProposalPressPlace = Pick<
  InboundContext,
  "rollout" | "mode" | "listen" | "lifecycleStop"
> & {
  shadowListening?: boolean | undefined;
  agentDeleted?: boolean | undefined;
  /** An owner emergency-stopped the agent in the channel. */
  emergencyStopped: boolean;
};

const CODE_CHANNEL_LINE: SlackNotice = { message: "codeChannelInputHeld" };

const TARGET_LINES: Record<LookAroundWithdrawnReason, SlackNotice> = {
  target_gone: { message: "proposalTargetGone" },
  target_closed: { message: "proposalTargetClosed" },
};

/** What the presser is told of what was said since the card and left out. */
const LATER_LINES: Record<
  Exclude<LaterPosts["outcome"], "read">,
  SlackNoticeMessage
> = {
  unread: "proposalLaterPostsUnread",
  external_shared: "proposalLaterPostsNotRead",
};

const STOP_LINES: Record<LifecycleStop, SlackNotice> = {
  channel_archived: { message: "channelUnbound" },
  bot_removed: { message: "channelUnbound" },
  pending_approval: { message: "pendingApproval" },
  agent_inactive: { message: "agentInactive" },
  workspace_stopped: { message: "workspaceStopped" },
};

/** Why a session did not open, as a mention refused the same way is told. */
function openRefusalLine({
  cause,
  reason,
}: UnopenedThreadTask): SlackNoticeMessage {
  if (cause.code === "GITHUB_REFUSED") return "taskRepository";
  if (cause.code === "AGENT_SETTINGS_UNAVAILABLE") {
    return reason === "settings_unreadable"
      ? "releaseUnreadable"
      : "releaseUnavailable";
  }
  if (reason === "caller_limited") return callerLimitedMessage(cause.details);
  if (cause.code === "STORAGE_LIMIT_EXCEEDED") return "storageLimit";
  return standingRefusalLine(cause) ?? "proposalNotStarted";
}

/** What keeps a place from hearing a press, as its presser is told it. */
function unheardLine(place: ProposalPressPlace | null): SlackNotice {
  if (place === null) return { message: "channelUnbound" };
  if (place.lifecycleStop === "agent_inactive" && place.agentDeleted) {
    return { message: "agentDeleted" };
  }
  if (place.lifecycleStop !== null) return STOP_LINES[place.lifecycleStop];
  return { message: place.emergencyStopped ? "emergencyStop" : "channelOff" };
}

/**
 * A press of a proposal's [Start]: the presser becomes the requester of the
 * task the proposal drafted, judged as a spawn_task decision of a mention of
 * theirs is (their linked account, `task.spawn`, a private channel's
 * membership), and the proposal is started once, whoever else presses with
 * them. The task is opened by the way a mention's task is, its budget and
 * its line the presser's. Where the channel listens to nothing the press
 * expires the proposal instead. The agent's own shadow day does not hold a
 * press back; a switch a person chose does.
 *
 * A proposal started whose session did not open (a session refusal that
 * waiting may clear, of which its starter is told, or a stop in between) has
 * its session opened by its starter's next press: the thread's link keys the
 * session, so it is one. A refusal that waiting does not clear puts the
 * proposal back to `open` for anyone who may start it, its reason on the
 * audit log, and the press is `refused`. One whose source was deleted stays
 * started.
 *
 * A reply M1 read as telling the agent to go ahead is a press of its
 * replier's, with `words`: its text follows the draft in the task's first
 * turn, its place among the task's sources. Only that place is kept on the
 * proposal: its starter's next press for a session that did not open reads
 * the reply again from Slack, and one that cannot be read opens the draft
 * alone, its starter told so.
 *
 * What people said in the proposal's thread after its card goes there too,
 * each with who said it, and wins over the draft: `readLaterPosts` reads it at
 * the press by the rule a turn's thread read goes by. The task stays the
 * presser's, who else spoke notwithstanding. Where it cannot be read the task
 * opens without it, its presser alone told so.
 *
 * The places its turn read of repositories end that first turn's message,
 * as places only: the task reads them again in its own workspace. It is
 * shared as the session is, a private channel's with its members.
 */
export async function startTaskProposal(
  deps: {
    store: Pick<
      TaskProposalStore,
      | "startable"
      | "startAtomic"
      | "notePress"
      | "expireOnPress"
      | "gone"
      | "recordSession"
      | "reopen"
      | "claimStartPost"
      | "recordStartPost"
      | "withdrawForTarget"
    >;
    /**
     * A look-around proposal's target read again now, against its state when
     * proposed.
     */
    lookAroundTarget(
      proposal: StartableTaskProposal,
    ): Promise<LookAroundTargetVerdict>;
    links: Pick<SessionLinkStore, "find">;
    threads: Pick<
      ThreadSessionRouter,
      "reserveLink" | "made" | "open" | "append" | "topicOf"
    >;
    codeChannels: CodeChannelJudge;
    tasks: Pick<ConversationTaskStore, "dropUnopenedLink">;
    authorization: Pick<AuthorizationPolicy, "authorize">;
    repositoriesOf: AgentRepositoriesOf;
    carriedAuthors: CarriedAuthors;
    /** The handling table's view of the proposal's channel; null for none. */
    placeOf(
      proposal: StartableTaskProposal,
    ): Promise<ProposalPressPlace | null>;
    /** As a mention of theirs on a new conversation of the channel is. */
    judgePresser(
      press: TaskProposalPress,
      proposal: StartableTaskProposal,
    ): Promise<ProposalPresserJudgment>;
    /** The web address of the work a thread holds, if the presser may read it. */
    readableWorkUrl(
      press: TaskProposalPress,
      link: SessionLinkRecord,
    ): Promise<string | undefined>;
    /** A line to the presser alone. */
    tellPresser(press: TaskProposalPress, notice: SlackNotice): Promise<void>;
    /** Why nothing starts on a monthly budget of 0, in words the presser may read. */
    budgetZeroLine(
      proposal: StartableTaskProposal,
      presser: AuthorizationSubject,
    ): Promise<SlackNotice>;
    /**
     * Werft's post at the top of the proposal's channel that a look-around
     * proposal's task works under, started from a card in its run's list:
     * its ts, or null when Slack did not take it.
     */
    putUpStartPost(
      press: TaskProposalPress,
      proposal: StartableTaskProposal,
    ): Promise<string | null>;
    /**
     * The presser's own reply at `ts` in the proposal's thread, read from
     * Slack as it is now; null when it cannot be (deleted, no access).
     */
    readStarterReply(
      press: TaskProposalPress,
      ts: string,
    ): Promise<string | null>;
    /** What people said in the proposal's thread after its card, read now. */
    readLaterPosts(
      press: TaskProposalPress,
      proposal: StartableTaskProposal,
    ): Promise<LaterPosts>;
    /** What the proposal's turn read of other channels, as it is started. */
    channelReads: Pick<ChannelReadGate, "standing">;
    /** As `ChannelReadAudience` has it; without it that is never known. */
    outsidersIn?: ChannelReadAudience["outsidersIn"] | undefined;
    /** The proposal's post, set once its task's session opened. */
    messages: Pick<TaskProposalMessages, "closeStarted">;
    /** The web page where a person links their Slack account. */
    connectUrl: string;
    newRequestId?: () => string;
    logger: {
      info(message: string, fields?: Record<string, unknown>): void;
      warn(message: string, fields?: Record<string, unknown>): void;
    };
  },
  press: TaskProposalPress,
  words?: ProposalStarterWords,
): Promise<TaskProposalStartResult> {
  const ids = { proposal_id: press.proposalId, agent_id: press.agentId };
  const key = {
    proposalId: press.proposalId as TaskProposalId,
    agentId: press.agentId,
  };
  const not = (
    result: Exclude<TaskProposalStartResult, "started">,
    reason: string,
  ) => {
    deps.logger.info("Task proposal not started", { ...ids, reason });
    return result;
  };

  const proposal = await deps.store.startable(key);
  // Pressing again brings none of it back.
  if (proposal === null && (await deps.store.gone(key))) {
    return not("expired", "gone");
  }
  // What pressing again would not change: the presser is told what it is.
  const heldBack = async (line: SlackNotice, reason: string) => {
    await deps.tellPresser(press, line);
    return not("refused", reason);
  };
  const over = (reason: string) =>
    heldBack({ message: "proposalOver" }, reason);
  if (proposal === null || proposal.workspaceId !== press.workspaceId) {
    return over("unknown_proposal");
  }
  const { thread } = proposal;
  // A press from a message outside the proposal's own thread starts nothing.
  if (
    thread.teamId !== press.teamId ||
    thread.channelId !== press.channelId ||
    thread.threadTs !== press.threadTs
  ) {
    return over("other_thread");
  }

  const { lookAround } = proposal;
  if (lookAround !== null) await deps.store.notePress(key);

  const place = await deps.placeOf(proposal);
  const handling =
    place === null
      ? null
      : inboundHandling({
          place: "channel",
          work: "none",
          engaged: true,
          input: "start_button",
          ...place,
          // A person's press on the shadow day calls the agent themselves, as
          // with the switch `on`; a reply the agent overheard does not. A
          // look-around run put its card up whatever the switch: a person
          // turned the routine on, and starts it here.
          rollout:
            lookAround !== null ||
            (place.shadowListening && words === undefined)
              ? "on"
              : place.rollout,
        });
  if (handling?.kind === "table" && handling.handling === "expire_start") {
    if (await deps.store.expireOnPress(key)) {
      return not("expired", "channel_off");
    }
    const now = await deps.store.startable(key);
    if (now?.state === "started") return not("already_started", "started");
    return not(
      now?.state === "expired" ? "expired" : "unavailable",
      "channel_off",
    );
  }
  if (handling?.kind !== "table" || handling.handling !== "start_task") {
    const why = handling?.kind ?? "no_place";
    // A reply nobody pressed is not answered with why the channel is unheard.
    if (words !== undefined && lookAround === null) {
      return not("unavailable", why);
    }
    return heldBack(unheardLine(place), why);
  }

  const judged = await deps.judgePresser(press, proposal);
  if (judged.status === "dropped") return not("unavailable", "dropped");
  const requestId = deps.newRequestId?.() ?? crypto.randomUUID();
  const refused = async (reason: AuthorizationReason) => {
    await deps.tellPresser(press, taskRefusalNotice(reason, deps.connectUrl));
    return not("refused", reason);
  };
  if (judged.status === "refused") return refused(judged.reason);
  // What it was made from: its turn's reads, or those of its look-around run,
  // which are asked about below, once the press may start it.
  const { turnId } = proposal;
  const turnReads =
    turnId === null ? null : await deps.channelReads.standing(turnId);
  const elsewhere = turnReads?.elsewhere ?? lookAround?.closedToGuests ?? true;
  // Its card tells of channels a guest may not be in. One whose kind is not
  // known is held as a guest is.
  if (elsewhere && judged.subject.surface.slack_user_kind !== "member") {
    return heldBack({ message: "proposalMembersOnly" }, "members_only");
  }
  const spawn: AuthorizationRequest = {
    action: "task.spawn",
    subject: judged.subject,
    resource: {
      kind: "conversation",
      id: proposal.conversationId,
      owner_scope: proposal.workspaceId,
    },
    request_id: requestId,
  };
  const decision = await deps.authorization.authorize(spawn);
  if (decision.outcome !== "allow") return refused(decision.reason_code);
  const userId = judged.subject.actor_user_id;
  if (!userId) return refused("unlinked");
  const starter = parseUserId(userId);

  // Its starter again, for a session that never opened: anyone else is told
  // it started.
  if (
    proposal.state === "started" &&
    (proposal.startedByUserId !== starter || proposal.startedSessionId !== null)
  ) {
    return not("already_started", "started");
  }
  // What no task could open with: nothing is started on it.
  const { releaseId } = proposal;
  const bindingId = thread.surfaceBindingId;
  if (releaseId === null) {
    return heldBack({ message: "agentInactive" }, "not_startable");
  }
  if (bindingId === null) {
    return heldBack({ message: "channelUnbound" }, "not_startable");
  }
  if (
    proposal.sourcesOverflow ||
    (proposal.sources != null && !isStoredSourceSet(proposal.sources))
  ) {
    return heldBack(
      {
        message: lookAround?.runPurged
          ? "proposalRecordsGone"
          : "proposalTooMuchText",
      },
      "not_startable",
    );
  }
  // Its starter's press after a reply started it: the reply read again.
  let carried = words;
  let unread = false;
  if (
    carried === undefined &&
    proposal.state === "started" &&
    proposal.startReplyTs !== null
  ) {
    const text = await deps.readStarterReply(press, proposal.startReplyTs);
    if (text === null) unread = true;
    else carried = { text, ts: proposal.startReplyTs };
  }
  const later = await deps.readLaterPosts(press, proposal);
  // Its thread is told what its task was asked. Where that may not be told
  // there now, or it is not known, it is no more than its card shows already.
  const outsiders =
    turnReads !== null || !elsewhere
      ? undefined
      : ((await deps.outsidersIn?.({
          workspaceId: proposal.workspaceId,
          agentId: proposal.agentId,
          installationId: thread.installationId,
          teamId: thread.teamId,
          channelId: thread.channelId,
        })) ?? "unknown");
  const open = turnReads?.open ?? (!elsewhere || outsiders === "absent");
  if (!open && proposal.offered.trim() === "") {
    // What is not known now may be at the next press.
    return turnReads?.channels === null || outsiders === "unknown"
      ? heldBack({ message: "proposalNotStarted" }, "nothing_to_ask")
      : over("nothing_to_ask");
  }
  const draft = open
    ? proposal.draft
    : { ...proposal.draft, goal: proposal.offered, doneWhen: CARD_DONE_WHEN };
  // An agent with no list to judge by may still have a repository of its own.
  const usable = await deps.repositoriesOf(
    proposal.workspaceId,
    proposal.agentId,
  );
  const repository = usable === null || usable.length > 0;
  const since = saidSince(
    proposal,
    draft,
    repository,
    carried,
    later.outcome === "read" ? later.posts : [],
    press.slackUserId,
  );
  if (since.leftOut > 0) {
    deps.logger.info("Posts since the proposal's card left out: too long", {
      ...ids,
      dropped_posts: since.leftOut,
    });
  }
  const sources = withPosts(proposal, since.posts);
  if (sources === "overflow") {
    return heldBack({ message: "proposalTooMuchText" }, "not_startable");
  }
  const message = withReadPlaces(
    draftMessage(
      draft,
      { offered: proposal.offered, repository },
      since.said,
      () =>
        deps.logger.info("Task proposal's done-when left out: too long", ids),
    ),
    proposal.repositoryReads,
    (count) =>
      deps.logger.info("Task proposal's read places left out: too long", {
        ...ids,
        dropped_places: count,
      }),
  );
  // A card in a look-around run's list: its task works under a post of its
  // own, not in the list's thread, which holds every card of the run.
  const listed = lookAround !== null && thread.threadTs !== lookAround.cardTs;
  // Withdrawn for its target already: its card still has the button.
  if (lookAround !== null && lookAround.withdrawnReason !== null) {
    const { withdrawnReason } = lookAround;
    return heldBack(TARGET_LINES[withdrawnReason], withdrawnReason);
  }
  // Its issue or pull request read again: one gone, or closed since it was
  // proposed, is withdrawn; one that cannot be read now stays open.
  if (lookAround !== null && proposal.state === "open") {
    if (lookAround.pastExpiry) return not("expired", "expired");
    const verdict = await deps.lookAroundTarget(proposal);
    if (verdict.kind === "unknown") {
      await deps.tellPresser(press, { message: "proposalTargetUnread" });
      return not("refused", "target_unread");
    }
    // One no longer open is not withdrawn: the start below says how it stands.
    if (
      verdict.kind === "withdraw" &&
      (await deps.store.withdrawForTarget({ ...key, reason: verdict.reason }))
    ) {
      return heldBack(TARGET_LINES[verdict.reason], verdict.reason);
    }
  }
  // The thread's other work, linked only for a presser who may read it.
  const threadTaken = async (held: SessionLinkRecord): Promise<SlackNotice> => {
    const url = await deps.readableWorkUrl(press, held);
    return {
      message: "proposalThreadTaken",
      ...(url === undefined ? {} : { link_url: url }),
    };
  };
  // Asked before the start, which then changes nothing, and once more before
  // the message goes in.
  const keptFrom = (held: SessionLinkRecord) =>
    keptFromCodeChannel(
      deps.codeChannels,
      { linkId: held.id, channelId: held.channelId, threadTs: held.threadId },
      thread,
    );
  if (proposal.state !== "started") {
    // Another message opened the thread's work since it was proposed.
    const held = listed
      ? null
      : await deps.links.find(
          thread.installationId,
          `${thread.channelId}:${thread.threadTs}`,
        );
    if (held !== null && held.openedByTs !== proposal.sourceTs) {
      return heldBack(await threadTaken(held), "thread_taken");
    }
    if (held !== null && (await keptFrom(held))) {
      return heldBack(CODE_CHANNEL_LINE, "code_channel_audience");
    }
    const started = await deps.store.startAtomic({
      ...key,
      starter,
      ...(words === undefined ? {} : { replyTs: words.ts }),
    });
    if (started.outcome === "unavailable") return over("withdrawn");
    if (started.outcome !== "started") {
      return not(started.outcome, started.outcome);
    }
  }

  const failed = async (line: SlackNotice | null, why: string) => {
    if (line !== null) await deps.tellPresser(press, line);
    deps.logger.info("Task proposal started; its task did not open", {
      ...ids,
      reason: why,
    });
    return "started" as const;
  };
  // Where its task works: the proposal's thread, opened by its message; a
  // listed card's own post, the one kept however often its starter presses.
  let workTs = thread.threadTs;
  let openerTs = proposal.sourceTs;
  if (listed && lookAround !== null) {
    let kept = lookAround.startPostTs;
    if (kept === null) {
      // Its starter's other press is putting the post up, and goes on to open
      // the task there.
      if (!(await deps.store.claimStartPost({ ...key, starter }))) {
        return not("already_started", "start_post_claimed");
      }
      const posted = await deps.putUpStartPost(press, proposal);
      kept = await deps.store.recordStartPost({ ...key, starter, ts: posted });
      if (posted === null) {
        return failed({ message: "proposalStartUnfinished" }, "no_start_post");
      }
      // Put back to open in between: its post is left for nothing.
      if (kept === null) return not("unavailable", "not_started");
    }
    workTs = kept;
    openerTs = kept;
  }
  const surfaceRef = `${thread.channelId}:${workTs}`;
  const link: SessionLinkRecord = await deps.threads.reserveLink({
    workspaceId: proposal.workspaceId,
    installationId: thread.installationId,
    surfaceBindingId: bindingId,
    surfaceRef,
    channelId: thread.channelId,
    threadId: workTs,
    openedByTs: openerTs,
    agentId: proposal.agentId,
    releaseId,
    createdBy: starter,
  });
  // Waiting will not clear it: the proposal is open again, and the audit log
  // says why.
  const reopened = async (line: SlackNotice | null, why: string) => {
    await failed(line, why);
    const moved = await deps.store.reopen({
      ...key,
      starter,
      denial: {
        request: spawn,
        decision: {
          ...decision,
          effective_scopes: [],
          decision_id: crypto.randomUUID(),
          outcome: "deny",
          // The log keeps any code as written; these are the session's.
          reason_code: why as AuthorizationReason,
        },
      },
    });
    return moved ? ("refused" as const) : ("started" as const);
  };
  if (link.openedByTs !== openerTs) {
    return reopened(await threadTaken(link), "thread_taken");
  }
  let sessionId =
    link.sessionId === null ? null : parseSessionId(link.sessionId);
  const caller = callerOf(
    judged.subject,
    {
      workspaceId: proposal.workspaceId,
      requesterUserId: starter,
      thread: { installationId: thread.installationId },
    },
    requestId,
  );
  const source = {
    team_id: thread.teamId,
    channel_id: thread.channelId,
    ts: openerTs,
    thread_ts: workTs === openerTs ? null : workTs,
    permalink: null,
  };
  // The press has no retry: authors Slack does not name now are unknown.
  const standingsIn = (set: StoredSourceSet | null) =>
    deps.carriedAuthors(proposal, set).catch(() => []);
  const standings = await standingsIn(sources);
  // The starting reply is the presser's, whom this press just judged; anyone
  // else heard in the thread is a member, as its read holds.
  const authors: Pick<MessageIntake, "written"> & {
    standings: readonly AuthorStanding[];
  } =
    since.posts.length === 0
      ? { standings }
      : {
          written: since.posts.map(({ ts, slackUserId: id }) => ({
            place: { teamId: thread.teamId, channelId: thread.channelId, ts },
            writer: { kind: "slack_user", id },
          })),
          standings: [
            ...standings,
            ...[...new Set(since.posts.map((post) => post.slackUserId))].map(
              (id): AuthorStanding => ({
                kind: "slack_user",
                teamId: thread.teamId,
                id,
                standing:
                  id === press.slackUserId
                    ? (judged.subject.surface.slack_user_kind ?? "unknown")
                    : "member",
              }),
            ),
          ],
        };
  // Whether this press put its message in: only then is what it left out told.
  let asked = false;
  // An earlier press, or one beside this, may have made the session without
  // filling the link; what it was asked is not what this press would ask.
  const madeBefore = async () => {
    const made = await deps.threads.made(link);
    return made === null ? null : parseSessionId(made);
  };
  let openedHere = false;
  if (sessionId === null) sessionId = await madeBefore();
  if (sessionId === null) {
    const told = `${message}\n\n${SESSION_READ_TOO_MUCH}`;
    const opening: ThreadOpening = {
      message:
        lookAround?.read?.overflow && fitsSessionMessage(told) ? told : message,
      titleFrom: proposal.offered,
      ...(proposal.draft.repository === null
        ? {}
        : {
            repositoryId: await draftRepositoryId(
              deps.repositoriesOf,
              proposal,
              proposal.draft.repository,
            ),
          }),
      shareScope: proposal.shareScope ?? undefined,
      ...(elsewhere && {
        closedToGuests: {
          channels: (turnReads ?? lookAround)?.channels ?? null,
        },
      }),
      parent: { conversationId: proposal.conversationId },
      origin: messageOrigin(source, {
        topic: {
          // A look-around proposal comes from no topic: its card's thread
          // is its task's, and the task's request is taken there.
          topicId:
            proposal.topicId ??
            (await deps.threads.topicOf(
              {
                dm: false,
                personUserId: null,
                channelId: thread.channelId,
              },
              thread.teamId,
              workTs,
              proposal,
            )),
          engagement: "proactive",
        },
        sources,
        ...authors,
      }),
      ...(lookAround?.read && {
        readBefore: {
          sources: lookAround.read,
          standings: await standingsIn(lookAround.read),
        },
      }),
      task: taskTerms(message, draft),
    };
    let opened: Awaited<ReturnType<typeof openThreadTask>>;
    openedHere = true;
    try {
      opened = await openThreadTask(
        {
          threads: {
            open: (...opens) =>
              deps.threads.open(...opens).catch(async (error: unknown) => {
                if (!(error instanceof SessionServiceError)) throw error;
                const made = await madeBefore();
                if (made === null) throw error;
                openedHere = false;
                return made;
              }),
          },
          store: deps.tasks,
        },
        caller,
        link,
        opening,
      );
    } catch (error) {
      // Only its starter gets this far: their next press carries it on.
      if (
        error instanceof SessionServiceError &&
        RETRYABLE_SESSION_CODES.has(error.code)
      ) {
        return failed({ message: "proposalStartUnfinished" }, error.code);
      }
      throw error;
    }
    if (!("sessionId" in opened)) {
      // A deleted source stays deleted: nothing is left to start.
      if (opened.effect === "voided") return failed(null, opened.reason);
      if (opened.reason === AGENT_BUDGET_ZERO_REASON) {
        return reopened(
          await deps.budgetZeroLine(proposal, judged.subject),
          opened.reason,
        );
      }
      return reopened(
        opened.line === null ? null : { message: openRefusalLine(opened) },
        opened.reason,
      );
    }
    sessionId = opened.sessionId;
    asked = openedHere;
  }
  // The thread's session is another task of the same post's: this one goes
  // into it as a message, keyed by its proposal so a press again adds it once.
  // To the press that started this proposal, any session it did not open
  // itself is another's, though that one may not be recorded yet.
  if (
    proposal.siblingSessionId === sessionId ||
    (!openedHere && proposal.state !== "started")
  ) {
    if (await keptFrom(link)) {
      return reopened(CODE_CHANNEL_LINE, "code_channel_audience");
    }
    try {
      await deps.threads.append(caller, sessionId, {
        idempotencyKey: `proposal_start:${proposal.proposalId}`,
        body: { message, mode: "enqueue" },
        // No topic: the post is already the first task's input, and one
        // message is taken by one turn.
        origin: messageOrigin(source, { sources, ...authors }),
      });
      asked = true;
    } catch (error) {
      if (!(error instanceof SessionServiceError)) throw error;
      // An earlier press added it, before more was said in the thread.
      if (error.code !== "IDEMPOTENCY_CONFLICT") {
        return failed(
          reasonCodeOf(error.details) === AGENT_BUDGET_ZERO_REASON
            ? await deps.budgetZeroLine(proposal, judged.subject)
            : {
                // Pressed again, it is asked for where it is by then.
                message:
                  RETRYABLE_SESSION_CODES.has(error.code) ||
                  error.code === "SESSION_RESUMING"
                    ? "proposalStartUnfinished"
                    : (standingRefusalLine(error) ?? "proposalNotStarted"),
              },
          error.code,
        );
      }
    }
  }
  if (asked && later.outcome !== "read") {
    deps.logger.info("Posts since the proposal's card not read", {
      ...ids,
      reason: later.outcome,
    });
    await deps.tellPresser(press, { message: LATER_LINES[later.outcome] });
  } else if (asked && unread) {
    await deps.tellPresser(press, { message: "proposalStartWordsUnread" });
  }
  await deps.store.recordSession({ ...key, sessionId });
  deps.logger.info("Task proposal started", {
    ...ids,
    session_id: sessionId,
  });
  // Only now: a started proposal whose session did not open keeps its
  // [Start] for its starter's next press. A post left as it was is answered
  // `already_started` on its next press all the same.
  await deps.messages
    .closeStarted({
      proposalId: proposal.proposalId,
      turnId: proposal.turnId,
      agentId: proposal.agentId,
    })
    .catch((error: unknown) => {
      deps.logger.warn("Started task proposal's post not closed", {
        ...ids,
        error,
      });
    });
  return "started";
}
