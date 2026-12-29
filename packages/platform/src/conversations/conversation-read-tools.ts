import {
  CHANNEL_INTRODUCTION_DECISIONS,
  CHANNEL_REPORT_DECISIONS,
  CONVERSATION_READ_LIST_LIMIT,
  CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
  CONVERSATION_TASK_READ_TOOL_VALUES,
  CONVERSATION_THREAD_READ_MESSAGE_LIMIT,
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_REASON_MAX,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationChannelRead,
  type ConversationDecision,
  type ConversationDecisionToolResponse,
  type ConversationReadTool,
  type ConversationReadToolRefusal,
  type ConversationRuntimeId,
  type ConversationTaskReadTool,
  type ConversationTurnDecision,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  continuesText,
  conversationDecisionTools,
  SEARCH_COPIED_REASON,
  type SseEvent,
  slackMessageUrl,
} from "@werft-ai/contracts";
import type {
  ConversationRepositoryRead,
  ConversationRepositoryReadRefusal,
} from "@werft-ai/contracts/repository-reads";
import {
  breathe,
  checkedAside,
  maskAnswer,
  textLanguage,
} from "@werft-ai/system";
import { repositoryIdOf } from "../catalog/index.ts";
import { READ_TOOL_DATA_NOTE } from "../data-block.ts";
import type { GitHubConversationReadGate } from "../github/ports/github-gate.ts";
import type { ConversationRuntimeTokenCaller } from "../ports/conversation-turn-queue.ts";
import {
  nextRunAt,
  readRoutineSchedule,
  zonedTimeText,
} from "../routines/index.ts";
import { sessionUrlOf, withoutBudgetAmounts } from "../sessions/index.ts";
import type { SessionViewer } from "../sessions/ports/session-share-store.ts";
import type { SessionReader } from "../sessions/ports/session-unit-of-work.ts";
import {
  type PlaceMembers,
  type PlacePerson,
  personInPlace,
} from "../surface/ports/person-in-place.ts";
import { maskSecrets } from "../text-checks.ts";
import type {
  ChannelReadAudience,
  ChannelReadGate,
} from "./channel-read-gate.ts";
import type { ChannelReads } from "./channel-reads.ts";
import { type TopicTurnContexts, truncatePost } from "./context-assembler.ts";
import type {
  ConversationRepositoryReads,
  TurnChannelSharingNow,
} from "./conversation-repository-reads.ts";
import type { AgentRepositoriesOf } from "./conversation-tasks.ts";
import type {
  ConversationListedTask,
  ConversationOpenTask,
  ConversationReadToolStore,
  ConversationThreadMessage,
  ConversationThreadReader,
  ConversationToolTurn,
} from "./ports/conversation-read-tool-store.ts";
import { withDraftUnread } from "./routine-draft-reads.ts";
import {
  type RoutineDraftSource,
  routineDraftSources,
  routineResultsIn,
} from "./routine-proposal-rules.ts";
import {
  placeSource,
  type SourceKey,
  type SourcePlace,
  TURN_READ_TOO_MUCH,
} from "./source-sets.ts";
import type { WrittenPost } from "./text-authors.ts";
import { WEB_INPUT_TURN_DECISIONS } from "./web-inputs.ts";

/** The newest events of its task read_task_progress reads. */
export const TASK_PROGRESS_EVENT_COUNT = 30;
/** The most characters of one event's text read_task_progress shows. */
const TASK_PROGRESS_TEXT_CHARS = 500;
/** The reason kept of every decision of a turn that reported of a channel. */
const CHANNEL_REPORT_REASON = "channel_report";

export type ConversationDecisionToolOutcome =
  | ConversationDecisionToolResponse
  | { outcome: "unknown_turn" }
  | { outcome: "not_holder" }
  | { outcome: "lease_expired" };

export type ConversationReadToolOutcome =
  | { outcome: "read"; text: string }
  | {
      outcome: "refused";
      reason:
        | ConversationReadToolRefusal
        | ConversationRepositoryReadRefusal
        | Extract<
            Awaited<ReturnType<ChannelReads["call"]>>,
            { outcome: "refused" }
          >["reason"];
    }
  | { outcome: "unknown_turn" }
  | { outcome: "not_holder" }
  | { outcome: "lease_expired" };

export { READ_TOOL_DATA_NOTE };

const utf8 = new TextEncoder();
const bytesOf = (text: string) => utf8.encode(text).length;

/** What is left of the cap once `TURN_READ_TOO_MUCH` may follow. */
const FITTED_MAX_BYTES =
  CONVERSATION_READ_TOOL_RESULT_MAX_BYTES - bytesOf(`\n${TURN_READ_TOO_MUCH}`);

/**
 * The result as JSON, with as many of `items` as fit the cap; `drop` picks
 * which one goes next, and how many went is said.
 */
