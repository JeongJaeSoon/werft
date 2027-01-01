import type {
  AgentBudgetAlertLine,
  AnswerChannelsRead,
  BudgetOwnerKind,
  BudgetZeroReader,
  ConversationInputId,
  ConversationKind,
  ConversationTurnId,
  LookAroundPlaceNews,
  ProgressNoteText,
  SessionRefusedLimit,
  SlackEmojiAsk,
  SlackMirrorCorrelationId,
  SlackNoticeName,
  SlackNoticeVersion,
  TaskProposalId,
  TaskProposalState,
  UserLocale,
  WaitId,
} from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";
import type { StoredSourceSet } from "../conversations/index.ts";
import type { PendingRequestDisplay } from "../sessions/ports/pending-requests.ts";
import type { StandingMark, SurfaceCardStanding } from "../standing-notices.ts";
import type { SurfaceRoutineProposalCard } from "../surface/ports/routine-proposal-card.ts";
import type {
  SurfaceOwnerPrompt,
  SurfacePendingPrompt,
} from "../surface/ports/surface-pending-prompt.ts";
import type {
  SurfaceFootLine,
  SurfacePostFoot,
  SurfaceProgressDue,
} from "../surface/ports/surface-thread-line.ts";
import type { SurfaceThreadStatusStore } from "../surface/ports/surface-thread-status-store.ts";
import type { SurfaceTurnNotes } from "../surface/ports/surface-turn-notes.ts";
import type { SurfaceToldPlace } from "../surface/ports/told-place.ts";
import type { SurfaceCardWait } from "../waits/ports/wait-list-store.ts";
import type {
  SurfaceOutboxEntry,
  SurfaceOutboxFact,
  SurfaceOutboxPresses,
} from "./surface-outbox-said.ts";

/**
 * What a posted card is redrawn from: its row's language and link, the
 * request as the database holds it now, and the Slack account of whoever
 * decided it in the card's workspace.
 */
export type SurfacePromptCard = {
  locale: UserLocale;
  /** Where a decided request was decided; null while none was. */
  decidedVia: "slack" | "web" | null;
  linkUrl: string | null;
  deciderSlackUserId: string | null;
  /** Their name, where the card's thread may be told it. */
  deciderName?: string | null;
  /** Whom the card may call, whoever asked for the work first. */
  mentionUserIds?: string[];
  display: PendingRequestDisplay;
  /** The session's parent conversation, as the outbox claim reads it. */
  conversationScope?: SurfaceConversationScope | null;
  /** More than its person sees the session. */
  sessionShared?: boolean;
};

/**
 * `reply`: a turn's answer in its thread. `failure_notice`: a server line in
 * a thread for everyone there: a turn the model could not finish, a reply
 * whose send nobody can vouch for, a bot's mention the thread's bot-turn
 * limit stopped (no session then when the agent has none there), or a stop's
 * answer. Nothing counts a failure by the kind, only by how its send went.
 * `input_notice`: a request the session waits on, with the buttons that
 * settle it. `notice`: a refusal, ephemeral to the
 * person who typed. `welcome`: a deployment's one message in the agent's home
 * channel, outside any thread (`threadTs` is ""). `instruction`: an input sent
 * from the web or the API, shown in the thread ahead of its answer.
 * `model_notice`: a session's model left the agent's allowed list or moved, or
 * its worker image was retracted, told in the session's thread with a link to
 * the session; no person is sent one directly, and a session with no thread is
 * told on the web only. `input_mirror`: a web input shown in Slack as an
 * `instruction` is, with no session; its post's ts becomes the input's Slack
 * alias, and its topic's when the topic had none (`threadTs` "" then).
 * `channel_notice`: the one line telling a channel the agent reads it, once per
 * agent, channel and notice version that asked for approval, outside any thread
 * (`threadTs` ""). `progress`: one update of a message edited in place (its
 * `progressKey`): the first goes as a new post, later ones edit it, at most one
 * every `SURFACE_PROGRESS_EDIT_INTERVAL_MS` and an install's edits one per
 * `SURFACE_PROGRESS_EDIT_SPACING_MS` on average, and an update a newer one
 * overtakes before it goes is dropped (`superseded`). A post Slack lost is put
 * up again once; after that the message stops (`progress_stopped`).
 * `reaction`: the one 👀 on the message `threadTs` names in `channelId` (not a
 * post: `body` is unused), keyed once per Slack team, channel and message.
 * Slack's `already_reacted` counts as sent; `slack_ts` is that message.
 * `conversation_reply`: a conversation turn's answer, the effect of its
 * "reply" decision, with no session: its turn (`conversationTurnId`)
 * names it, keyed once per turn. It goes in the turn's topic thread, never at
 * the top of a channel (`threadTs` is never ""), and ends with the AI line.
 * `emergency_stop_notice`: the one line telling a channel its agent was
 * stopped in an emergency, outside any thread (`threadTs` ""), with no
 * session, or in a mention's thread, that the task it asked for was cancelled
 * by a stop; the only rows the channel takes while it is stopped.
 * `approval_dm`: a parked turn's approval wait told to one approver in their
 * direct message with the agent (`channelId` is their Slack user id,
 * `threadTs` ""), with a link to the session. Sent only while the turn's
 * group is open, its session paused waiting on it, and that person may still
 * answer it.
 * `task_proposal`: a task the agent proposes on its own, the effect of its
 * turn's "propose_task" decision, with no session: its turn
 * (`conversationTurnId`) names it, keyed once per turn. It goes in the turn's
 * topic thread (`threadTs` is never ""), as the agent's words with the
 * proposal's [Start] under them (`body.proposal_id`), and ends with the AI
 * line.
 * `routine_notice`: Werft's own line about a routine, with no AI line. A
 * run's first line names the routine (`body.routine_id`) and carries its
 * [Pause]; an agent's digest is blocks (`body.blocks`) at a channel's top; the
 * others are grey lines, with no button but `continue_run_id`'s. One made in a
 * channel posts at its top (`threadTs` ""), one made in a thread in that thread
 * alone. Where a person asked in words to stop or turn back on a routine or a
 * look back, its line and button go in that thread.
 * `routine_proposal`: the draft of a routine a person asked for, the effect
 * of their turn's "propose_routine" decision, with no session: its turn
 * (`conversationTurnId`) names it, keyed once per turn. It goes in the
 * turn's topic thread (`threadTs` is never ""), as the agent's words over
 * the draft and its [Start] (`body.routine_proposal`), and ends with the AI
 * line.
 * `channel_introduction`: the agent's one introduction to a channel a person
 * invited it to, the effect of its turn's "introduce" decision, with no
 * session: its turn (`conversationTurnId`) names it, keyed once per turn. It
 * goes at the top of the channel (`threadTs` ""), and its post's ts becomes
 * its topic's thread. Ends with the AI line. `publish_notice`: the one card
 * telling the team that manages an agent, in the channel the team named for it,
 * that the agent is published: with no session, at the top of the channel
 * (`threadTs` ""), keyed once per agent (`publishNoticeKey`). Ends with the AI
 * line.
 * `channel_scope_notice`: the one line telling a channel that turned public
 * that who sees its sessions widened, with no session, at the top of the
 * channel (`threadTs` ""), keyed once per agent, channel and the event or
 * operator run that widened them; the one telling a channel that a guest
 * paused its agent account, keyed once per pause; and the one telling a
 * private channel that a person moved memory learned in it out of its folder
 * or back, keyed once per move and channel.
 * `listen_change`: Werft's own line, in the thread of a proposal, telling that
 * a person set its channel to "only when mentioned", with no session
 * (`body.binding_id` names the binding its [Undo] changes back). Keyed once
 * per change (`listenChangeKey`); it is edited, not replaced, when undone.
 * `agent_admin_dm`: Werft's own line to one manager of an agent in their direct
 * message with the agent (`channelId` is their Slack user id, `threadTs` ""),
 * with a link to the session it is about (`body.session_id`; the row has no
 * `sessionId`, see there). No request waits behind it, so it goes while that
 * person is still the agent's manager and nothing more. Keyed once per agent,
 * person and run of lowered launches (`isolationLoweredDmKey`), once per
 * person and guest pause of a channel's agent account, or once per person and
 * window of a session (`sessionSignalsDmKey`), which names the session only to
 * who is sure to be able to open it. The one telling a person that the
 * addresses they asked for were cancelled or decided goes to them as the asker,
 * an owner still or not (`addressRequestsCancelledDmKey`,
 * `addressRequestsDecidedDmKey`).
 * `look_around_post`: the one post at the top of a look-around routine's
 * channel (`threadTs` "") listing what its run proposed, when it proposed
 * more than one, with no session; keyed once per run. Each proposal's card
 * then goes in its thread. Ends with the AI line.
 * `look_around_proposal`: one proposal of a look-around run, its words over
 * its [Start] (`body.proposal_id`), with no session: in the run's post's
 * thread, or, when the run proposed it alone, at the top of the channel
 * (`threadTs` ""). Keyed once per proposal. Ends with the AI line.
 * `publish_dm`: the card telling the person who first published an agent that
 * it is published, in their direct message with the agent (`channelId` is
 * their Slack user id, `threadTs` ""), with no session. Keyed once per agent
 * (`publishDmKey`). Ends with the AI line.
 * `finish_dm`: Werft's own line, with a link and nothing of the work, telling a
 * person who put the bell on a message that asked for work that it is done, in
 * their direct message with the agent (`channelId` is their Slack user id,
 * `threadTs` ""), with no session. It goes only while they may read the
 * channel the message is in and the work has not left its thread there
 * (`body.finished`), once per message and person (`finishDmKey`).
 * `budget_notice`: Werft's own line that the agent reached a line of its
 * monthly budget, once per agent, month and line, at the top of its home
 * channel (`threadTs` ""), with no session. It goes only while the agent
 * still stands at that line and no other organization shares the channel.
 * `file_post`: the files a turn's agent picked, in one post with no text right
 * under the turn's answer (`body.files`), once per link and turn. Slack holds
 * their bytes already and nobody sees them until this send, so it is judged as
 * the answer was, again, and never sent a second time. An image from before the
 * kind leaves its rows pending.
 * `thread_post`: a result a personal session attached to a thread posts to
 * that thread with its post tool, as the agent's words over a line naming
 * whose accounts it was made with (`body.foot`). The session has no link: the
 * thread is its attachment's, checked again when the row is claimed.
 * `handoff_line`: a look of a thread's one line on handed-on work, with no
 * session, edited in place as `progress` is (`progressKey`). `body` holds no
 * words of the work: what they are is read as it is sent.
 */
