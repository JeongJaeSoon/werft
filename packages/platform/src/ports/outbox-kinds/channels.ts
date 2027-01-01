import type { SurfaceOutboxKindRows } from "./kind.ts";

export const channelKinds = {
  /**
   * The one line telling a channel the agent reads it, once per agent, channel
   * and notice version that asked for approval, outside any thread (`threadTs`
   * "").
   */
  channel_notice: {
    send: "direct",
    aiLabelled: true,
    look: "notice",
    underStop: "ends",
  },
  /**
   * The one line telling a channel that turned public that who sees its
   * sessions widened, with no session, at the top of the channel (`threadTs`
   * ""), keyed once per agent, channel and the event or operator run that
   * widened them; the one telling a channel that a guest paused its agent
   * account, keyed once per pause; and the one telling a private channel that a
   * person moved memory learned in it out of its folder or back, keyed once per
   * move and channel.
   */
  channel_scope_notice: {
    send: "direct",
    aiLabelled: true,
    look: "notice",
    underStop: "ends",
  },
  /**
   * Werft's own line, in the thread of a proposal, telling that a person set
   * its channel to "only when mentioned", with no session (`body.binding_id`
   * names the binding its [Undo] changes back). Keyed once per change
   * (`listenChangeKey`); it is edited, not replaced, when undone.
   */
  listen_change: {
    send: "direct",
    aiLabelled: false,
    look: "notice",
    underStop: "ends",
  },
  /**
   * The one line telling a channel its agent was stopped in an emergency,
   * outside any thread (`threadTs` ""), with no session, or in a mention's
   * thread, that the task it asked for was cancelled by a stop; the only rows
   * the channel takes while it is stopped.
   */
  emergency_stop_notice: {
    send: "direct",
    aiLabelled: true,
    look: "notice",
    underStop: "goes",
  },
} as const satisfies SurfaceOutboxKindRows;

export type ChannelBody = {
  /** On a `listen_change`: the binding its [Undo] names. */
  binding_id?: string;
};
