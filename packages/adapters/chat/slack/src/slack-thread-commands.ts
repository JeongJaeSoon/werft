import {
  type SessionDetail,
  type SessionId,
  type SlackNotice,
  type SlackNoticeMessage,
  type SlackNoticePart,
  slackUserKindOf,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type BoundReplyStore,
  type Caller,
  inboundHandling,
  isStopRequest,
  type JudgmentBufferStore,
  lifecycleStopOf,
  RETRYABLE_SESSION_CODES,
  type SessionLinkStore,
  type SessionRestartResult,
  type SessionRestartStore,
  type SessionService,
  SessionServiceError,
  type SessionStop,
  type SurfaceBindingLookup,
  type SurfaceInboundClaim,
  type SurfaceOutboxCards,
  type SurfaceOutboxEntry,
  type ThreadCommand,
  type ThreadConversationMutable,
  type ThreadConversationReadable,
  type ThreadHandoffsStoppable,
  threadCommandOf,
} from "@werft-ai/platform";
import {
  slackAiLabelSuffix,
  slackWerftCardLabel,
  withSlackAiLabel,
} from "./slack-ai-label.ts";
import type { SlackBotApi } from "./slack-config-api.ts";
import {
  authorizeSlackInput,
  continueRefusedFor,
  type SlackInput,
  slackCallerOf,
} from "./slack-decision.ts";
import { unescapeSlackText } from "./slack-entities.ts";
import { type HideAskDeps, slackHideAsker } from "./slack-hide-ask.ts";
import { type SlackInboxLogger, slackInboundLastTry } from "./slack-inbox.ts";
import { placeOf, withoutBotMention } from "./slack-mention.ts";
import type {
  SlackNoticeSink,
  SlackThreadNoticeRecord,
} from "./slack-notice-sink.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import { withoutFileNames } from "./slack-post-files.ts";
import { slackOwnershipLostNotice } from "./slack-prompts.ts";
import {
  closedNotice,
  noticeToReader,
  stoppedWorkNotice,
} from "./slack-stopped-work.ts";

/**
 * A person's `!` command alone, in a post put to the agent (a mention, or any
 * post in a DM); null for any other post and for a bot's.
 */
export function slackThreadCommand(
  event: { text: string; bot_id?: string | undefined },
  botUserId: string,
  putToAgent: boolean,
): ThreadCommand | null {
  if (event.bot_id !== undefined || !putToAgent) return null;
  return threadCommandOf(
    unescapeSlackText(withoutBotMention(event.text, botUserId)),
  );
}

/**
 * A command's key is its post: Slack sends a mention as two events and
 * retries them, and all of them are one run of the command.
 */
export function slackCommandKey(post: {
  teamId: string;
  channelId: string;
  ts: string;
}): string {
  return `slack-cmd:${post.teamId}:${post.channelId}:${post.ts}`;
}

// What the writer alone reads back. The list names a stop only where the
// agent's rollout is on, the one place a stop word is heard.
const ANSWER = (
  name: ThreadCommand["name"],
  rolloutOn: boolean,
): SlackNoticeMessage =>
  name === "unknown"
    ? "commandUnknown"
    : rolloutOn
      ? "commandHelpStop"
      : "commandHelp";

export type ThreadCommandDeps = HideAskDeps & {
  buffer: Pick<JudgmentBufferStore, "place">;
  bindings: Pick<
    SurfaceBindingLookup,
    "ensureDmBinding" | "findLiveSlackChannel"
  >;
  notices: SlackNoticeSink;
  sessions: Pick<SessionService, "getSession">;
  boundReplies: Pick<BoundReplyStore, "viewsOnly">;
  sessionLinks: Pick<SessionLinkStore, "statusOf" | "setMuted">;
  stops: Pick<SessionStop, "restart">;
  restarts: Pick<SessionRestartStore, "list">;
  threadConversations: ThreadConversationReadable &
    ThreadConversationMutable &
    ThreadHandoffsStoppable;
  logger: SlackInboxLogger;
};

/**
 * The lines of a status of work, in the order they are read: where it
 * stands, how its turn goes, then whether its thread is muted.
 */