export const SURFACE_OUTBOX_KIND_VALUES = [
  "instruction",
  "reply",
  "notice",
  "failure_notice",
  "input_notice",
  "welcome",
  "action_notice",
  "model_notice",
  "input_mirror",
  "channel_notice",
  "progress",
  "reaction",
  "conversation_reply",
  "emergency_stop_notice",
  "approval_dm",
  "task_proposal",
  "routine_notice",
  "routine_proposal",
  "channel_introduction",
  "publish_notice",
  "channel_scope_notice",
  "agent_admin_dm",
  "listen_change",
  "publish_dm",
  "look_around_post",
  "look_around_proposal",
  "budget_notice",
  "finish_dm",
  "thread_post",
  "handoff_line",
  "file_post",
] as const;
export type SurfaceOutboxKind = (typeof SURFACE_OUTBOX_KIND_VALUES)[number];

/**
 * What each kind is to a channel's sender, in one place. `send` picks the
 * port a row goes through: `notify` a Notifiable, `decision` an Approvable,
 * `direct` the sender's own path. `aiLabelled`: it goes out as the agent's
 * own words, and so ends with the AI line; an instruction and its mirror are
 * a person's words under their name, and a reaction is no post. `look`:
 * `notice`, Werft's own line, shown as one small grey line with no AI line;
 * `answer`, shown as the agent's message (a card keeps its own blocks either
 * way). A row's body can turn a single line of an `answer` kind to `notice`
 * (`asWerftNotice`). A new kind has to say all three.
 */
export const SURFACE_OUTBOX_KIND_TABLE = {
  instruction: { send: "direct", aiLabelled: false, look: "answer" },
  reply: { send: "direct", aiLabelled: true, look: "answer" },
  notice: { send: "notify", aiLabelled: true, look: "notice" },
  failure_notice: { send: "notify", aiLabelled: true, look: "notice" },
  input_notice: { send: "decision", aiLabelled: true, look: "answer" },
  welcome: { send: "direct", aiLabelled: true, look: "answer" },
  action_notice: { send: "notify", aiLabelled: true, look: "notice" },
  model_notice: { send: "notify", aiLabelled: true, look: "notice" },
  input_mirror: { send: "direct", aiLabelled: false, look: "answer" },
  channel_notice: { send: "direct", aiLabelled: true, look: "notice" },
  progress: { send: "direct", aiLabelled: true, look: "answer" },
  reaction: { send: "direct", aiLabelled: false, look: "answer" },
  conversation_reply: { send: "direct", aiLabelled: true, look: "answer" },
  emergency_stop_notice: { send: "direct", aiLabelled: true, look: "notice" },
  approval_dm: { send: "notify", aiLabelled: true, look: "notice" },
  task_proposal: { send: "direct", aiLabelled: true, look: "answer" },
  routine_notice: { send: "direct", aiLabelled: false, look: "notice" },
  routine_proposal: { send: "direct", aiLabelled: true, look: "answer" },
  channel_introduction: { send: "direct", aiLabelled: true, look: "answer" },
  publish_notice: { send: "direct", aiLabelled: true, look: "answer" },
  channel_scope_notice: { send: "direct", aiLabelled: true, look: "notice" },
  agent_admin_dm: { send: "notify", aiLabelled: false, look: "notice" },
  listen_change: { send: "direct", aiLabelled: false, look: "notice" },
  publish_dm: { send: "direct", aiLabelled: true, look: "answer" },
  look_around_post: { send: "direct", aiLabelled: true, look: "answer" },
  look_around_proposal: { send: "direct", aiLabelled: true, look: "answer" },
  budget_notice: { send: "direct", aiLabelled: false, look: "notice" },
  finish_dm: { send: "direct", aiLabelled: false, look: "notice" },
  thread_post: { send: "direct", aiLabelled: true, look: "answer" },
  handoff_line: { send: "direct", aiLabelled: false, look: "notice" },
  file_post: { send: "direct", aiLabelled: false, look: "answer" },
} as const satisfies SurfaceOutboxKindTable;

/** Every kind's row of the table; a kind missing any column does not compile. */
export type SurfaceOutboxKindTable = Record<
  SurfaceOutboxKind,
  {
    send: "notify" | "decision" | "direct";
    aiLabelled: boolean;
    look: SurfaceOutboxLook;
  }
>;

export type SurfaceOutboxLook = "answer" | "notice";

/** How a row is shown: its body's mark, else its kind's. */
export function surfaceOutboxLook(row: {
  kind: SurfaceOutboxKind;
  body: Pick<SurfaceOutboxBody, "look">;
}): SurfaceOutboxLook {
  return row.body.look ?? SURFACE_OUTBOX_KIND_TABLE[row.kind].look;
}

type SurfaceOutboxSend =
  (typeof SURFACE_OUTBOX_KIND_TABLE)[SurfaceOutboxKind]["send"];

