import type { LookAroundPlaceNews } from "@werft-ai/contracts";
import type { SurfaceOutboxKindRows } from "./kind.ts";

export const lookAroundKinds = {
  /**
   * The one post at the top of a look-around routine's channel (`threadTs` "")
   * listing what its run proposed, when it proposed more than one, with no
   * session; keyed once per run. Each proposal's card then goes in its thread.
   * Ends with the AI line.
   */
  look_around_post: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
  /**
   * One proposal of a look-around run, its words over its [Start]
   * (`body.proposal_id`), with no session: in the run's post's thread, or, when
   * the run proposed it alone, at the top of the channel (`threadTs` ""). Keyed
   * once per proposal. Ends with the AI line.
   */
  look_around_proposal: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type LookAroundBody = {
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
};