export function slackWorkStatus(
  detail: Pick<
    SessionDetail,
    | "admission_state"
    | "pause_reason"
    | "stopped_before_answer"
    | "continues_from_save"
    | "pending_request_count"
    | "last_turn_cut_off"
    | "current_turn_id"
    | "queued_turn_count"
  >,
  facts: Awaited<ReturnType<SessionLinkStore["statusOf"]>>,
  now: Date,
): SlackNotice[] {
  const lines: SlackNotice[] = [];
  const admission = detail.admission_state;
  const { on } = facts;
  if (
    admission === "stopping" ||
    admission === "stopped" ||
    admission === "pausing" ||
    admission === "paused"
  ) {
    const pauseReason = detail.pause_reason ?? null;
    lines.push({ message: stoppedWorkNotice({ admission, pauseReason }) });
  } else if (detail.continues_from_save?.waits) {
    const time = new Date(detail.continues_from_save.saved_at);
    lines.push({ message: "statusWaitsAtSave", time });
  } else if (admission === "recovery_required") {
    lines.push({
      message: detail.stopped_before_answer
        ? "startFresh"
        : "needsPersonRecovery",
    });
  } else if (detail.pending_request_count > 0) {
    lines.push({
      message: "statusNeedsInput",
      count: detail.pending_request_count,
    });
  } else if (detail.last_turn_cut_off) {
    // A held turn is one no bare mention goes on from.
    lines.push({
      message: facts.lastInterrupted ? "statusHeld" : "statusCutOff",
    });
  } else if (on !== null) {
    const started = detail.current_turn_id === null ? null : on.startedAt;
    lines.push(
      started === null
        ? { message: "statusStarting" }
        : {
            message: "statusRunning",
            count: Math.max(
              1,
              Math.floor((now.getTime() - started.getTime()) / 60_000),
            ),
          },
    );
    if (on.run > 1) lines.push({ message: "statusRetrying", count: on.run });
    // The turn about to start is one of the queued, not one waiting.
    const waiting =
      detail.queued_turn_count - (detail.current_turn_id === null ? 1 : 0);
    if (waiting > 0) lines.push({ message: "statusQueued", count: waiting });
  } else if (facts.lastEndedAt !== null) {
    lines.push({ message: "statusIdle", time: facts.lastEndedAt });
  } else {
    lines.push({ message: "statusNothing" });
  }
  if (facts.muted) lines.push({ message: "statusMuted" });
  return lines;
}

/** A command's post, as `runThreadCommand` reads it. */
type CommandPost = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  slackAppId: string;
  teamId: string;
  claim: Pick<SurfaceInboundClaim, "appId" | "agentId" | "teamId" | "attempts">;
  user: SlackInput["user"];
  event: { user: string };
  channelId: string;
  threadTs: string;
  ts: string;
  dm: boolean;
  /** The thread's work: its link and session; null for none. */
  work: { linkId: string; sessionId: string } | null;
};

/**
 * The decision on a command about the thread's work, for `action` on it: the
 * caller it goes on as, or what its writer is told instead, `refused` for a
 * right they lack; nothing told for the app or the channel gone.
 */
async function decideOnWork(
  deps: ThreadCommandDeps,
  post: CommandPost,
  resource: SlackInput["resource"],
  action: "session.read" | "session.submit",
  refused: SlackNotice,
): Promise<{ caller: Caller } | { told: SlackNotice[] }> {
  const requestId = crypto.randomUUID();
  const decided = await authorizeSlackInput(deps, {
    event: {
      appId: post.claim.appId,
      teamId: post.claim.teamId,
      agentId: post.claim.agentId,
    },
    user: post.user,
    action,
    channel: { id: post.channelId, dm: post.dm },
    resource,
    requestId,
    connectUrl: deps.connectUrl,
  });
  if (decided.status === "dropped") return { told: [] };
  if (decided.decision.outcome === "deny") {
    if (decided.decision.reason_code === "error") {
      throw new Error("Slack command decision failed");
    }
    const told = decided.notice;
    if (told === null) return { told: [] };
    return { told: [told.message === "noRequestRight" ? refused : told] };
  }
  return { caller: slackCallerOf(decided, requestId) };
}

/** What a muted thread was not told of its turn: it runs again, or late. */
function hiddenLines(
  turn: Awaited<
    ReturnType<ThreadConversationReadable["conversationOf"]>
  >["turn"],
): SlackNotice[] {
  const lines: SlackNotice[] = [];
  if (turn?.retrying !== undefined) {
    lines.push({ message: "statusRetrying", count: turn.retrying });
  }
  if (turn?.state === "waiting" && turn.late) {
    lines.push({ message: "statusLate" });
  }
  return lines;
}