/** The kinds the table sends by `send`. */
export type SurfaceOutboxKindSentBy<S extends SurfaceOutboxSend> = {
  [K in SurfaceOutboxKind]: (typeof SURFACE_OUTBOX_KIND_TABLE)[K]["send"] extends S
    ? K
    : never;
}[SurfaceOutboxKind];

/** The same kinds, in the order `SURFACE_OUTBOX_KIND_VALUES` lists them. */
export function surfaceOutboxKindsSentBy<S extends SurfaceOutboxSend>(
  send: S,
): SurfaceOutboxKindSentBy<S>[] {
  return SURFACE_OUTBOX_KIND_VALUES.filter(
    (kind): kind is SurfaceOutboxKindSentBy<S> =>
      SURFACE_OUTBOX_KIND_TABLE[kind].send === send,
  );
}

/**
 * What an emergency stop over a row makes of it, by kind. `ends`: it does not
 * go, then or once the stop is over. `edits`: the same while Slack holds no
 * post of its message; an edit of one it holds goes, and puts up no post in
 * its place. `goes`: the stop's own line. A line of Werft's own (`look`
 * `notice`) of an `ends` kind can be let through one by one (`under_stop`);
 * the agent's words never are. A new kind has to say which.
 */
export const SURFACE_OUTBOX_UNDER_STOP = {
  instruction: "ends",
  reply: "ends",
  notice: "ends",
  failure_notice: "ends",
  input_notice: "ends",
  welcome: "ends",
  action_notice: "ends",
  model_notice: "ends",
  input_mirror: "ends",
  channel_notice: "ends",
  progress: "edits",
  reaction: "ends",
  conversation_reply: "ends",
  emergency_stop_notice: "goes",
  approval_dm: "ends",
  task_proposal: "ends",
  routine_notice: "ends",
  routine_proposal: "ends",
  channel_introduction: "ends",
  publish_notice: "ends",
  channel_scope_notice: "ends",
  agent_admin_dm: "ends",
  listen_change: "ends",
  publish_dm: "ends",
  look_around_post: "ends",
  look_around_proposal: "ends",
  budget_notice: "ends",
  finish_dm: "ends",
  thread_post: "ends",
  handoff_line: "edits",
  file_post: "ends",
} as const satisfies SurfaceOutboxUnderStopTable;

/** Every kind's word; a kind without one does not compile. */
export type SurfaceOutboxUnderStopTable = Record<
  SurfaceOutboxKind,
  "ends" | "edits" | "goes"
>;

/**
 * `uncertain`: the send was under way when its lease ran out or its answer
 * never came, so Slack may hold the message; it is never sent again.
 * `voided_by_delete`: one of its sources was deleted in Slack before its
 * send began, so it was never sent (`error_code` `source_deleted`).
 */
export type SurfaceOutboxStatus =
  | "pending"
  | "sending"
  | "sent"
  | "failed"
  | "uncertain"
  | "voided_by_delete";

export type SurfacePersonNotice = {
  /** The person it is to. */
  to: string;
  /** Kept with ids alone: a claim fills in what they are called then. */
  said: Notice;
  /** From here on, what is put in for the post as it is sent. */
  workspace?: string;
  /** The Slack accounts of the people it names, by their ids. */
  accounts?: Readonly<Record<string, string>>;
  /** The console its link opens; without it, the post has none. */
  origin?: string;
};

/**
 * What goes out, before Slack controls are escaped. `mention_user_ids`: the
 * only Slack users the text may notify (a reply's requester). `sender`: the
 * name an instruction is shown under, and the Slack account whose profile
 * image goes with it. `locale`: the language of the words the platform adds,
 * the link's label included; rows from before it have none and read English.
 */
