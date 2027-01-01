import type { SurfaceOutboxFrom } from "../surface-outbox-said.ts";

export type SurfaceOutboxLook = "answer" | "notice";

/**
 * What a kind is to a channel's sender. A new kind has to say all of it.
 */
export type SurfaceOutboxKindRow = {
  /**
   * The port a row goes through: `notify` a Notifiable, `decision` an
   * Approvable, `direct` the sender's own path.
   */
  send: "notify" | "decision" | "direct";
  /**
   * It goes out as the agent's own words, and so ends with the AI line; an
   * instruction and its mirror are a person's words under their name, and a
   * reaction is no post.
   */
  aiLabelled: boolean;
  /**
   * What an emergency stop over a row makes of it. `ends`: it does not go,
   * then or once the stop is over. `edits`: the same while Slack holds no post
   * of its message; an edit of one it holds goes, and puts up no post in its
   * place. `goes`: the stop's own line. A line of Werft's own of an `ends` kind
   * can be let through one by one (`under_stop`); the agent's words never are.
   */
  underStop: "ends" | "edits" | "goes";
} & (
  | {
      /**
       * Werft's own line, shown as one small grey line with no AI line, and
       * always under Werft's name.
       */
      look: "notice";
    }
  | {
      /**
       * Shown as the agent's message (a card keeps its own blocks either way).
       * A row's body can turn a single line to `notice` (`asWerftNotice`).
       */
      look: "answer";
      /** Whose name and face it goes out under. */
      from: SurfaceOutboxFrom;
    }
);

/** One feature's kinds. */
export type SurfaceOutboxKindRows = Record<string, SurfaceOutboxKindRow>;