/**
 * `!status`: what its writer alone reads. Work is told only to whoever may
 * read its session, one the decision refuses told why instead; a thread with
 * no work, to anyone the agent hears. Empty: nothing to tell (the app or the
 * channel gone, or a refusal with no notice).
 */
async function statusOf(
  deps: ThreadCommandDeps,
  post: CommandPost,
): Promise<SlackNotice[]> {
  const { work } = post;
  if (work === null) {
    const { turn, muted } = await deps.threadConversations.conversationOf(
      threadOf(post),
    );
    const said: SlackNotice =
      turn === null
        ? { message: "statusNothing" }
        : turn.state === "answering"
          ? { message: "statusAnswering" }
          : { message: "statusWaitingTurn", count: turn.seconds };
    return muted
      ? [said, ...hiddenLines(turn), { message: "statusMuted" }]
      : [said];
  }
  const decided = await decideOnWork(
    deps,
    post,
    { kind: "session_link", id: work.linkId },
    "session.read",
    STATUS_NO_READ,
  );
  if ("told" in decided) return decided.told;
  const detail = await seenSession(deps, decided.caller, work.sessionId);
  if (detail === null) return [STATUS_NO_READ];
  const facts = await deps.sessionLinks.statusOf({
    id: work.linkId,
    sessionId: work.sessionId,
  });
  const [stands, ...rest] = slackWorkStatus(detail, facts, new Date());
  if (stands === undefined) return [];
  const first = await noticeToReader(
    deps,
    decided.caller,
    work.sessionId,
    stands,
  );
  if (facts.muted) {
    // A mention answered beside the work, its lines muted with the thread.
    const { turn } = await deps.threadConversations.conversationOf(
      threadOf(post),
    );
    rest.push(...hiddenLines(turn));
  }
  // "" with no console: no link.
  const linkUrl = sessionUrl(
    deps.connectUrl === "" ? null : new URL(deps.connectUrl).origin,
    work.sessionId,
  );
  return [
    { ...first, ...(linkUrl === undefined ? {} : { link_url: linkUrl }) },
    ...rest,
  ];
}

const STATUS_NO_READ: SlackNotice = { message: "statusNoRead" };

/**
 * The session as `caller` reads it; null for one not shared with them, which
 * the decision on its thread's link cannot tell.
 */
const seenSession = (
  deps: Pick<ThreadCommandDeps, "sessions">,
  caller: Caller,
  sessionId: string,
): Promise<SessionDetail | null> =>
  deps.sessions.getSession(caller, sessionId).catch((error: unknown) => {
    if (
      !(error instanceof SessionServiceError) ||
      RETRYABLE_SESSION_CODES.has(error.code)
    ) {
      throw error;
    }
    return null;
  });

/** What a line in the post's thread is said with. */
type ThreadPost = Pick<
  CommandPost,
  | "workspaceId"
  | "agentId"
  | "installationId"
  | "slackAppId"
  | "teamId"
  | "event"
  | "channelId"
  | "threadTs"
  | "ts"
  | "dm"
>;

const threadOf = (post: ThreadPost) => ({
  workspaceId: post.workspaceId,
  agentId: post.agentId,
  teamId: post.teamId,
  channelId: post.channelId,
  threadTs: post.threadTs,
  dm: post.dm,
});

type SaidInThread = Pick<
  SlackThreadNoticeRecord,
  "notice" | "more" | "restarted"
>;

/** The line of the thread that says what a command did there, once per post. */
const threadLineOf = (
  post: ThreadPost,
  said: SaidInThread,
): SlackThreadNoticeRecord => ({
  // No link: a muted link's row would not go, this line included.
  workspaceId: post.workspaceId,
  agentId: post.agentId,
  installationId: post.installationId,
  slackAppId: post.slackAppId,
  teamId: post.teamId,
  channelId: post.channelId,
  threadTs: post.threadTs,
  sessionId: null,
  sessionLinkId: null,
  readerSlackUserId: post.event.user,
  ...said,
  onceKey: `${post.installationId}:${slackCommandKey(post)}`,
});