export type SurfaceOutboxBody = SurfaceOutboxPresses & {
  text: string;
  /**
   * The last lines of `text`, Werft's own, kept whole where a long `text` is
   * cut. `text` still holds them: a sender that reads no `tail` sends it all.
   */
  tail?: string;
  /** What `tail` is made of, each drawn as a grey line under the post. */
  facts?: readonly SurfaceOutboxFact[];
  /**
   * What `tail`, or all of `text` without one, says instead where, as the row
   * is sent, everyone who reads the channel is known to be of the company: a
   * name or an address no one else may read, which `text` itself never holds.
   */
  for_members?: string;
  /** The receipts that count this line as told, set right if it is not sent. */
  receipt_ids?: string[];
  link_url?: string;
  /**
   * The addresses Werft itself links in `text`, shown by their labels. Any
   * other link that has a label is written out with where it goes.
   */
  own_links?: readonly string[];
  /**
   * On the line to a person who can connect the server their work waits for:
   * whose connection it is, for its button. `again`: one that had ended.
   * `server` is its name; rows of an earlier release have none.
   */
  connects?: {
    account: "own" | "agent" | "workspace";
    again: boolean;
    server?: string;
  };
  locale?: UserLocale;
  mention_user_ids?: string[];
  /** Block Kit, shown in place of `text`, which stays the notification. */
  blocks?: unknown[];
  /**
   * A line of Werft's own in a kind that is otherwise the agent's words, or
   * the agent's own in a kind that is otherwise Werft's.
   */
  look?: SurfaceOutboxLook | undefined;
  /** The agent's own question, in a kind whose other cards are Werft's. */
  from?: "agent" | undefined;
  /** The notice a row of Werft's is; rows from before it have none. */
  tells?: SlackNoticeName | undefined;
  /**
   * The notice a direct message to one person is, which its post is drawn
   * from. `text` is for a release that does not know it, and names no session.
   */
  person_notice?: SurfacePersonNotice;
  /** What a notice that stood says once over, where its row knows more of it. */
  over?: string;
  /**
   * On a line of Werft's own (`surfaceOutboxLook` `notice`): an emergency stop
   * of its agent or workspace does not end it. `goes`: the one answer to what
   * a person just did in Slack, or word no other place has. `only`: it says
   * the agent is stopped, so it ends unsent once the stop is over. A stop of
   * its channel ends either.
   */
  under_stop?: "goes" | "only";
  /**
   * On a `reply` or `conversation_reply`, set by the store: no person asked
   * for it (a routine's report, the agent speaking first), so a long one may
   * be folded.
   */
  unasked?: true;
  /** A `failure_notice` that only says work goes on: a muted thread gets none. */
  progress_only?: true;
  sender?: { username: string; slack_user_id?: string };
  /**
   * The person a `conversation_reply` or `routine_proposal` answers, by
   * their Werft name, for its AI line; absent when no linked person asked.
   */
  requested_by?: string;
  /** Beside `requested_by`: the emoji on a message they asked by. */
  requested_with?: SlackEmojiAsk;
  /** On a `conversation_reply`: the other channels its answer was made from. */
  channels_read?: AnswerChannelsRead;
  /**
   * On the thread line of stopped work, written with the row and moved by
   * `BoundReplyStore.holdFrom`: the earliest ts of the replies it was said
   * for, and the session's last turn then. `held_kind` `hidden`: the line of
   * a session the cleanup hides, whose mentions went unanswered too;
   * `bot_talk` the line of a bot talk that waited for a person, whose allowed
   * bots' mentions made no turn.
   */
  held_from_ts?: string;
  held_turns?: number;
  held_kind?: "hidden" | "bot_talk";
  /** On a `notice`: in the thread when Slack will not show it to its person alone. */
  thread_if_refused?: true;
  /** On a `notice`: its ephemeral goes to the channel, not under the thread. */
  alone_in_channel?: true;
  /** Of a DM's own talk, at the top of the DM: every other row is refused there. */
  in_talk?: true;
  /** On a `notice`: posted in the app's DM with its person (`surfaceDmRow`). */
  by_dm?: true;
  /** The one grey Werft line under the post; `for_members` as above. */
  foot?: SurfaceFootLine;
  /**
   * On a `progress` row: what its blocks are drawn from as it is sent. `stage`
   * is the state's first word (`SurfaceProgressDue`); `stop` names the session
   * and link its [Stop] acts on, absent where there is nothing to stop; `move`
   * those of the button that moves the work to a code channel.
   */
  progress?: {
    stage: string;
    note: ProgressNoteText | null;
    stop?: { s: string; r: string };
    move?: { s: string; r: string };
  };
  /** On a `task_proposal` or `look_around_proposal`: the proposal its [Start] names. */
  proposal_id?: TaskProposalId;
  /**
   * On the same: what its card says pressing [Start] opens. `changes` as the
   * draft has it; `new_thread` when its task works under a post of its own.
   */
  starts?: { changes?: boolean | undefined; new_thread: boolean };
  /** On a `look_around_proposal`: the channels its run read, for its last line. */
  looked_at?: string[];
  /**
   * On either: what the line for members, which names no channel as stored,
   * says of the places; the channels public as it is sent are named from it.
   */
  look_around_news?: LookAroundPlaceNews & { routine?: string };
  /**
   * On a `look_around_post` or `look_around_proposal` that tells of channels
   * other than its own, and on a `routine_notice` of a routine no guest is to
   * know of: it goes up only where nobody is a guest or an outsider, judged at
   * each try. An earlier release's on a `thread_post` never goes up.
   */
  members_only?: true;
  /**
   * On a `routine_proposal`: the draft its card shows, as the server read it
   * when the card was written, and the proposal its [Start] names.
   */
  routine_proposal?: SurfaceRoutineProposalCard;
  /**
   * On a `channel_introduction`: the tasks it offers, each with the proposal
   * its [Start] names, in the order they were offered. The proposals are
   * written once the post has its ts; `text` is the agent's words above them.
   */
  proposals?: { proposal_id: TaskProposalId; title: string; goal: string }[];
  /**
   * On a `taskLate` line: the asks it names, each with when it was written and
   * the link to its post.
   */
  not_started?: { at: string; url: string }[];
  /** On a `channel_introduction`: the line the card ends with, if it owes one. */
  notice?: string;
  /**
   * On a `channel_introduction` that carries the agent's publish notice, in
   * the channel its team named: what the card's publish part says, which the
   * card draws above and below the agent's words and tasks.
   */
  publish?: {
    agent_name: string;
    agent_summary: string | null;
    /** The agent's app hears an emoji put on a message. */
    emoji?: true;
    publisher_name: string | null;
    team_name: string;
  };
  /** On a run's first `routine_notice` line: the routine its [Pause] names. */
  routine_id?: string;
  /** On a `listen_change`: the binding its [Undo] names. */
  binding_id?: string;
  /** On the `failure_notice` line of a wait just armed: the wait its [Turn off] names. */
  wait_id?: WaitId;
  /** The line ends in a link to its row's session. */
  opens_session?: true;
  /**
   * On a line of a thread its row names no session of: the work it tells of,
   * which goes on elsewhere. An emergency stop there ends the line.
   */
  work_session_id?: string;
  /**
   * On an `agent_admin_dm` about a channel's agent account: the agent whose
   * channel settings its link opens.
   */
  channels_agent_id?: string;
  /**
   * On the `routine_notice` line of a look-around that paused itself for runs
   * ignored, or of a routine asked about in words: what [Turn back on] names.
   */
  resume_routine_id?: string;
  /** On the `routine_notice` line of a look back: the one its [Stop] names. */
  stop_follow_up_id?: string;
  /** On the line under a run that left work undone: the run its button names. */
  continue_run_id?: string;
  /** On a digest: every run it tells of or counts, checked before it goes. */
  run_ids?: string[];
  /**
   * On a `finish_dm`: the channel its work was asked in, and the session it
   * went on in, if any, whose thread there is checked again before it goes.
   */
  finished?: { channel_id: string; session_id?: string };
  /** On a `file_post`: Slack's ids of the files it holds unseen, and their names. */
  files?: { id: string; title: string }[];
  /**
   * On an `approval_dm`: whether its person was told as the requester or as
   * one of the agent's managers, which is checked again before it goes.
   */
  approver_as?: "requester" | "agent_admin";
  /**
   * On an `agent_admin_dm`: the session it tells of, which its link opens. The
   * row's own `sessionId` stays null so an image from before the kind, which
   * closes a row with a session and no link in a thread, leaves it pending.
   */
  session_id?: string;
  /**
   * On an `agent_admin_dm` that tells someone what an owner answered about an
   * address they asked for: the session they asked from, which they have to see
   * as it goes. Absent for one who has to manage the agent instead.
   */
  asked_in_session_id?: string;
  /**
   * On an `approval_dm` or `agent_admin_dm` about work of private channels: the
   * sender asks Slack before it goes and sends only to a member of every one.
   * Without it, no such message about work of a private channel goes.
   */
  member_of?: {
    user_id: string;
    channels: { agent_id: string; channel_id: string }[];
  };
  /**
   * On a thread's line or a direct message calling people to a request: once
   * the request takes no answer any more, the line goes and the message says so.
   */
  called?: true;
  /**
   * On a thread's line about a request that never got to its thread: those it
   * was for were turned to in direct messages.
   */
  moved_to_dm?: true;
  /** On such a line: who it calls (`approvalCallReach`), read as it is sent. */
  calls?: SurfaceApprovalCalls;
  /**
   * On such a direct message: the channel of the work, which it opens with
   * while Slack says the channel is public.
   */
  called_in?: string;
};

export type SurfaceApprovalCalls = {
  people: {
    user_id: string;
    slack_user_id: string;
    name: string;
    as: "requester" | "agent_admin";
    /** The direct message that calls them where the thread does not. */
    dm: {
      tells: SlackNoticeName;
      text: string;
      person_notice?: SurfacePersonNotice;
      locale: UserLocale;
    };
  }[];
  /** The private channels the work is kept to; empty for none. */
  kept_to: { agent_id: string; channel_id: string }[];
};

/** A row as it is read; `SurfaceOutboxEntry` is one to write. */
export type SurfaceOutboxRow = {
  workspaceId: string;
  agentId: string;
  appId: string;
  installationId: string;
  kind: SurfaceOutboxKind;
  channelId: string;
  threadTs: string;
  /** The ephemeral's reader; set exactly for `notice`. */
  surfaceUserId: string | null;
  /**
   * The link whose thread the row reports to, fixed when it is enqueued;
   * null for a row outside a linked thread.
   */
  sessionLinkId: string | null;
  /** The session the console link opens; null for a refusal. */
  sessionId: string | null;
  body: SurfaceOutboxBody;
  /** The same key twice enqueues once. */
  dedupeKey: string;
  /**
   * The sources of the turn the row answers or tells of, as that turn holds
   * them; absent or null for none, and for a row of no one turn.
   */
  sources?: StoredSourceSet | null;
  /**
   * That turn's public id. An overflowed set is judged by the direct sources
   * of it and the turns before it, not of turns that came later.
   */
  sourcesTurn?: number | null;
  /** The web input an `input_mirror` row shows; absent or null otherwise. */
  inputId?: ConversationInputId | null;
  /** An `input_mirror` row's value, in its post's metadata: Slack's echo names it. */
  correlationId?: SlackMirrorCorrelationId | null;
  /**
   * A row bound for this web input's mirror thread. Until the mirror's post
   * is known the row is held, unsent, and its `channelId` and `threadTs`
   * are placeholders; the post's settle writes the thread in and frees it.
   * A row enqueued once the thread is known goes there at once.
   */
  heldForInputId?: ConversationInputId | null;
  /**
   * The message a `progress` or `handoff_line` row updates; set on those alone.
   * One key is one message of the installation, named after what it reports.
   */
  progressKey?: string | null;
  /**
   * The conversation turn a `conversation_reply` row answers, or a
   * `task_proposal` row's proposal was made in; set on those alone.
   */
  conversationTurnId?: ConversationTurnId | null;
  /** How long after it is written it may go; absent for at once. */
  dueInMs?: number;
  /** Written `failed` with `row_error`: putting its words in threw too long. */
  givenUp?: true;
};

