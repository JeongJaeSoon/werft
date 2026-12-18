import type { SurfaceChannelKind } from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import {
  shareScopeOf,
  type ThreadRoute,
  type ThreadSessionRouter,
} from "../conversations/index.ts";
import type { SessionLinkRecord } from "../surface/ports/session-link-store.ts";
import type { RoutineRunSession, RoutineStore } from "./ports/routine-store.ts";
import type { RoutineRunChoice } from "./routine-run-queue.ts";

// The one place a thread's work is joined or opened for something that is not
// a person's message: it adds a turn to the session the thread holds, or opens
// the thread's task. What a refusal or a wait means is the caller's to read.

/** What the work in a thread needs to be joined or opened. */
export type ThreadTaskInput = {
  caller: Caller;
  /** Join the session the thread holds, or open its task. */
  choice: RoutineRunChoice;
  /** The link the task opens under; null when the choice joins a session. */
  link: SessionLinkRecord | null;
  /** The thread's route as read for the choice; null when it joins. */
  route: Exclude<ThreadRoute, "revoked"> | null;
  channel: Parameters<ThreadSessionRouter["conversationOf"]>[0];
  agent: { workspaceId: string; agentId: string };
  place: { teamId: string; channelKind: SurfaceChannelKind | null };
  /** Names a session a task opens. */
  title: string;
  /** Keys the turn added to a joined session: a retry adds no second one. */
  idempotencyKey: string;
  message(): Promise<string>;
};

/**
 * The session the work lands in: the one joined, with its tokens before the
 * turn, or the one opened, whose first turn is the work. `session_gone` when
 * the session to join is no longer there. A refusal of the session service
 * is thrown as it came.
 */
export async function joinOrOpenThreadTask(
  deps: {
    store: Pick<RoutineStore, "joinedSession">;
    threads: Pick<ThreadSessionRouter, "conversationOf" | "open" | "append">;
  },
  task: ThreadTaskInput,
): Promise<Omit<RoutineRunSession, "noticeTs"> | "session_gone"> {
  const { choice } = task;
  if (choice.kind === "route") {
    const before = await deps.store.joinedSession(choice.sessionId);
    if (before === null) return "session_gone";
    const added = await deps.threads.append(task.caller, choice.sessionId, {
      idempotencyKey: task.idempotencyKey,
      body: { message: await task.message(), mode: "enqueue" },
    });
    return {
      sessionId: choice.sessionId,
      sessionTokensAtStart: before.providerTokens,
      turnSequence: Number(added.turn_id),
    };
  }
  if (task.link === null || task.route === null) {
    throw new Error("a task the run opens has its own link");
  }
  const own = task.link;
  // As a message in the channel opens one: a private channel's
  // session is its members', under the channel's conversation.
  const parent = await deps.threads.conversationOf(
    task.channel,
    task.place.teamId,
    task.agent,
  );
  return {
    sessionId:
      task.route.sessionId ??
      (await deps.threads.open(task.caller, own, {
        message: await task.message(),
        title: task.title,
        shareScope: shareScopeOf({
          dm: task.channel.dm,
          channelKind: task.place.channelKind,
        }),
        parent: parent === null ? null : { conversationId: parent.id },
      })),
    // A session the run opened: nothing spent before it, its first turn.
    sessionTokensAtStart: 0,
    turnSequence: 1,
  };
}