const sayInThread = (
  deps: { notices: Pick<SlackNoticeSink, "recordInThread"> },
  post: ThreadPost,
  said: SaidInThread,
): Promise<void> => deps.notices.recordInThread(threadLineOf(post, said));

/**
 * `!mute` / `!unmute`: the agent stops or goes on posting in the thread; its
 * reading and work go on either way. Work's thread only by whoever may write
 * to its session and control it; one with no work, by anyone the agent hears.
 * What the writer alone is told: that it was so already, or why not.
 */
async function muteOf(
  deps: ThreadCommandDeps,
  post: CommandPost,
  muted: boolean,
): Promise<SlackNotice[]> {
  const { work } = post;
  let went: "changed" | "same" | "no_topic";
  if (work === null) {
    went = await deps.threadConversations.setConversationMuted(
      threadOf(post),
      muted,
    );
  } else {
    const refused = { message: "muteNotPermitted" } as const;
    const decide = (resource: SlackInput["resource"]) =>
      decideOnWork(deps, post, resource, "session.submit", refused);
    const writes = await decide({ kind: "session_link", id: work.linkId });
    if ("told" in writes) return writes.told;
    const controls = await decide({
      kind: "session",
      id: work.sessionId,
      sessionAct: "control",
    });
    if ("told" in controls) return [refused];
    const link = { id: work.linkId, sessionId: work.sessionId };
    went = (await deps.sessionLinks.setMuted(link, muted)) ? "changed" : "same";
  }
  if (went === "no_topic") return [{ message: "muteNothing" }];
  if (went === "same") {
    return [{ message: muted ? "muteAlready" : "unmuteAlready" }];
  }
  await sayInThread(deps, post, {
    notice: { message: muted ? "muteOn" : "muteOff" },
  });
  return [];
}

/**
 * Asked in words that the conversation be hidden: the question its asker
 * alone sees, whose button sends the request, or why they cannot ask.
 */
async function hideOf(
  deps: ThreadCommandDeps,
  post: Omit<CommandPost, "work">,
): Promise<SlackNotice[]> {
  // The post opens its thread: nothing was said before it.
  if (post.threadTs === post.ts) return [{ message: "hideNothing" }];
  const judged = await slackHideAsker(deps, { ...post, event: post.claim });
  if ("asker" in judged) return [{ message: "hideAsk" }];
  return judged.told === null ? [] : [judged.told];
}

/**
 * `!restart`: the thread's work starts over, by whoever may stop it, and the
 * thread hears so with what that ended. What the writer alone is told: that
 * there is nothing to start over, or why not. `failed`: the last try of this
 * post ended with it, its writer told so. The work the thread's conversation
 * had others do for the writer stops with it, and alone where there is no
 * other work.
 */
async function restartOf(
  deps: ThreadCommandDeps,
  post: CommandPost,
): Promise<{ lines: SlackNotice[]; failed?: unknown }> {
  const { work } = post;
  const stopHandedOn = (line: SurfaceOutboxEntry | null) =>
    deps.threadConversations.stopHandedOn(
      threadOf(post),
      post.event.user,
      line,
    );
  if (work === null) {
    const line = threadLineOf(post, { notice: { message: "sessionStopped" } });
    const stopped = await stopHandedOn(await deps.notices.threadEntry(line));
    return { lines: stopped ? [] : [{ message: "restartNothing" }] };
  }
  const decided = await decideOnWork(
    deps,
    post,
    { kind: "session_link", id: work.linkId },
    "session.submit",
    { message: "restartNotPermitted" },
  );
  if ("told" in decided) return { lines: decided.told };
  let went: SessionRestartResult;
  try {
    went = await deps.stops.restart(decided.caller, work.sessionId, {
      idempotencyKey: slackCommandKey(post),
    });
  } catch (error) {
    // As a stop word's: what may clear is tried again and told on the last
    // try, any other refusal at once.
    if (
      error instanceof SessionServiceError &&
      !RETRYABLE_SESSION_CODES.has(error.code)
    ) {
      return { lines: [{ message: "stopFailed" }] };
    }
    if (!slackInboundLastTry(post.claim.attempts)) throw error;
    return { lines: [{ message: "stopGaveUp" }], failed: error };
  }
  switch (went.outcome) {
    case "not_permitted":
      return { lines: [{ message: "restartNotPermitted" }] };
    case "view_only":
      return { lines: [{ message: "workViewOnly" }] };
    case "restricted":
      return { lines: [{ message: "restrictedByAdmin" }] };
    case "closed":
      return { lines: [{ message: "restartClosed" }] };
    case "recovery_required":
      return { lines: [{ message: "needsPersonRecovery" }] };
  }
  await stopHandedOn(null);
  const [last] = await deps.restarts.list(
    post.workspaceId as WorkspaceId,
    work.sessionId as SessionId,
  );
  const items = (last?.items ?? []).map((item) => ({
    ...item,
    target: item.type === "wait" ? item.target : null,
  }));
  const more: SlackNoticePart[] = [];
  if (went.interrupted) more.push({ message: "restartStoppedTurn" });
  // The line of a task it closed says so of them itself.
  if (went.cancelled > 0 && !went.closed) {
    more.push({ message: "restartCancelled", count: went.cancelled });
  }
  if (items.length > 0) {
    more.push({ message: "restartEnded", count: items.length });
  }
  if (went.unsaved !== undefined) {
    more.push({
      message:
        went.unsaved === "kept" ? "restartUnsavedKept" : "restartUnsavedLost",
    });
  }
  await sayInThread(deps, post, {
    notice: went.closed
      ? closedNotice(went.cancelled)
      : { message: "restarted" },
    more,
    restarted: { sessionId: work.sessionId, items },
  });
  return { lines: [] };
}