export function fittedReadResult<T>(
  head: Record<string, unknown>,
  key: string,
  items: T[],
  drop: (items: T[]) => void,
): string {
  const kept = [...items];
  for (;;) {
    const omitted = items.length - kept.length;
    const text = JSON.stringify({
      note: READ_TOOL_DATA_NOTE,
      ...head,
      [key]: kept,
      ...(omitted === 0 ? {} : { omitted }),
    });
    if (bytesOf(text) <= FITTED_MAX_BYTES) return text;
    if (kept.length === 0) {
      throw new Error("A read tool result does not fit even with nothing read");
    }
    drop(kept);
  }
}

/** A post as it was read, with who wrote it. */
export const writtenPost = (
  place: SourcePlace,
  { author }: Pick<ConversationThreadMessage, "author">,
): WrittenPost => ({
  place,
  writer:
    author.kind === "person"
      ? { kind: "slack_user", id: author.slackUserId }
      : { kind: "bot", id: author.botId, userId: author.slackUserId },
});

// A thread keeps its first message, the topic's own start, and loses the
// oldest replies after it.
const dropOldestReply = <T>(items: T[]) => {
  items.splice(items.length > 1 ? 1 : 0, 1);
};
const dropLast = <T>(items: T[]) => {
  items.pop();
};
const dropFirst = <T>(items: T[]) => {
  items.shift();
};

// One read of a task's events holds no more than this in memory at a time.
const TASK_PROGRESS_PAGE_BYTES = 1_048_576;

/**
 * One step of a task as read_task_progress shows it: the engine-neutral
 * fields alone, every text masked and cut short. A tool's input and output
 * are not shown, and an engine's own system events not at all; a step of a
 * turn whose Slack instruction was deleted says only that it is withheld.
 */
function stepOf(item: SseEvent): Record<string, unknown> | null {
  const at = item.data.occurred_at;
  const shown = (text: string) =>
    truncatePost(maskSecrets(text), TASK_PROGRESS_TEXT_CHARS);
  if (item.event === "system") return null;
  if (item.data.source_deleted_at !== undefined) {
    return { at, kind: item.event, withheld: true };
  }
  // Each kind's fields as the contract names them; anything else is absent.
  const data = (item.data.data ?? {}) as Record<string, unknown>;
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)[key]
      : undefined;
  const text = (value: unknown) =>
    typeof value === "string" && value !== "" ? value : null;
  switch (item.event) {
    case "assistant": {
      const said = text(data.text);
      return said === null ? null : { at, kind: "said", text: shown(said) };
    }
    case "tool_use": {
      const name = text(field(data.tool_call, "name"));
      return name === null ? null : { at, kind: "tool", name };
    }
    case "tool_result": {
      const failed = field(data.tool_result, "is_error");
      return {
        at,
        kind: "tool_result",
        is_error: typeof failed === "boolean" ? failed : null,
      };
    }
    case "question":
      return { at, kind: "question", ask: text(data.kind) };
    case "result":
      return {
        at,
        kind: "turn_end",
        outcome: text(field(data.turn, "outcome")),
      };
    case "status":
      return { at, kind: "status", phase: text(data.phase) };
    case "error":
      return { at, kind: "error", message: shown(text(data.message) ?? "") };
  }
}

/** The person a turn is for; null when none is behind it. */
function personOf(turn: ConversationToolTurn): PlacePerson | null {
  const { kind, id } = turn.requester;
  if (kind === "user") return { kind, id };
  return kind === "slack_user"
    ? { kind, id, installationId: turn.installationId }
    : null;
}

/** Whom a task told in a turn is seen by: its person or none, and each asker. */
type TaskReach = {
  viewer: SessionViewer | null;
  askers: readonly SessionViewer[];
};

/** What of its tasks a turn is told. */
export type TurnProgress = {
  /** No more than its thread shows: everyone it answers sees that. */
  threadOnly: boolean;
  /** The read tools it is given without. */
  leftOut: readonly ConversationTaskReadTool[];
  /**
   * The tasks around it that someone it answers may not see, as
   * `ConversationReadToolStore.unseenTasks` has them; `all`, no task is known
   * to be seen by each of them.
   */
  unseen: "all" | readonly { sessionId: string; createdAt: Date }[];
};

/** For a turn that answers someone who may see no task, or not known to. */
export const THREAD_ALONE: TurnProgress = {
  threadOnly: true,
  leftOut: CONVERSATION_TASK_READ_TOOL_VALUES,
  unseen: "all",
};

/** A read whose turn ended before its sources were kept. */
class ReadAfterTurnEnded extends Error {}