export type SurfaceOutboxFence = { id: string; claimToken: string };

/**
 * The conversation a row speaks in, as the server reads it: a channel's team
 * and channel, or a DM's team (its D… channel is not kept on the
 * conversation).
 */
export type SurfaceConversationScope = {
  kind: ConversationKind;
  teamId: string;
  channelId: string | null;
};

export type SurfaceOutboxClaim = SurfaceOutboxRow &
  SurfaceOutboxFence & {
    /** Null or absent for a session told of its own channel alone. */
    told?: SurfaceToldPlace | null;
    /**
     * Attempts so far, this one included. A claim whose lease lapses before
     * beginSend or settle does not count.
     */
    attempts: number;
    /** How long every try has ended on the row's own error; null if the last did not. */
    rowErrorForMs?: number | null;
    /** How long ago the row was queued. */
    queuedForMs?: number;
    /** On a `conversation_reply`: whether a person called for it and waits. */
    personAsked?: boolean;
    /**
     * The parent conversation of the row's session, read at claim: the only
     * Slack channel the text may link to or name. Null or absent for a row
     * with no session, or a session with no parent conversation.
     */
    conversationScope?: SurfaceConversationScope | null;
  };

/**
 * Who a row goes out as: the agent's name and, for a task (a session with a
 * Slack link), that session's title, null while it has none.
 */
export type SurfaceOutboxPostedAs = {
  agentName: string;
  taskTitle: string | null;
};

/**
 * The AI line a post of an agent whose conversation rollout is `on` ends with.
 * `requestedBy`: the Werft name of whoever sent the turn the row answers or
 * asks about; null for a row of no such turn, or a name nobody can read.
 * `askedAbove`: that person's own post opened the row's thread, so a line short
 * of room may leave the name out. `channelsRead`: the line above it, of an
 * answer made from other channels.
 */
export type SurfaceAiLabel = {
  requestedBy: string | null;
  askedAbove?: true;
  /** They asked by this emoji on a message, not in words. */
  emoji?: SlackEmojiAsk;
  channelsRead?: AnswerChannelsRead;
};

/**
 * What beginSend read for a row about to go. `progress`, on a `progress`
 * row: the ts of the post its update edits, null when it posts, and whether
 * the message was already put up again once. `aiLabel`: absent while the
 * rollout is `off` or `shadow`. `text`: what goes out in place of the row's
 * own, whose words no longer hold. `alsoInTalk`: the DM shows it once as well.
 */
export type SurfaceOutboxBegun = SurfaceOutboxPostedAs & {
  text?: string;
  alsoInTalk?: true;
  progress?: { ts: string | null; reposted: boolean };
  aiLabel?: SurfaceAiLabel;
};

/** A row the lease ran out on mid-send, now `uncertain`. */
export type SurfaceOutboxLost = SurfaceOutboxRow & { id: string };

/**
 * Where a linked session's turns answer: the link's thread. `locale`: that
 * of whoever started the session, whom the thread is in their language for.
 */
export type SurfaceLinkedTurnTarget = {
  locale: UserLocale | null;
  sessionLinkId: string;
  sessionId: string;
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  channelId: string;
  threadTs: string;
};

/** An ended turn of a live linked session that has no outbox row yet. */
export type SurfaceUnansweredTurn = SurfaceLinkedTurnTarget &
  SurfaceTurnNotes & {
    /** The public turn id, 1-based within the session. */
    turnId: number;
    /** The turn's sources, which its reply or failure notice carries on. */
    sources: StoredSourceSet | null;
    state: "completed" | "failed";
    /** The Slack account linked to whoever asked for the turn, if any. */
    requesterSlackUserId: string | null;
    /**
     * A wait woke the turn and it armed none after it: its reply is the result
     * the person who asked waited for, and calls them.
     */
    endsWait?: boolean;
    /** Why a failed turn ended (`no_capacity`); null or absent when unsaid. */
    terminalReason?: string | null;
    /** The session is paused: a resume that found no room went back to it. */
    sessionPaused?: boolean;
    /** Outcome unknown, no checkpoint: the thread's next message starts over. */
    startFreshOffered?: boolean;
    /** Of the first answer after a session started over; else null or absent. */
    startedOver?: { outsideUnknown: boolean } | null;
    /**
     * When the save the session went on from was made, of the first answer
     * after it whose people were not told as it was cut off; else absent.
     */
    wentOnFrom?: Date;
    /**
     * Of the first answer after an emergency stop cut the session off before
     * its work was saved: the save it went on from, or null for a new start.
     */
    stoppedUnsaved?: { savedAt: Date | null };
    /**
     * Of a turn whose worker went away: `again`, its input runs again by
     * itself, so its notice says that in place of [Continue]; `gave_up`, the
     * turn was the last such run, so its notice says the runs did not get it
     * going. Null or absent for any other turn.
     */
    cutTurnRetry?: "again" | "gave_up" | null;
    /**
     * The routine a cut-off turn ran for, when it is not known to be a
     * member's: its notice says so to whoever may go on from it. `name` is as
     * a person wrote it, null when the routine is not found.
     */
    outsideRoutine?: { name: string | null; by: "guest" | "unconfirmed" };
    /** Of a cut-off turn a person goes on from: it may have done something
     * outside. */
    reachedOutside?: true;
    /**
     * A failed turn a budget account refused (recordBudgetAccountRefusal):
     * its notice says so in place of "try again". `first`: the session's first
     * refusal while the limit holds (no told refusal on an earlier turn since
     * the last completed one, in the same budget month), told in the thread; a
     * later one goes only to the person who asked, except in a direct message.
     * `reserveCost`: the call's reserved cost (a decimal string) when only that
     * reserve took the account over its line; null when it spent to the line,
     * or an older image kept the refusal. `timeZone`: the budget time zone its
     * month lifts in; absent when an older image kept it, which lifts in UTC.
     * `liftsOn`: the day it lifts on there, absent likewise. `zero`: the agent
     * has no budget at all, told each time to the person who asked alone,
     * except in a direct message. `held`: other calls held what the call
     * needed, `reserveCost` being its own.
     * Null or absent otherwise.
     */
    budgetRefusal?: {
      owner: BudgetOwnerKind;
      first: boolean;
      reserveCost?: string | null;
      timeZone?: string | null;
      liftsOn?: string | null;
      zero?: true;
      held?: true;
    } | null;
    /**
     * What the person who asked is to the agent, read when `budgetRefusal`;
     * null for a guest, for someone who left, and in a channel shared with
     * another organization.
     */
    budgetZeroReader?: BudgetZeroReader | null;
    /**
     * Whether the thread may be told that too little of the budget is left:
     * only the workspace reads it, and no guest asked. Absent is no.
     */
    budgetTellable?: boolean;
    /**
     * Which of the session's own limits refused a call of the turn, as
     * recordSessionLimitRefusal kept it on the turn; null or absent when none
     * did, or the turn completed.
     */
    sessionLimit?: SessionRefusedLimit | null;
    /**
     * The final attempt's top-level assistant and tool_use event payloads,
     * in order; empty unless the turn completed.
     */
    events: { type: string; payload: unknown }[];
  };

/**
 * What an engine said on its own after a turn of a live linked session
 * ended (its events marked `after_turn`), up to one `result` that ends it,
 * with no follow-up row in the link's thread yet. Found only once the
 * turn's own reply or failure notice is in and past its sends, so the
 * follow-up never goes ahead of it; or once the work went on past a turn
 * whose thread hears only of its work's ends, which gets no reply.
 */