/** Whether the thread is muted now: its conversation, or the work it is bound to. */
export async function threadMuted(
  deps: {
    sessionLinks: Pick<SessionLinkStore, "statusOf">;
    threadConversations: ThreadConversationReadable;
  },
  thread: Parameters<ThreadConversationReadable["conversationOf"]>[0],
  {
    link,
    sessionId,
  }: { link: { id: string } | null; sessionId: string | null },
): Promise<boolean> {
  if ((await deps.threadConversations.conversationOf(thread)).muted) {
    return true;
  }
  if (link === null || sessionId === null) return false;
  return (await deps.sessionLinks.statusOf({ id: link.id, sessionId })).muted;
}

/**
 * A person's post that asks the agent something in a muted thread, once
 * the decision let it in, unmutes it as `!unmute` does, and the thread hears
 * so once. A bot's post, a post that is no mention, and a stop word leave it
 * muted.
 */
export async function unmuteOnRequest(
  deps: Pick<ThreadCommandDeps, "notices" | "sessionLinks"> & {
    threadConversations: ThreadConversationMutable;
  },
  asked: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    claim: Pick<SurfaceInboundClaim, "slackAppId" | "teamId">;
    event: { channel: string; ts: string; user: string };
    threadTs: string;
    dm: boolean;
    route: { link: { id: string } | null; sessionId: string | null };
    mentioned: boolean;
    fromBot: boolean;
    message: string;
  },
): Promise<void> {
  if (!(asked.mentioned || asked.dm) || asked.fromBot) return;
  if (isStopRequest(withoutFileNames(asked.message))) return;
  const { link, sessionId } = asked.route;
  const work =
    link === null || sessionId === null ? null : { linkId: link.id, sessionId };
  const post = {
    ...asked,
    work,
    slackAppId: asked.claim.slackAppId,
    teamId: asked.claim.teamId,
    channelId: asked.event.channel,
    ts: asked.event.ts,
  };
  const unmuted =
    work === null
      ? (await deps.threadConversations.setConversationMuted(
          threadOf(post),
          false,
        )) === "changed"
      : await deps.sessionLinks.setMuted(
          { id: work.linkId, sessionId: work.sessionId },
          false,
        );
  if (unmuted) {
    await sayInThread(deps, post, { notice: { message: "muteOff" } });
  }
}

/**
 * Runs a person's `!` command where the handling table hears it: the post is
 * then no turn, no input of the thread's work and never judged. False where
 * the table does not (the binding's mode off, a lifecycle stop, no binding),
 * for no command, and for someone from another organization, whose post goes
 * on as their mention, which the decision to submit refuses. So does a
 * guest's, whose command runs once that decision has let them in (`letIn`).
 * In a DM it runs over an agent's or a workspace's stop too: silence would
 * tell someone who may not use the agent that it is stopped.
 */
