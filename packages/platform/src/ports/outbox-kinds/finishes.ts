import type { SurfaceOutboxKindRows } from "./kind.ts";

export const finishKinds = {
  /**
   * Werft's own line, with a link and nothing of the work, telling a person who
   * put the bell on a message that asked for work that it is done, in their
   * direct message with the agent (`channelId` is their Slack user id,
   * `threadTs` ""), with no session. It goes only while they may read the
   * channel the message is in and the work has not left its thread there
   * (`body.finished`), once per message and person (`finishDmKey`).
   */
  finish_dm: {
    send: "direct",
    aiLabelled: false,
    look: "notice",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type FinishBody = {
  /**
   * On a `finish_dm`: the channel its work was asked in, and the session it
   * went on in, if any, whose thread there is checked again before it goes.
   */
  finished?: { channel_id: string; session_id?: string };
};