/**
 * A conversation turn's read tools, as the control host answers them: the
 * turn is the one its lease names, and every tool reads that turn's
 * conversation alone. A private channel's tools need the requester to be a
 * member now; a turn with no person behind it reads its own channel only,
 * which every tool does. What a tool read goes into the turn's sources
 * before the model sees it.
 */
export function createConversationReadTools(deps: {
  store: ConversationReadToolStore;
  threads: ConversationThreadReader;
  /** Whether a turn's requester is in its private channel now. */
  door: PlaceMembers;
  /** The channel summary, read through the context assembler. */
  contexts: Pick<TopicTurnContexts, "channelSummary" | "sharing">;
  /** A task's events, read as the session API reads them. */
  events: Pick<SessionReader, "readEvents">;
  /** The agent's repository reads; absent, every one is refused. */
  repositories?: Pick<ConversationRepositoryReads, "call">;
  /**
   * What a task's drafted repository is looked up in before it is written;
   * absent, it is written as the model gave it.
   */
  repositoriesOf?: AgentRepositoriesOf;
  /** The workspace MCP servers the agent has on; absent, it has none. */
  serversOnOf?: (
    workspaceId: string,
    agentId: string,
  ) => Promise<readonly { serverId: string; name: string }[]>;
  /** Whether GitHub lets the agent read a place a routine's draft names. */
  gate?: Pick<GitHubConversationReadGate, "conversationRead">;
  /**
   * The time zone of the turn's requester, as their own profile says it, for
   * a routine whose thread names none; null when it is not known.
   */
  timeZoneOf?: (turn: ConversationToolTurn) => Promise<string | null>;
  /** The zone the turn was told its "today" in; null, or absent, for UTC. */
  clockZoneOf?: (turnId: ConversationTurnId) => Promise<string | null>;
  /** Whether another organization shares the turn's channel, as of now. */
  sharingOf: TurnChannelSharingNow;
  /** The reads of the chat's other channels; absent, a turn has none. */
  channels?: Pick<ChannelReadGate, "recheck"> &
    Pick<ChannelReads, "call" | "localeOf" | "searchCopied">;
  /** As `ChannelReadAudience` has it; without it that is never known. */
  outsidersIn?: ChannelReadAudience["outsidersIn"] | undefined;
  /** Where the web console is; absent, a task with no thread has no link. */
  consoleOrigin?: string | null;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function sourcesRead(
    turn: ConversationToolTurn,
    keys: SourceKey[],
    written: WrittenPost[],
  ): Promise<void> {
    if (keys.length === 0) return;
    // The topic's next turn reads them back from there, whichever API
    // process hands it out.
    if (!(await deps.store.addDirectSources(turn.turnId, keys, written))) {
      throw new ReadAfterTurnEnded();
    }
  }

  async function withTooMuchSaid(
    turn: ConversationToolTurn,
    answered: ConversationReadToolOutcome,
  ): Promise<ConversationReadToolOutcome> {
    return answered.outcome === "read" &&
      (await deps.store.readTooMuch(turn.turnId))
      ? { ...answered, text: `${answered.text}\n${TURN_READ_TOO_MUCH}` }
      : answered;
  }

  async function internalRead(turn: ConversationToolTurn): Promise<void> {
    if (!(await deps.store.markInternalRead(turn.turnId))) {
      throw new ReadAfterTurnEnded();
    }
  }

  // Known to be shared with no other organization: a DM, or such a channel.
  const isInternal = async (turn: ConversationToolTurn) =>
    (await deps.contexts.sharing(turn)) === "internal";

  async function readThread(
    turn: ConversationToolTurn,
  ): Promise<ConversationReadToolOutcome> {
    if (turn.thread === null) {
      return {
        outcome: "read",
        text: fittedReadResult(
          { read: "thread", thread: null },
          "messages",
          [],
          dropLast,
        ),
      };
    }
    const read = await deps.threads.read({
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      thread: turn.thread,
      // The turn's conversation row, whose topic the thread is.
      dm: turn.place.kind === "dm",
      limit: CONVERSATION_THREAD_READ_MESSAGE_LIMIT,
    });
    switch (read.outcome) {
      case "external_shared":
        return { outcome: "refused", reason: "external_shared_channel" };
      case "rate_limited":
        // Not asked again in this turn: it goes on with what else it has.
        await deps.store.closeThreadReads(turn.turnId);
        return { outcome: "refused", reason: "unavailable" };
      case "unavailable":
        return { outcome: "refused", reason: "unavailable" };
    }
    const { thread } = turn;
    const withheld = new Set(
      (
        await deps.store.withheldAmong(
          turn.workspaceId,
          read.messages.map((message) => ({
            ...thread,
            ts: message.ts,
            threadTs: thread.ts,
          })),
        )
      ).map((place) => place.ts),
    );
    const zone = (await deps.clockZoneOf?.(turn.turnId)) ?? null;
    const shown = read.messages
      .filter((message) => !withheld.has(message.ts))
      .map((message: ConversationThreadMessage) => ({
        ts: message.ts,
        at: zonedTimeText(new Date(Number(message.ts) * 1000), zone),
        author:
          message.author.kind === "person" ? message.author.slackUserId : "bot",
        text: truncatePost(message.text),
      }));
    const text = fittedReadResult(
      {
        read: "thread",
        ...(read.withheld === 0 ? {} : { withheld: read.withheld }),
      },
      "messages",
      shown,
      dropOldestReply,
    );
    const kept = new Set(
      (JSON.parse(text) as { messages: { ts: string }[] }).messages.map(
        (message) => message.ts,
      ),
    );
    const { teamId, channelId } = thread;
    const written = read.messages.flatMap((message) =>
      kept.has(message.ts)
        ? [writtenPost({ teamId, channelId, ts: message.ts }, message)]
        : [],
    );
    await sourcesRead(
      turn,
      written.map(({ place }) => placeSource(place)),
      written,
    );
    return { outcome: "read", text };
  }

  async function readSummary(
    turn: ConversationToolTurn,
  ): Promise<ConversationReadToolOutcome> {
    const sharing = await deps.contexts.sharing(turn);
    if (sharing !== "internal") {
      return {
        outcome: "refused",
        reason:
          sharing === null ? "audience_unconfirmed" : "external_shared_channel",
      };
    }
    // A DM has no channel, so no summary.
    const summary =
      turn.place.kind === "channel"
        ? await deps.contexts.channelSummary(turn)
        : null;
    const lines = summary?.outcome === "read" ? summary.lines : [];
    const text = fittedReadResult(
      { read: "channel_summary" },
      "lines",
      lines.map((line) => ({
        text: line.text,
        written_at: line.writtenAt.toISOString(),
      })),
      dropLast,
    );
    const kept = (JSON.parse(text) as { lines: unknown[] }).lines.length;
    await internalRead(turn);
    await sourcesRead(
      turn,
      lines.slice(0, kept).flatMap((line) => line.sources),
      [],
    );
    return { outcome: "read", text };
  }

  async function readTurns(
    turn: ConversationToolTurn,
    member: "member" | null,
  ): Promise<ConversationReadToolOutcome> {
    // Told what the thread shows alone, as a channel others share is.
    const internal =
      (await isInternal(turn)) &&
      !(await progressOf(turn, await taskReach(turn, member))).threadOnly;
    const records = await deps.store.endedTurns({
      turn,
      topicOnly: !internal,
      limit: CONVERSATION_READ_LIST_LIMIT,
    });
    const text = fittedReadResult(
      { read: "turns" },
      "turns",
      records.map((record) => ({
        ended_at: record.endedAt.toISOString(),
        this_topic: record.topicId === turn.topicId,
        decision: record.decision,
        // Said to no one, so only an internal channel's turn is given it.
        reason: internal ? record.reason : null,
        // As is an answer its thread does not show.
        answer:
          record.answer === null || !(internal || record.posted)
            ? null
            : truncatePost(record.answer),
      })),
      dropLast,
    );
    const kept = (JSON.parse(text) as { turns: unknown[] }).turns.length;
    if (internal) await internalRead(turn);
    await sourcesRead(
      turn,
      records.slice(0, kept).flatMap((record) => record.sources),
      [],
    );
    return { outcome: "read", text };
  }

  // Who a turn's task reads are for: its person, or none.
  function viewerOf(
    turn: ConversationToolTurn,
    member: "member" | null,
  ): SessionViewer | null {
    return turn.requester.kind === "user"
      ? {
          userId: turn.requester.id,
          apiKeyId: null,
          // The turn is the person's use of this agent, judged as it began.
          agentIds: [turn.agentId],
          privateChannels: member === "member" ? [turn.conversationId] : [],
        }
      : null;
  }

  // Who the tasks told in a turn are for: its person, or none, and everyone
  // else whose words it answers. Null when one of them may see no task, or
  // that cannot be told now.
  async function taskReach(
    turn: ConversationToolTurn,
    member: "member" | null,
  ): Promise<TaskReach | null> {
    const viewer = viewerOf(turn, member);
    const { workspaceId, agentId, place } = turn;
    try {
      const asked = await deps.store.askersOf(turn);
      if (asked.kind === "others") return null;
      const askers: SessionViewer[] = [];
      for (const id of asked.kind === "none" ? [] : asked.userIds) {
        const there = await personInPlace(deps.door, {
          workspaceId,
          agentId,
          place,
          person: { kind: "user", id },
        });
        if (there !== "open" && there !== "member") return null;
        askers.push({
          userId: id,
          apiKeyId: null,
          agentIds: [agentId],
          privateChannels: there === "member" ? [turn.conversationId] : [],
        });
      }
      return { viewer, askers };
    } catch {
      return null;
    }
  }

  // What of its tasks a turn is told: everything its tools read, or no more
  // than its thread shows, when someone it answers may not see the task there.
  async function progressOf(
    turn: ConversationToolTurn,
    reach: TaskReach | null,
  ): Promise<Omit<TurnProgress, "unseen">> {
    if (reach === null) return THREAD_ALONE;
    const forSomeone = reach.viewer !== null || reach.askers.length > 0;
    return forSomeone &&
      (await deps.store.threadHoldsTask(turn)) &&
      (await threadTask(turn, reach)) === null
      ? { threadOnly: true, leftOut: ["read_task_progress"] }
      : { threadOnly: false, leftOut: [] };
  }

  // The tasks list_open_tasks lists, and the only ones route_to_task names:
  // outside an internal channel, the turn's own thread's alone. In one, a task
  // a guest does not see is left out unless nobody there is one, or everybody
  // there is in its thread already.
  async function openTasks(
    turn: ConversationToolTurn,
    reach: TaskReach,
    internal: boolean,
  ): Promise<(ConversationOpenTask | ConversationListedTask)[]> {
    if (!internal) {
      const task = await threadTask(turn, reach);
      return task === null || task.ended ? [] : [task];
    }
    const tasks = await deps.store.openTasks({
      turn,
      ...reach,
      limit: CONVERSATION_READ_LIST_LIMIT,
    });
    const { place, thread, installationId } = turn;
    if (place.kind === "dm") return tasks;
    const forAll = tasks.filter(
      (task) =>
        !task.closedToGuests ||
        (task.threadTs !== null && task.threadTs === thread?.ts),
    );
    if (forAll.length === tasks.length || installationId === null) {
      return forAll;
    }
    const outsiders = await deps.outsidersIn?.({
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      installationId,
      teamId: place.teamId,
      channelId: place.channelId,
    });
    return outsiders === "absent" ? tasks : forAll;
  }

  // Where a person opens the task: its thread, or its page in the console.
  function linkOf(
    turn: ConversationToolTurn,
    { sessionId, threadTs }: ConversationListedTask,
  ): string | null {
    const channelId =
      turn.place.kind === "channel"
        ? turn.place.channelId
        : turn.place.channel?.channelId;
    return threadTs === null || channelId === undefined
      ? sessionUrlOf(deps.consoleOrigin ?? null, sessionId)
      : slackMessageUrl(channelId, threadTs);
  }

  const threadTask = (turn: ConversationToolTurn, reach: TaskReach) =>
    deps.store.threadTask({
      turn,
      ...reach,
      events: TASK_PROGRESS_EVENT_COUNT,
    });

  // The task's newest events, oldest first, page by page from its cursor.
  async function newestEvents(task: {
    ownerId: string;
    sessionId: string;
    eventsAfter: string | undefined;
  }): Promise<SseEvent[]> {
    const items: SseEvent[] = [];
    let after = task.eventsAfter;
    for (;;) {
      const page = await deps.events.readEvents(task.ownerId, task.sessionId, {
        ...(after === undefined ? {} : { after }),
        limit: TASK_PROGRESS_EVENT_COUNT,
        maxBytes: TASK_PROGRESS_PAGE_BYTES,
      });
      if (page === null) return [];
      items.push(...page.items);
      const last = page.items.at(-1);
      if (
        !page.more ||
        last === undefined ||
        items.length >= TASK_PROGRESS_EVENT_COUNT
      ) {
        break;
      }
      after = last.id;
    }
    return items.slice(-TASK_PROGRESS_EVENT_COUNT);
  }

  async function readTaskProgress(
    turn: ConversationToolTurn,
    member: "member" | null,
  ): Promise<ConversationReadToolOutcome> {
    const internal = await isInternal(turn);
    const reach = await taskReach(turn, member);
    const task = reach === null ? null : await threadTask(turn, reach);
    // None, and one the turn may not see, read the same.
    if (task === null) {
      return {
        outcome: "read",
        text: fittedReadResult(
          { read: "task_progress", task: null },
          "events",
          [],
          dropFirst,
        ),
      };
    }
    const items = await newestEvents(task);
    const { sessionId } = task;
    const turnIds = [
      ...new Set(items.flatMap(({ data }) => data.turn_id ?? [])),
    ];
    const deleted = await deps.store.deletedReplyTurns({ sessionId, turnIds });
    // Outside an internal channel a step tells no more than its thread was,
    // nor does one of a task told of other channels anywhere.
    const posted =
      internal && !task.told
        ? null
        : await deps.store.postedReplies({
            turn,
            sessionId,
            turnIds: turnIds.filter((id) => !deleted.includes(id)),
          });
    const steps: Record<string, unknown>[] = [];
    for (const item of items) {
      await breathe();
      // Said on to a channel, whose readers may not all see the budget.
      const step = stepOf(withoutBudgetAmounts(item));
      if (step === null) continue;
      // The step before shows the start of the same answer.
      if (continuesText(item.data.data) && steps.at(-1)?.kind === "said") {
        continue;
      }
      const words = step.text ?? step.message;
      const told =
        typeof words !== "string" ||
        (!deleted.includes(item.data.turn_id ?? "") &&
          (posted === null || posted.some((reply) => reply.includes(words))));
      steps.push(
        told ? step : { at: step.at, kind: step.kind, withheld: true },
      );
    }
    const text = fittedReadResult(
      {
        read: "task_progress",
        task: {
          task_id: task.sessionId,
          name: task.title === null ? null : maskSecrets(task.title),
          status: task.status,
          created_at: task.createdAt.toISOString(),
        },
      },
      "events",
      steps,
      dropFirst,
    );
    if (internal) await internalRead(turn);
    await sourcesRead(turn, task.titleSources, []);
    return { outcome: "read", text };
  }

  async function listTasks(
    turn: ConversationToolTurn,
    member: "member" | null,
  ): Promise<ConversationReadToolOutcome> {
    const internal = await isInternal(turn);
    const reach = await taskReach(turn, member);
    const tasks = reach === null ? [] : await openTasks(turn, reach, internal);
    const text = fittedReadResult(
      { read: "open_tasks" },
      "tasks",
      tasks.map((task) => ({
        task_id: task.sessionId,
        name: task.title,
        status: task.status,
        created_at: task.createdAt.toISOString(),
        ...("pullRequest" in task && {
          link: linkOf(turn, task),
          pull_request: task.pullRequest ?? "none",
        }),
      })),
      dropLast,
    );
    const kept = (JSON.parse(text) as { tasks: unknown[] }).tasks.length;
    if (internal) await internalRead(turn);
    await sourcesRead(
      turn,
      tasks.slice(0, kept).flatMap((task) => task.titleSources),
      [],
    );
    return { outcome: "read", text };
  }

  // The private channel door, apart from the conversation's own scope: what
  // cannot be confirmed keeps it shut. Null when no door is asked.
  async function door(
    turn: ConversationToolTurn,
  ): Promise<"member" | null | "shut"> {
    const person = personOf(turn);
    // No person: the turn reads in its own channel only. A DM's conversation
    // is its person's already.
    if (person === null || turn.place.kind === "dm") return null;
    const { workspaceId, agentId, place } = turn;
    const answer = await personInPlace(deps.door, {
      workspaceId,
      agentId,
      place,
      person,
    });
    if (answer === "open") return null;
    return answer === "member" ? "member" : "shut";
  }

  return {
    /**
     * What of its tasks the turn is told, as it is handed out. Each call of
     * its tools judges it again. `since` is when the first turn began whose
     * reads the turn's engine session may hold.
     */
    async progress(
      turnId: ConversationTurnId,
      since: Date,
    ): Promise<TurnProgress> {
      const turn = await deps.store.toolTurn(turnId);
      if (turn === null) return THREAD_ALONE;
      const member = await door(turn);
      if (member === "shut") return THREAD_ALONE;
      const reach = await taskReach(turn, member);
      if (reach === null) return THREAD_ALONE;
      const { viewer, askers } = reach;
      // A DM answers its person, whatever woke the turn.
      const alone: SessionViewer[] =
        turn.place.kind === "dm"
          ? [
              {
                userId: turn.place.personUserId,
                apiKeyId: null,
                agentIds: [turn.agentId],
                privateChannels: [],
              },
            ]
          : [];
      const people = viewer === null ? askers : [viewer, ...askers];
      return {
        ...(await progressOf(turn, reach)),
        unseen: await deps.store.unseenTasks({
          turn,
          people: people.length === 0 ? alone : people,
          since,
        }),
      };
    },

    /**
     * A decision tool call: counted as a tool call, refused when the turn's
     * requester's kind is not given the tool (by the server's value), and for
     * route_to_task, when it names no open task the requester sees. One allowed
     * is written as the turn's record here, the turn's first; the turn's end
     * leaves it be.
     */
    async decide(
      request: {
        runtimeId: ConversationRuntimeId;
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
        decision: ConversationDecision;
      } & ConversationRuntimeTokenCaller,
    ): Promise<ConversationDecisionToolOutcome> {
      const { decision: made, ...lease } = request;
      let decision = made;
      let sources: RoutineDraftSource[] | undefined;
      const admitted = await deps.store.admit({
        ...lease,
        tool: decision.tool,
        now: now(),
      });
      switch (admitted.outcome) {
        case "tool_call_limit":
          return { outcome: "refused", reason: "tool_call_limit" };
        case "thread_read_limit":
          throw new Error("A decision tool is not a thread read");
        case "admitted":
          break;
        default:
          return admitted;
      }
      const { turn } = admitted;
      // A person's turn with no Slack installation is a web input's. Every
      // tool of the requester's kind, whatever its runtime was handed: one it
      // was not handed it cannot call.
      // An introduction's turn introduces or stays quiet, and no other turn
      // introduces; a channel report's reports or stays quiet, likewise.
      const allowed: readonly ConversationTurnDecision[] = turn.introduction
        ? CHANNEL_INTRODUCTION_DECISIONS
        : turn.channelReport
          ? CHANNEL_REPORT_DECISIONS
          : turn.requester.kind === "user" && turn.installationId === null
            ? WEB_INPUT_TURN_DECISIONS
            : conversationDecisionTools(
                turn.requester.kind,
                turn.place.kind,
                CONVERSATION_TURN_DECISION_VALUES,
                undefined,
                turn.woken,
              );
      if (!allowed.includes(decision.tool)) {
        return { outcome: "refused", reason: "tool_not_allowed" };
      }
      // The model's reason may tell of the channel, and is kept with the turn.
      if (turn.channelReport) {
        decision = { ...decision, reason: CHANNEL_REPORT_REASON };
      }
      // A draft is written with the repository's id, so no [Start] is posted
      // for one the agent cannot use. An agent with no list is not judged.
      if (
        (decision.tool === "spawn_task" || decision.tool === "propose_task") &&
        decision.repository !== undefined &&
        deps.repositoriesOf !== undefined
      ) {
        const usable = await deps.repositoriesOf(
          turn.workspaceId,
          turn.agentId,
        );
        const id = repositoryIdOf(decision.repository, usable ?? []);
        if (id === null && usable !== null) {
          return { outcome: "refused", reason: "unknown_repository" };
        }
        decision = { ...decision, repository: id ?? decision.repository };
      }
      // What a proposal says it rests on joins the turn's sources, as places
      // in the topic's own channel: a delete of one voids the turn below, and
      // withdraws the proposal made of it later.
      if (decision.tool === "propose_task" && turn.thread !== null) {
        const { thread } = turn;
        const evidence = (decision.evidence ?? []).map((ts) =>
          placeSource({ ...thread, ts }),
        );
        if (
          evidence.length > 0 &&
          // Named by the model, not read here.
          !(await deps.store.addDirectSources(turn.turnId, evidence, []))
        ) {
          return { outcome: "not_holder" };
        }
      }
      if (decision.tool === "route_to_task") {
        const { task_id: taskId } = decision;
        const member = await door(turn);
        if (member === "shut") {
          return { outcome: "refused", reason: "not_channel_member" };
        }
        // Handing work on is its person's alone to ask for, whoever else the
        // turn answers.
        const tasks = await openTasks(
          turn,
          { viewer: viewerOf(turn, member), askers: [] },
          await isInternal(turn),
        );
        if (!tasks.some((task) => task.sessionId === taskId)) {
          return { outcome: "refused", reason: "unknown_task" };
        }
      }
      // A draft that could never run, or whose zone is not known here, goes
      // back to the model to ask the person again rather than onto a card.
      if (decision.tool === "propose_routine") {
        const timeZone =
          decision.time_zone ?? (await deps.timeZoneOf?.(turn)) ?? null;
        if (timeZone === null) {
          return { outcome: "refused", reason: "bad_schedule" };
        }
        decision = { ...decision, time_zone: timeZone };
        const read = readRoutineSchedule(decision.schedule, timeZone);
        if (
          "problem" in read ||
          nextRunAt(read.schedule, read.timeZone, now().getTime()) === null
        ) {
          return { outcome: "refused", reason: "bad_schedule" };
        }
        if (decision.sources !== undefined) {
          const sharing = await deps.sharingOf(turn, "listen");
          if (sharing !== "internal") {
            return {
              outcome: "refused",
              reason:
                sharing === null
                  ? "sharing_unconfirmed"
                  : "look_around_not_here",
            };
          }
          const [repositories, servers] = await Promise.all([
            deps.repositoriesOf?.(turn.workspaceId, turn.agentId) ?? [],
            deps.serversOnOf?.(turn.workspaceId, turn.agentId) ?? [],
          ]);
          const found = routineDraftSources(decision.sources, {
            repositories: repositories ?? [],
            servers,
          });
          if (typeof found === "string") {
            return { outcome: "refused", reason: found };
          }
          sources =
            deps.gate === undefined
              ? found
              : await withDraftUnread(deps.gate, turn, found);
        } else if (decision.results_in === "unsaid") {
          // The words above the card name the place the card will show.
          const place = routineResultsIn(
            { schedule: decision.schedule },
            await deps.store.askedAtTop(turn.turnId),
          );
          return { outcome: "refused", reason: `results_in_${place}` };
        }
      }
      if (
        decision.tool === "reply" &&
        decision.reason === SEARCH_COPIED_REASON &&
        deps.channels !== undefined
      ) {
        const body = await deps.channels.searchCopied(turn.turnId);
        decision = { ...decision, body };
      }
      // What the turn read of other channels is judged again before any of its
      // words are kept, for an answer, a task or a proposal alike.
      const withheld = await deps.channels?.recheck(turn.turnId);
      if (withheld) {
        const { reason } = withheld;
        decision =
          decision.tool === "no_reply" || decision.tool === "report_channel"
            ? { tool: "no_reply", reason }
            : { tool: "reply", reason, body: withheld.text };
        sources = undefined;
      }
      // Before they are kept: the console shows the row itself. A marker may be
      // longer than what it hides, and the row takes only so much.
      const shown = async (text: string, max: number) => {
        const language =
          textLanguage(text) ?? (await deps.channels?.localeOf(turn.turnId));
        const masked = await checkedAside(() => maskAnswer(text, language));
        return masked.slice(0, max);
      };
      const reason = await shown(decision.reason, CONVERSATION_TURN_REASON_MAX);
      decision =
        "body" in decision
          ? {
              ...decision,
              reason,
              body: await shown(decision.body, CONVERSATION_TURN_TEXT_MAX),
            }
          : { ...decision, reason };
      const recorded = await deps.store.recordDecision({
        turnId: turn.turnId,
        leaseId: lease.leaseId,
        runtimeId: lease.runtimeId,
        ...(lease.token === undefined ? {} : { token: lease.token }),
        decision,
        sources,
      });
      // Another decision of the turn was written first.
      if (recorded.outcome === "turn_not_held")
        return { outcome: "not_holder" };
      // Voided by a delete or not, the turn has ended on it.
      return { outcome: "accepted" };
    },

    async call(
      request: {
        runtimeId: ConversationRuntimeId;
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
      } & ConversationRuntimeTokenCaller &
        (
          | { tool: ConversationReadTool }
          | ConversationRepositoryRead
          | ConversationChannelRead
        ),
    ): Promise<ConversationReadToolOutcome> {
      const { runtimeId, turnId, leaseId, token, ...read } = request;
      const admitted = await deps.store.admit({
        runtimeId,
        turnId,
        leaseId,
        ...(token === undefined ? {} : { token }),
        tool: read.tool,
        now: now(),
      });
      switch (admitted.outcome) {
        case "tool_call_limit":
        case "thread_read_limit":
          return { outcome: "refused", reason: admitted.outcome };
        case "admitted":
          break;
        default:
          return admitted;
      }
      const { turn } = admitted;
      if (turn.channelReport && read.tool !== "read_channel") {
        return { outcome: "refused", reason: "tool_not_allowed" };
      }
      // Judged on its own, the turn's own channel with the rest.
      if (read.tool === "read_channel" || read.tool === "search_channels") {
        return deps.channels === undefined
          ? { outcome: "refused", reason: "tool_not_allowed" }
          : withTooMuchSaid(turn, await deps.channels.call(turn, read));
      }
      // A repository read is judged on its own: whose turn it is, where it
      // is, and what the agent may read. A person's turn is given none.
      if ("args" in read) {
        return deps.repositories === undefined
          ? { outcome: "refused", reason: "tool_not_allowed" }
          : deps.repositories.call(turn, read);
      }
      const member = await door(turn);
      if (member === "shut") {
        return { outcome: "refused", reason: "not_channel_member" };
      }
      // What was said and done there may have come from the agent's notes.
      if (turn.place.kind === "dm") {
        await deps.store.markNotesRead(turn.turnId);
      }
      try {
        switch (read.tool) {
          case "read_thread":
            return await withTooMuchSaid(turn, await readThread(turn));
          case "read_channel_summary":
            return await withTooMuchSaid(turn, await readSummary(turn));
          case "read_turns":
            return await withTooMuchSaid(turn, await readTurns(turn, member));
          case "list_open_tasks":
            return await withTooMuchSaid(turn, await listTasks(turn, member));
          case "read_task_progress":
            return await withTooMuchSaid(
              turn,
              await readTaskProgress(turn, member),
            );
        }
      } catch (error) {
        // The turn's decision was written while this read: what it read is
        // not the turn's sources, so it is not handed to the engine either.
        if (error instanceof ReadAfterTurnEnded)
          return { outcome: "not_holder" };
        throw error;
      }
    },
  };
}
export type ConversationReadTools = ReturnType<
  typeof createConversationReadTools
>;