export async function runThreadCommand(
  deps: ThreadCommandDeps,
  command: ThreadCommand | null,
  asked: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    claim: Pick<
      SurfaceInboundClaim,
      "slackAppId" | "appId" | "agentId" | "teamId" | "attempts"
    >;
    event: { channel: string; ts: string; user: string };
    user: Parameters<typeof slackUserKindOf>[0] & SlackInput["user"];
    threadTs: string;
    dm: boolean;
    /** The thread's work: its link and session; null for none. */
    route: { link: { id: string } | null; sessionId: string | null };
    /** The inbox row's ids, for the log. */
    ids: Record<string, unknown>;
  },
  letIn = false,
): Promise<boolean> {
  if (command === null) return false;
  const kind = slackUserKindOf(asked.user, asked.claim.teamId);
  if (kind === "external" || (kind === "guest") !== letIn) return false;
  const post = {
    ...asked,
    slackAppId: asked.claim.slackAppId,
    teamId: asked.claim.teamId,
    channelId: asked.event.channel,
    ts: asked.event.ts,
  };
  const place = await deps.buffer.place({
    kind: "channel",
    workspaceId: post.workspaceId,
    agentId: post.agentId,
    teamId: post.teamId,
    channelId: post.channelId,
  });
  const live = post.dm
    ? await deps.bindings.ensureDmBinding(post.installationId)
    : await deps.bindings.findLiveSlackChannel(
        post.installationId,
        post.channelId,
      );
  if (live === null) return false;
  const handling = inboundHandling({
    place: post.dm ? "dm" : "channel",
    // The table runs a command whatever work the thread has.
    work: "none",
    engaged: false,
    input: "command",
    rollout: place.rollout,
    mode: live.mode,
    listen: live.listen,
    lifecycleStop: lifecycleStopOf(
      post.dm
        ? { ...place, agentActive: true, workspaceStopped: false }
        : place,
      live,
    ),
  });
  if (handling.kind !== "table" || handling.handling !== "run_command") {
    deps.logger.info("Slack command not run", {
      ...post.ids,
      handling: handling.kind === "table" ? handling.handling : null,
    });
    return false;
  }
  const { name } = command;
  const { link, sessionId } = post.route;
  const work =
    link === null || sessionId === null ? null : { linkId: link.id, sessionId };
  // Each command its own branch; `lines`: what its writer alone reads.
  let lines: SlackNotice[];
  let failed: unknown;
  switch (name) {
    case "help":
    case "unknown":
      lines = [{ message: ANSWER(name, place.rollout === "on") }];
      break;
    case "status":
      lines = await statusOf(deps, { ...post, work });
      break;
    case "mute":
    case "unmute":
      lines = await muteOf(deps, { ...post, work }, name === "mute");
      break;
    case "hide":
      lines = await hideOf(deps, post);
      break;
    case "restart":
      ({ lines, failed } = await restartOf(deps, { ...post, work }));
      break;
  }
  const [notice, ...more] = lines;
  if (notice !== undefined) {
    await deps.notices.record({
      workspaceId: post.workspaceId,
      agentId: post.agentId,
      installationId: post.installationId,
      slackAppId: post.slackAppId,
      teamId: post.teamId,
      ...placeOf(post.channelId, post.dm, post.threadTs, post.ts),
      threadTs: post.threadTs,
      slackUserId: post.event.user,
      reason: `command_${name}`,
      notice,
      ...(more.length === 0 ? {} : { more }),
      onceKey: `${post.installationId}:${slackCommandKey(post)}`,
      // The post's other event did it and said so in the thread: that one's
      // "already" is not said.
      ...(name === "mute" || name === "unmute" || name === "restart"
        ? { unlessThreadLine: true as const }
        : {}),
    });
  }
  if (failed !== undefined) throw failed;
  deps.logger.info("Slack command run", { ...post.ids, command: name });
  return true;
}

export type MentionContinueDeps = {
  sessionLinks: Pick<SessionLinkStore, "cutOffTurn">;
  sessions: Pick<SessionService, "continueTurn">;
  outbox: Pick<SurfaceOutboxCards, "aiLabelFor">;
  slack: Pick<SlackBotApi, "updateMessage">;
  logger: SlackInboxLogger;
  connectUrl: string;
};

