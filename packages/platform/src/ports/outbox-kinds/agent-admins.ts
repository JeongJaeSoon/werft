import type { SurfaceOutboxKindRows } from "./kind.ts";

export const agentAdminKinds = {
  /**
   * Werft's own line to one manager of an agent in their direct message with
   * the agent (`channelId` is their Slack user id, `threadTs` ""), with a link
   * to the session it is about (`body.session_id`; the row has no `sessionId`,
   * see there). No request waits behind it, so it goes while that person is
   * still the agent's manager and nothing more. Keyed once per agent, person
   * and run of lowered launches (`isolationLoweredDmKey`), once per person and
   * guest pause of a channel's agent account, or once per person and window of
   * a session (`sessionSignalsDmKey`), which names the session only to who is
   * sure to be able to open it. The one telling a person that the addresses
   * they asked for were cancelled or decided goes to them as the asker, an
   * owner still or not (`addressRequestsCancelledDmKey`,
   * `addressRequestsDecidedDmKey`).
   */
  agent_admin_dm: {
    send: "notify",
    aiLabelled: false,
    look: "notice",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type AgentAdminBody = {
  /**
   * On an `agent_admin_dm` about a channel's agent account: the agent whose
   * channel settings its link opens.
   */
  channels_agent_id?: string;
  /**
   * On an `agent_admin_dm` that a repository file turned Docker on: the agent
   * its [Block] names and its link opens.
   */
  docker_agent_id?: string;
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
};
