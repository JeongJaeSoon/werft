import { readMessageOrigin } from "@werft-ai/platform";
import {
  handOffTurnEnded,
  lockedDeletedSource,
  newTurnSources,
  takeSlackTurnInput,
  taskRequestInput,
} from "../conversations/index.ts";
import type { SessionInputParticipation } from "../sessions/index.ts";
import {
  channelEmergencyStopped,
  emergencyStopHolds,
  lockChannelBindingsBeforeSession,
} from "./emergency-stop-hold.ts";
import { m1GateOpenForWrite } from "./m1-judgments.ts";

/**
 * Slack's part in the acceptance of a session's input: the checks, locks and
 * rows the acceptance had for an input from Slack, each where it was.
 */
export const slackSessionInputParticipation: SessionInputParticipation = {
  // A Slack message's origin only: another surface's place is none that
  // turns.slack_message may hold.
  readOrigin(origin) {
    const read = readMessageOrigin(origin);
    return read === null
      ? null
      : {
          slackMessage: read.message,
          slackInput: read.intake.topic,
          sources: read.intake.sources,
        };
  },

  async startRefused(tx, { workspaceId, releaseId, from }) {
    const message = from.slackMessage;
    if (message === undefined) return null;
    // A Slack message deleted before its session was made makes none,
    // nor, for a task, any message its conversation turn read.
    if (
      workspaceId &&
      (await lockedDeletedSource(tx, {
        workspaceId,
        sessionId: null,
        throughTurn: null,
        sources: from.taskSources ?? {
          direct: [
            {
              team_id: message.team_id,
              channel_id: message.channel_id,
              ts: message.ts,
            },
          ],
          inherited: [],
        },
      })) !== null
    ) {
      return "source_deleted";
    }
    // The binding's lock is the last this refusal takes.
    if (
      releaseId !== undefined &&
      (await channelEmergencyStopped(tx, {
        releaseId,
        teamId: message.team_id,
        channelId: message.channel_id,
      }))
    ) {
      return "emergency_stopped";
    }
    return null;
  },

  async startSources(tx, { sessionId, from }) {
    // A task's first input carries what its conversation turn read.
    return from.taskSources !== undefined
      ? from.taskSources
      : await newTurnSources(tx, {
          sessionId,
          slackMessage: from.slackMessage ?? null,
        });
  },

  async handedOnEnded(tx, from) {
    return (
      from.conversationTurnId !== undefined &&
      (await handOffTurnEnded(tx, from.conversationTurnId))
    );
  },

  async lockBeforeSession(tx, { sessionId, from }) {
    if (
      from.slackInput?.judgment !== undefined &&
      from.slackMessage !== undefined
    ) {
      await lockChannelBindingsBeforeSession(tx, {
        sessionId,
        channelId: from.slackMessage.channel_id,
      });
    }
  },

  // An admin stopped the agent in the session's channel: nothing goes in, a
  // continuation included, until the channel is on again.
  sessionHeld: emergencyStopHolds,

  async inputSources(tx, { workspaceId, sessionId, from }) {
    // The turn would carry a source Slack deleted: its own message, one an
    // earlier turn of the session came from, or one the conversation turn
    // that handed it on read.
    const sources = await newTurnSources(tx, {
      sessionId,
      slackMessage: from?.slackMessage ?? null,
      carried: from?.carriedSources ?? null,
    });
    if (
      workspaceId !== null &&
      (await lockedDeletedSource(tx, {
        workspaceId,
        sessionId,
        sources,
        throughTurn: null,
      })) !== null
    ) {
      return { deleted: true };
    }
    return { deleted: false, sources };
  },

  /** Takes a Slack turn's message as its topic's input, beside the turn. */
  async takeInput(tx, { workspaceId, agentOf, sessionId, sequence, from }) {
    const { slackInput, slackMessage } = from;
    if (slackInput === undefined || slackMessage === undefined) return;
    const agentId = await agentOf();
    if (!workspaceId || agentId === null) {
      throw new Error("a Slack input needs its session's workspace and agent");
    }
    // M1's judgment is asked for only past the whole gate, in the turn's own
    // transaction under the agent's lock (a1/J5).
    const judgment =
      slackInput.judgment !== undefined &&
      (await m1GateOpenForWrite(tx, {
        workspaceId,
        agentId,
        teamId: slackMessage.team_id,
        channelId: slackMessage.channel_id,
      }))
        ? slackInput.judgment
        : undefined;
    await takeSlackTurnInput(
      tx,
      { workspaceId, agentId, teamId: slackMessage.team_id },
      {
        topicId: slackInput.topicId,
        channelId: slackMessage.channel_id,
        ts: slackMessage.ts,
        turn: { sessionId, sequence },
        engagement: slackInput.engagement,
        ...(judgment === undefined ? {} : { judgment }),
        ...(slackInput.carried === undefined
          ? {}
          : { carried: slackInput.carried }),
        ...(slackInput.ownInboundEventId === undefined
          ? {}
          : { ownInboundEventId: slackInput.ownInboundEventId }),
      },
    );
  },

  async taskInput(tx, { releaseId, from }) {
    if (from.slackMessage === undefined) {
      throw new Error("a task session needs the Slack message it came from");
    }
    return taskRequestInput(tx, {
      agentReleaseId: releaseId,
      message: from.slackMessage,
    });
  },
};
