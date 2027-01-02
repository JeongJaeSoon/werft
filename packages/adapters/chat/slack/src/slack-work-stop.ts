import {
  CODE_CHANNEL_REFUSAL_NOTICE,
  SLACK_INTERACTION_ACTIONS,
  type SlackInteractionValue,
  type SlackNotice,
  type SlackSaid,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import type {
  Caller,
  CodeChannelStore,
  RequesterCloseReason,
  SessionStop,
  TaskClose,
} from "@werft-ai/platform";
import type { Pressed } from "./slack-press-host.ts";
import { stoppedNotice } from "./slack-stopped-work.ts";
import {
  type PausedWorkContinuer,
  workContinueRefusal,
} from "./slack-work-continue.ts";

export type WorkPressDeps = {
  /** Stops the work of a progress message from its button. */
  stops?: Pick<SessionStop, "stop">;
  /** Closes a task from the buttons progress messages had before. */
  tasks?: Pick<TaskClose, "close">;
  /** Moves the work to a code channel, and knows one as it is pressed in. */
  codeChannels?: Pick<CodeChannelStore, "ask" | "isOpen" | "audienceOfRow">;
  /** Goes on with work paused for heavy token use. */
  pausedWork?: PausedWorkContinuer;
};

const CLOSES: Readonly<Record<string, RequesterCloseReason>> = {
  [SLACK_INTERACTION_ACTIONS.taskComplete]: "completed",
  [SLACK_INTERACTION_ACTIONS.taskCancel]: "cancelled",
};

/**
 * What a stop button's presser is told, alone; null where the progress
 * message says it all.
 */
export function workStopNotice(
  stopped: Awaited<ReturnType<SessionStop["stop"]>>,
): SlackNotice | null {
  switch (stopped.outcome) {
    case "not_permitted":
      return { message: "stopNotPermitted" };
    case "view_only":
      return { message: "workViewOnly" };
    case "restricted":
      return { message: "restrictedByAdmin" };
    case "closed":
      return null;
    case "nothing_running":
      return stoppedNotice(stopped);
    case "stopped":
      // The message says who stopped it, not what became of waiting input, nor
      // that the work may go on.
      return stopped.turnAlone || stopped.othersWait || stopped.cancelled > 0
        ? stoppedNotice(stopped)
        : null;
  }
}

/**
 * The buttons of a session's progress message, for someone `admit` takes
 * Slack input from there; null for any other button. The message itself shows
 * what came of a press on the outbox's next pass, so only what it cannot say
 * is told, and to the presser alone.
 */
export function createWorkPress(
  deps: WorkPressDeps,
  host: {
    admit(
      pressed: Pressed,
      value: SlackInteractionValue,
    ): Promise<{ caller: Caller } | { refused: string }>;
    tell(pressed: Pressed, said: SlackSaid): Promise<void>;
    /** Draws the message pressed again, as it stands now. */
    settle(pressed: Pressed, messageTs: string): Promise<void>;
    newRequestId(): string;
  },
) {
  const notice = (pressed: Pressed, said: SlackNotice) =>
    host.tell(pressed, slackNoticeSaid(pressed.locale, said));

  // The same stop the word is, judged by the session's own rule.
  const stop = async (
    stops: Pick<SessionStop, "stop">,
    pressed: Pressed,
    caller: Caller,
    sessionId: string,
  ): Promise<string> => {
    const stopped = await stops.stop(caller, sessionId, {
      idempotencyKey: `slack-stop:press:${host.newRequestId()}`,
    });
    const said = workStopNotice(stopped);
    if (said !== null) await notice(pressed, said);
    switch (stopped.outcome) {
      case "not_permitted":
      case "view_only":
      case "restricted":
        return `refused:${stopped.outcome}`;
      case "closed":
      case "stopped":
        return `work_${stopped.outcome}`;
      case "nothing_running":
        return stopped.outcome;
    }
  };

  const close = async (
    tasks: Pick<TaskClose, "close">,
    pressed: Pressed,
    caller: Caller,
    sessionId: string,
    reason: RequesterCloseReason,
  ): Promise<string> => {
    const outcome = await tasks.close(caller, sessionId, reason);
    if (outcome === "not_permitted") {
      await notice(pressed, { message: "taskCloseNotPermitted" });
      return "refused:not_permitted";
    }
    if (outcome === "refused") await notice(pressed, { message: "failed" });
    return `task_${outcome}`;
  };

  // Whatever comes of it is told by the pass that asks Slack, but for what is
  // known now.
  const move = async (
    codeChannels: Pick<CodeChannelStore, "ask">,
    pressed: Pressed,
    caller: Caller,
    sessionId: string,
  ): Promise<string> => {
    const asked = await codeChannels.ask({
      sessionId,
      requestedBy: caller.actor?.userId ?? null,
      slackUserId: pressed.userId,
      locale: pressed.locale,
    });
    await notice(pressed, {
      message:
        asked.outcome === "refused"
          ? CODE_CHANNEL_REFUSAL_NOTICE[asked.reason]
          : asked.outcome === "there"
            ? "codeChannelThere"
            : asked.outcome === "nested"
              ? "codeChannelNested"
              : "codeChannelOpening",
    });
    return asked.outcome === "refused"
      ? `refused:code_channel_${asked.reason}`
      : `code_channel_${asked.outcome}`;
  };

  const goOn = async (
    pausedWork: PausedWorkContinuer,
    pressed: Pressed,
    caller: Caller,
    sessionId: string,
    messageTs: string,
  ): Promise<string> => {
    try {
      const went = await pausedWork(caller, {
        sessionId,
        channelId: pressed.channelId,
        messageTs,
        slackUserId: pressed.userId,
      });
      await host.settle(pressed, messageTs);
      return `work_${went}`;
    } catch (error) {
      const refused = workContinueRefusal(error);
      if (refused === null) throw error;
      await notice(pressed, refused);
      return `refused:${refused.message}`;
    }
  };

  return async (
    pressed: Pressed,
    actionId: string,
    value: SlackInteractionValue,
    messageTs: string,
  ): Promise<string | null> => {
    if (actionId === SLACK_INTERACTION_ACTIONS.workContinue) {
      if (deps.pausedWork === undefined) return "ignored";
      const admitted = await host.admit(pressed, value);
      return "refused" in admitted
        ? `refused:${admitted.refused}`
        : goOn(deps.pausedWork, pressed, admitted.caller, value.s, messageTs);
    }
    if (actionId === SLACK_INTERACTION_ACTIONS.codeChannelOpen) {
      if (deps.codeChannels === undefined) return "ignored";
      const admitted = await host.admit(pressed, value);
      return "refused" in admitted
        ? `refused:${admitted.refused}`
        : move(deps.codeChannels, pressed, admitted.caller, value.s);
    }
    const reason = CLOSES[actionId];
    if (
      reason === undefined &&
      actionId !== SLACK_INTERACTION_ACTIONS.workStop
    ) {
      return null;
    }
    const { stops, tasks } = deps;
    if ((reason === undefined ? stops : tasks) === undefined) return "ignored";
    const admitted = await host.admit(pressed, value);
    if ("refused" in admitted) return `refused:${admitted.refused}`;
    if (reason === undefined) {
      return stops === undefined
        ? "ignored"
        : stop(stops, pressed, admitted.caller, value.s);
    }
    return tasks === undefined
      ? "ignored"
      : close(tasks, pressed, admitted.caller, value.s, reason);
  };
}