export type SurfaceAfterTurnReply = SurfaceLinkedTurnTarget & {
  /** The public turn id, 1-based within the session. */
  turnId: number;
  /** The turn's sources, which the follow-up carries on as its reply does. */
  sources: StoredSourceSet | null;
  /** The Slack account linked to whoever asked for the turn, if any. */
  requesterSlackUserId: string | null;
  /** The ending result's sequence in its attempt: one follow-up each. */
  resultSequence: number;
  /** The ending result's event id: where the next page starts. */
  resultId: string;
  /** No work is left, some is, it ended with no word, or was stopped first. */
  telling: "ended" | "running" | "last" | "stopped";
  /**
   * The top-level assistant and tool_use payloads up to this result, in order;
   * of work stopped, those up to each earlier one not told yet before them.
   */
  said: { type: string; payload: unknown }[][];
};

/**
 * A channel the agent now reads every message of (`stillListened`): its
 * switch is raised, the binding is `ready`,
 * `on`, listening `free`, not shared with another organization, and the bot
 * is in it. `noticeVersion`: the latest version that asked to tell channels anew, so
 * a version that only rewords it is told nothing new. `attempt`: how many
 * rows the channel took for it before, all failed unsent.
 */
export type SurfaceChannelNoticeTarget = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  teamId: string;
  channelId: string;
  noticeVersion: SlackNoticeVersion;
  attempt: number;
};

/**
 * The line of its monthly budget an agent stands at, which its home channel
 * has not been told of (`slackBudgetNoticeDedupeKey`). `short`: its work
 * stopped before the line. `locale`: the language of the agent's active
 * release, null for none.
 */
export type SurfaceBudgetNoticeTarget = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  channelId: string;
  accountId: string;
  line: AgentBudgetAlertLine;
  short: boolean;
  locale: UserLocale | null;
};

/**
 * A request a person made in Slack that has not started a while after it
 * could: its thread hears of it once.
 */
export type SurfaceLateStart = SurfaceLinkedTurnTarget & {
  /** The line's key, one per thread and request: `start_late:<link>:<turn>`. */
  lineKey: string;
};

/**
 * What a link that hears only of its work's ends (`notify_only`,
 * `progress`) owes beside its turns' replies and failures: `started`, a
 * `notify_only` thread's one start line; `needs_input`, a request a person
 * can answer that no card shows (the link posts none), numbered by the
 * lowest turn waiting; `recovery`, the session waiting on a recovery
 * decision, numbered by its last turn. Each is said once.
 */
export type SurfaceWorkReportDue = SurfaceLinkedTurnTarget & {
  /** `unanswered`: the thread's next message starts the session over. */
  report: "started" | "needs_input" | "recovery" | "unanswered";
  /** Null for `started`. */
  turnId: number | null;
  /** For `needs_input`, the requests that turn has asked; else null. */
  round: number | null;
  /** Whoever started the work, to be called on a person needed. */
  requesterSlackUserId: string | null;
};

/**
 * A turn of a live linked session asked from the web or the API that the
 * thread has not been shown yet.
 */
export type SurfaceUnpostedInstruction = SurfaceLinkedTurnTarget & {
  turnId: number;
  sources: StoredSourceSet | null;
  channel: "web" | "api";
  message: string;
  /** Who sent it; null for an API key no person created. */
  senderName: string | null;
  /** The Slack account linked to the sender, if any. */
  senderSlackUserId: string | null;
};

/**
 * A web input still owed its Slack mirror, and where the mirror goes.
 * `known`: its topic's thread, or, for a topic Slack has not placed
 * (`threadTs` ""), the top of its channel, or of the person's DM a placed
 * topic of theirs names. `open_dm`: a DM no topic has placed yet, which the
 * app may open with `dmUserId` (`im:write`). `web_only`: a DM input that
 * stays on the web, since the DM is turned off or the app may not open it.
 */
export type UnmirroredWebInput = {
  inputId: ConversationInputId;
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  body: string;
  senderName: string | null;
  /** The sender's Slack account in the installation's team, if linked. */
  senderSlackUserId: string | null;
  locale: UserLocale | null;
} & (
  | { place: "known"; channelId: string; threadTs: string }
  | { place: "open_dm"; dmUserId: string }
  | { place: "web_only"; reason: "dm_off" | "no_dm_scope" }
);

/**
 * Which card a pressed message is said to be: a permission or question
 * card by its request, a turn's notice by the turn's public id.
 */
export type SurfacePostedCardKey =
  | { kind: "prompt"; requestId: string }
  | { kind: "turn"; turnId: number };

/** Where a session's progress message is: its link, the agent and the thread. */
export type SurfaceProgressLink = {
  id: string;
  agentId: string;
  channelId: string;
  threadId: string;
};

export type SurfaceOutboxSettle =
  | { status: "sent"; slackTs: string }
  /** `retryInMs`: the wait Slack asked for, kept for a progress message's next update. */
  | { status: "failed"; errorCode: string; retryInMs?: number }
  | { status: "uncertain"; errorCode: string }
  | { status: "pending"; retryInMs: number; errorCode: string };

/**
 * What a posted card shows: its buttons (`open`, and the three words an
 * earlier version wrote for a push's), or how it ended (`done` for a turn's
 * notice from before the cards, and for a push's).
 */
export type SurfaceCardRendered =
  | CardChoice
  // A wait's line while an emergency stop holds the wait: it may open again.
  | "waitStopped"
  // The same while it goes with a person's next words.
  | "waitForWords"
  | "allowed"
  | "allowedSession"
  | "denied"
  | "answered"
  | "expired"
  | "waitEnded"
  | "besideDenied"
  | "closed"
  | "stopped"
  | "workspaceStopped"
  | "done"
  | "started"
  // A routine draft's card whose routine ended with its deleted agent.
  | "ended"
  // A notice that stood until its thing ended (`STANDING_RULES`): how, over
  // its words, which stay.
  | Exclude<StandingMark, "up">
  // One still up whose row came to say something else: the notice it shows.
  | `said:${SlackNoticeName | ""}`
  // A channel introduction's card: each task's state in its order, so the
  // card drawn when the second task started is not the one the first drew.
  | `items:${string}`
  // A routine's card: which of what it has shown.
  | `card:${number}:${"open" | "done"}`
  // A reply's line of whom the work waits for, or that it names nobody.
  | `foot:${string}`;

/** A task proposal's post as its redraw reads it. */
export type SurfaceCardProposal = {
  state: TaskProposalState;
  /** Its task's session, once it opened. */
  sessionId: string | null;
  /** Its starter's linked Slack account in the post's team, if any. */
  starterSlackUserId: string | null;
  /** The post its task works under, when that is not the card's thread. */
  startPostTs?: string | undefined;
  /** The routine it turned on ended, its agent deleted. */
  agentDeleted?: true;
};

/** One task a channel introduction's card offers, as its redraw reads it. */
export type SurfaceCardIntroductionItem = SurfaceCardProposal & {
  proposalId: string;
};

export type SurfaceCardFence = { id: string; claimToken: string };

export type SurfaceCardClaim = SurfaceCardFence & {
  workspaceId: string;
  appId: string;
  sessionId: string | null;
  channelId: string;
  /** Whose channel it is; without it, who reads the card is not known. */
  install?: { agentId: string; installationId: string };
  threadTs?: string;
  messageTs: string;
  dedupeKey: string;
  body: SurfaceOutboxBody;
  rendered: SurfaceCardRendered | null;
  uncertainRev: number;
  /** An edit of unknown outcome is on record: it sends regardless. */
  uncertain: boolean;
  /** Taken over from a writer whose lease ran out: it sends regardless. */
  inherited: boolean;
  /** The line the redrawn card ends with, read at claim; see `SurfaceOutboxBegun`. */
  aiLabel?: SurfaceAiLabel;
  /** Failures so far, rate limits not counted. */
  attempts: number;
  kind: SurfaceOutboxKind;
  /** Whose direct message a `by_dm` row went to, its `channelId` the thread's. */
  surfaceUserId: SurfaceOutboxRow["surfaceUserId"];
  /** The session's parent conversation, as the outbox claim reads it. */
  conversationScope?: SurfaceConversationScope | null;
  /**
   * The thread is its session's no longer, or its channel's calls are turned
   * off: once its request ends, the card says so and neither what was asked
   * nor the answer.
   */
  detached?: boolean;
  /** As on `SurfaceOutboxClaim`: held, the card is drawn as a detached one's. */
  told?: SurfaceToldPlace | null;
};

