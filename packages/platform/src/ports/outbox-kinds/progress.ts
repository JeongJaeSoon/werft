import type { ProgressNoteText } from "@werft-ai/contracts";
import type { SurfaceOutboxKindRows } from "./kind.ts";

export const progressKinds = {
  /**
   * One update of a message edited in place (its `progressKey`): the first goes
   * as a new post, later ones edit it, at most one every
   * `SURFACE_PROGRESS_EDIT_INTERVAL_MS` and an install's edits one per
   * `SURFACE_PROGRESS_EDIT_SPACING_MS` on average, and an update a newer one
   * overtakes before it goes is dropped (`superseded`). A post Slack lost is
   * put up again once; after that the message stops (`progress_stopped`).
   */
  progress: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "edits",
  },
  /**
   * A look of a thread's one line on handed-on work, with no session, edited in
   * place as `progress` is (`progressKey`). `body` holds no words of the work:
   * what they are is read as it is sent.
   */
  handoff_line: {
    send: "direct",
    aiLabelled: false,
    look: "notice",
    underStop: "edits",
  },
} as const satisfies SurfaceOutboxKindRows;

export type ProgressBody = {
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
};