/**
 * A post no turn can be made of. `route`, false where the post is no person's
 * mention, names the thread's work; a cut-off turn of it is gone on from only
 * for an empty `message`: one too long to send is not a bare mention.
 */
export async function continueOnMention(
  deps: MentionContinueDeps,
  route: { link: { id: string } | null; sessionId: string | null } | false,
  asked: {
    decision: Parameters<typeof slackCallerOf>[0];
    requestId: string;
    agentId: string;
    event: { channel: string; attachments?: unknown };
    botToken: string;
    ids: Record<string, unknown>;
    notice: (reason: string, text: SlackNotice) => Promise<unknown>;
    message: string;
  },
): Promise<void> {
  const went =
    asked.message === "" &&
    // A post that brought something is no bare mention.
    asked.event.attachments === undefined &&
    route &&
    route.link !== null &&
    route.sessionId !== null
      ? await continueCutTurn(deps, {
          caller: slackCallerOf(asked.decision, asked.requestId),
          linkId: route.link.id,
          sessionId: route.sessionId,
          agentId: asked.agentId,
          channelId: asked.event.channel,
          botToken: asked.botToken,
          ids: asked.ids,
        })
      : null;
  if (went !== null && went !== "continued" && went !== "superseded") {
    await asked.notice("failed", { message: went });
  }
  deps.logger.info(
    went === null
      ? "Slack message has no text to send; ignored"
      : "Slack bare mention goes on from the cut-off turn",
    { ...asked.ids, ...(went === null ? {} : { outcome: went }) },
  );
}

/**
 * A bare mention in the thread of work whose last turn was cut off is
 * [Continue] on that turn's notice, pressed by whoever mentioned, and the
 * notice is redrawn as the press redraws it. Null where the session's last
 * turn is no such turn, or the session is not active: a bare mention there
 * stays ignored, and resumes no stopped work. `failed`, and what
 * continueRefusedFor says: the session refused it, which its writer is told.
 */
async function continueCutTurn(
  deps: MentionContinueDeps,
  asked: {
    caller: Caller;
    linkId: string;
    sessionId: string;
    agentId: string;
    channelId: string;
    botToken: string;
    ids: Record<string, unknown>;
  },
): Promise<
  "continued" | "superseded" | "failed" | ReturnType<typeof continueRefusedFor>
> {
  const { sessionId } = asked;
  const cut = await deps.sessionLinks.cutOffTurn({
    id: asked.linkId,
    sessionId,
  });
  if (cut === null) return null;
  // Keyed `continue:<turn>`: the button, a mention, the web and the
  // platform's own run again make one turn, whichever comes first.
  const went = await deps.sessions
    .continueTurn(asked.caller, sessionId, { turnId: cut.turnId })
    .then(
      () => "continued" as const,
      (error: unknown) => {
        if (
          !(error instanceof SessionServiceError) ||
          RETRYABLE_SESSION_CODES.has(error.code)
        ) {
          throw error;
        }
        if (error.code === "CONTROL_SUPERSEDED") return "superseded" as const;
        deps.logger.warn("Slack bare mention refused by the session", {
          ...asked.ids,
          code: error.code,
        });
        return continueRefusedFor(error) ?? ("failed" as const);
      },
    );
  if ((went !== "continued" && went !== "superseded") || cut.notice === null) {
    return went;
  }
  const { ts, locale } = cut.notice;
  try {
    // "" with no console: the notice is redrawn with no link.
    const linkUrl = sessionUrl(
      deps.connectUrl === "" ? null : new URL(deps.connectUrl).origin,
      sessionId,
    );
    const redrawn = slackOwnershipLostNotice({
      locale,
      sessionId,
      turnId: cut.turnId,
      reason: cut.reason,
      continued: true,
      ...(linkUrl === undefined ? {} : { linkUrl }),
    });
    const label = slackWerftCardLabel(
      await deps.outbox.aiLabelFor({
        agentId: asked.agentId,
        sessionId,
        turnId: cut.turnId,
      }),
    );
    await deps.slack.updateMessage?.(asked.botToken, {
      channelId: asked.channelId,
      ts,
      text: redrawn.text + slackAiLabelSuffix(locale, label),
      blocks: withSlackAiLabel(redrawn.blocks, locale, label),
    });
  } catch (error) {
    deps.logger.warn("Slack notice update failed", {
      ...asked.ids,
      error,
    });
  }
  return went;
}