/** A card still waiting on its request. */
type CardChoice =
  | "open"
  | "reject_only"
  | "open_requester_left"
  | "reject_only_requester_left";

/**
 * The `slack` role's redraws of posted cards. Every write after `claim` is
 * fenced by its token except `uncertain`, which must land even when the lease
 * is lost.
 */
export interface SurfaceCardSettleStore {
  /**
   * Marks `due` the sent cards whose request moved on from what they show:
   * answered or closed (web, expiry, session close), a push closed, a
   * turn's notice whose turn waits no more, a task proposal that expired, a
   * wait's line whose wait ended, any notice whose thing ended
   * (`STANDING_RULES`) or whose row says something else than its post; and the
   * replies whose line names a wait that changed. Returns how many.
   */
  markDue(): Promise<number>;
  /** Marks one card `due` (its press), unless abandoned. */
  markDueAt(card: { channelId: string; messageTs: string }): Promise<boolean>;
  /**
   * Marks `due` the push, tool permission and question cards still showing
   * a choice in one channel of an install, whose requester may have joined
   * or left it; one being drawn
   * now is drawn again `windowMs` later. Returns how many.
   */
  markChoiceCardsDueIn(input: {
    installationId: string;
    channelId: string;
    windowMs: number;
  }): Promise<number>;
  /** Edits that outlived the lease and its grace become uncertain. */
  expireInflight(input: { graceMs: number; windowMs: number }): Promise<number>;
  /**
   * `due` cards, and ones whose uncertain window passed, with no lease left
   * (after its grace) and no `settle_next_at` ahead; `only` narrows to one.
   */
  claim(input: {
    limit: number;
    leaseMs: number;
    graceMs: number;
    only?: { channelId: string; messageTs: string };
  }): Promise<SurfaceCardClaim[]>;
  /** The card's request as stored now; null when it is gone. */
  card(claim: SurfaceCardClaim): Promise<SurfacePromptCard | null>;
  /** True while the card is a turn's notice whose turn still waits. */
  turnWaits(claim: SurfaceCardClaim): Promise<boolean>;
  /** What became of the thing a notice is about, read as it is drawn. */
  standing(claim: SurfaceCardClaim): Promise<SurfaceCardStanding>;
  /**
   * The proposal a `task_proposal` or `routine_proposal` card names; null
   * for any other card, or a proposal that is gone.
   */
  proposal(claim: SurfaceCardClaim): Promise<SurfaceCardProposal | null>;
  /** The tasks a `channel_introduction` card offers, in its order; none for any other card. */
  introduction(claim: SurfaceCardClaim): Promise<SurfaceCardIntroductionItem[]>;
  /** The wait a line with a [Turn off] names; null when it is gone, or for any other card. */
  wait(claim: SurfaceCardClaim): Promise<SurfaceCardWait | null>;
  /** The edit's start, or null when the lease is lost or nearly over. */
  beginSend(
    fence: SurfaceCardFence,
    minLeaseLeftMs: number,
  ): Promise<Date | null>;
  /**
   * An edit that succeeded. An end state settles the row; the uncertainty
   * clears only as in the thread status writer.
   */
  finish(
    fence: SurfaceCardFence,
    sent: {
      rendered: SurfaceCardRendered;
      uncertainRev: number;
      windowMs: number;
    },
  ): Promise<boolean>;
  /** Shows what it showed already: release the row as drawn. */
  skip(fence: SurfaceCardFence): Promise<boolean>;
  /** An edit whose outcome is unknown; lands without the lease. */
  uncertain(
    fence: SurfaceCardFence,
    startedAt: Date,
    windowMs: number,
  ): Promise<void>;
  /** Try again no sooner than `retryInMs`; `failed` counts an attempt. */
  defer(
    fence: SurfaceCardFence,
    /** A null `error` keeps the one recorded before. */
    input: { retryInMs: number; failed: boolean; error: string | null },
  ): Promise<boolean>;
  /** Slack takes no more edits of it. */
  abandon(fence: SurfaceCardFence, error: string): Promise<boolean>;
}

export interface SurfaceOutboxStore {
  /** Absent in stores without the thread status table. */
  threadStatus?: SurfaceThreadStatusStore;
  /** What the line under row `id` says now; null for a row with none. */
  postFoot?(id: string): Promise<SurfacePostFoot | null>;
  /** Absent in stores without the card settle columns. */
  cards?: SurfaceCardSettleStore;
  /**
   * `duplicate`: a row with its key is there, or the conversation turn it is
   * of was deleted; nothing is written.
   * `link_closed`: the entry's link is closed, and the entry is not the
   * notice that one of that link's own rows went uncertain.
   * `whileHome`: insert only while that binding is the agent's live home
   * and that release is active, checked under share locks so a home move
   * or an activation committing meanwhile is waited for, not missed.
   */
  enqueue(
    entry: SurfaceOutboxEntry,
    whileHome?: { bindingId: string; releaseId: string },
  ): Promise<"enqueued" | "duplicate" | "not_home" | "link_closed">;
  /**
   * The language of the user that Slack account is linked to, if any; with
   * `agentId`, for a reader with none, the one the agent's active release
   * fixes, if it fixes one.
   */
  readerLocale(reader: {
    workspaceId: string;
    teamId: string;
    surfaceUserId: string;
    agentId?: string;
  }): Promise<UserLocale | null>;
  /**
   * Moves each live link's mark past the turns that need nothing more: those
   * with their outbox row, interrupted or cancelled, or ended before the
   * link. A turn still running or waiting stops it. Returns links moved.
   */
  advanceAnswered(): Promise<number>;
  /**
   * Closes, oldest first and at most `limit`, the open links of closed
   * sessions that are owed nothing more (their last report is in), revoked
   * ones aside: `completed` after the owner's close, else `abandoned`.
   * `ended_by_person`: only of those a person ended. Returns links closed.
   */
  closeFinishedLinks(
    limit: number,
    which?: "all" | "ended_by_person",
  ): Promise<number>;
  /**
   * Linked turns past the link's mark, asked from the web or the API after
   * the link, with no `instruction` row yet; neither cancelled nor
   * interrupted.
   */
  unpostedInstructions(limit: number): Promise<SurfaceUnpostedInstruction[]>;
  /**
   * Web inputs owed a Slack mirror with no `input_mirror` row yet, oldest
   * first. A topic Slack has not placed has only its earliest such input
   * mirrored: that post places it, and the rest go into its thread after.
   */
  unmirroredInputs(limit: number): Promise<UnmirroredWebInput[]>;
  /**
   * The input stays on the web: an input still `pending` with no post and
   * no mirror row becomes `not_target`, and the rows held for its thread
   * close. False when it was no longer such an input.
   */
  dropInputMirror(inputId: ConversationInputId): Promise<boolean>;
  /**
   * Closes, unsent, the rows held for a web input's thread longer than
   * `holdMs` (`failed`, `input_unplaced`); an input still unplaced is
   * marked `unconfirmed`. No new thread is opened for them. So is a web
   * input received longer than `holdMs` ago that no mirror row was enqueued
   * for: Slack is asked nothing more for it.
   */
  closeOverdueHeld(holdMs: number): Promise<number>;
  /**
   * A post of this app Slack sent back whose message metadata names a
   * mirror's correlation id: when exactly one `uncertain` mirror of that
   * app and channel has it, that row is `sent` with the post's ts, its
   * input takes the post as its alias and the rows held for it go. No
   * candidate, or more than one, links nothing. Text is never compared.
   */
  matchMirrorEcho(echo: {
    workspaceId: string;
    slackAppId: string;
    correlationId: SlackMirrorCorrelationId;
    channelId: string;
    ts: string;
  }): Promise<"linked" | "no_candidate" | "ambiguous">;
  /**
   * Linked turns past the link's mark that ended without their outbox
   * row. A turn that owes an `instruction` row waits for it,
   * so the answer never goes ahead of what it answers.
   */
  unansweredTurns(limit: number): Promise<SurfaceUnansweredTurn[]>;
  /**
   * What engines said after their turns ended, in threads that still hear
   * of turns, that has no follow-up row (`slackAfterTurnDedupeKey`), oldest
   * first; with `after` (a `resultId`), only those past it, so a page of
   * answers with nothing to say is passed. News on the way is not among them.
   */
  afterTurnReplies(
    limit: number,
    after?: string,
  ): Promise<SurfaceAfterTurnReply[]>;
  /**
   * The late starts live threads were not told of, but in one keeping a
   * progress message, which says so itself; and those told of that are over.
   */
  lateStarts?(limit: number): Promise<SurfaceLateStart[]>;
  /**
   * Live primary links that keep a progress message (`report_mode`
   * progress) and have a thread, whose message is owed an update: its
   * session has an unfinished turn or its message is up, and what it should
   * show differs from its last update. A worker counts as waiting for room
   * past `waitedMs`.
   */
  progressDue?(limit: number, waitedMs: number): Promise<SurfaceProgressDue[]>;
  /**
   * Live links that hear only of their work's ends and owe a line beside
   * their turns' replies (SurfaceWorkReportDue), not yet in.
   */
  workReportsDue?(limit: number): Promise<SurfaceWorkReportDue[]>;
  /**
   * Channels the agent reads every message of that have not been told so
   * under the current notice (`slackChannelNoticeDedupeKey`).
   */
  unnoticedChannels?(limit: number): Promise<SurfaceChannelNoticeTarget[]>;
  /** Budget lines agents stand at whose home channel was not told yet. */
  untoldBudgetAlerts?(limit: number): Promise<SurfaceBudgetNoticeTarget[]>;
  /**
   * The card posted as that message for that request, or null when no
   * `input_notice` row of the session sent it.
   */
  promptCard(input: {
    sessionId: string;
    requestId: string;
    channelId: string;
    messageTs: string;
  }): Promise<SurfacePromptCard | null>;
  /**
   * The link whose thread keeps the session's progress message (a primary
   * link with a thread), open or closed but not revoked; null when it has
   * none.
   */
  progressLink(sessionId: string): Promise<SurfaceProgressLink | null>;
  /**
   * The link of the card a row of the session sent as that message (its
   * channel and ts) for that key, a mirror link's when the card went out on
   * one; "earlier" when a row of that key in that channel cannot be tied
   * to the message (posted by an earlier version without its link, or with
   * no ts recorded); null when no row did, or its link is revoked.
   */
  postedCard(input: {
    sessionId: string;
    /** The pressing app's agent: an "earlier" row is only ever its own. */
    agentId: string;
    channelId: string;
    messageTs: string;
    card: SurfacePostedCardKey;
  }): Promise<SurfaceProgressLink | "earlier" | null>;
  /** Requests of live linked sessions without their `input_notice` row. */
  unpromptedRequests(limit: number): Promise<SurfacePendingPrompt[]>;
  /**
   * Requests of sessions attached to a thread for their requester alone
   * (ThreadPersonalSession) without their `notice` row to that requester;
   * none of a requester with no Slack account linked to the thread's team.
   */
  unpromptedOwnerRequests(limit: number): Promise<SurfaceOwnerPrompt[]>;
  /** Moves `sending` rows whose lease ran out to `uncertain`. */
  expireSending(): Promise<SurfaceOutboxLost[]>;
  /**
   * Fails `pending` rows with nowhere left to go: a revoked installation, or
   * a link revoked, muted or turned to summary since the row was enqueued.
   * `late`: an answer given after its turn over a day ago, sent for or not.
   */
  closeUnaddressed(): Promise<
    (Pick<SurfaceOutboxLost, "id" | "kind" | "channelId"> & {
      late?: "tried" | "untried";
    })[]
  >;
  /** `uncertain` replies whose thread has not been told so yet. */
  untoldUncertain(limit: number): Promise<SurfaceOutboxLost[]>;
  /**
   * Due `pending` rows under a lease from the database clock. They stay
   * `pending` until beginSend, so a crash before the send is claimed again.
   */
  claim(input: {
    limit: number;
    leaseMs: number;
  }): Promise<SurfaceOutboxClaim[]>;
  /**
   * `sending` from here on: a lease that runs out now leaves it `uncertain`.
   * `voided_by_delete`: a source of the row was deleted in Slack, and the
   * row is settled so; nothing may go out. Begun, who the row goes out as
   * when the store reads it, under the same locks: a title whose message
   * Slack deleted is never sent; `true` when it reads none.
   * `rate_limited`: a rate limit a send of another row ran into covers this
   * one; it is released, unsent and uncounted, until the limit ends.
   */
  beginSend(
    fence: SurfaceOutboxFence,
  ): Promise<
    boolean | "voided_by_delete" | "rate_limited" | SurfaceOutboxBegun
  >;
  /** False when the lease was lost: the row is someone else's now. */
  /**
   * False when the lease was lost. A sent `input_mirror` row gives its input
   * the post as its Slack alias in the same transaction, and its topic too
   * when the topic had none; `topic_alias_taken` when another topic already
   * holds that thread (a reply taken before this), which is left as it is.
   */
  settle(
    fence: SurfaceOutboxFence,
    outcome: SurfaceOutboxSettle,
  ): Promise<boolean | "topic_alias_taken">;
}

// The outbox as each of its users sees it. A user depends on the narrow port
// it needs; only the store's implementation and the wiring name the whole.

/** Puts a message in the outbox, written in its reader's language. */
export type SurfaceOutboxWriter = Pick<
  SurfaceOutboxStore,
  "enqueue" | "readerLocale"
>;

/**
 * What a pass finds still to say: turns, requests, progress, notices; and a
 * web input it leaves on the web instead.
 */
export type SurfaceOutboxDue = Pick<
  SurfaceOutboxStore,
  | "dropInputMirror"
  | "unansweredTurns"
  | "afterTurnReplies"
  | "lateStarts"
  | "progressDue"
  | "workReportsDue"
  | "unnoticedChannels"
  | "untoldBudgetAlerts"
  | "unpostedInstructions"
  | "unmirroredInputs"
  | "unpromptedRequests"
  | "unpromptedOwnerRequests"
>;

/** A message's send from claim to settle, and the passes that close the rest. */
export type SurfaceOutboxDelivery = Pick<
  SurfaceOutboxStore,
  | "claim"
  | "beginSend"
  | "settle"
  | "expireSending"
  | "closeUnaddressed"
  | "untoldUncertain"
  | "advanceAnswered"
  | "closeFinishedLinks"
  | "closeOverdueHeld"
  | "threadStatus"
  | "postFoot"
>;

/** The cards a person answers on, and the label an agent's post carries. */
export type SurfaceOutboxCards = Pick<
  SurfaceOutboxStore,
  "cards" | "promptCard" | "progressLink" | "postedCard"
>;

/** A mirrored input's own post, seen coming back as an event. */
export type SurfaceMirrorEchoes = Pick<SurfaceOutboxStore, "matchMirrorEcho">;
