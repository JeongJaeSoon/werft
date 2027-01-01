/** How long a channel Slack says nothing of is asked about again. */
const PLACE_UNKNOWN_FOR_MS = 10 * 60_000;

/** What a person said of using their own account for a thread's work. */
type Chosen = "allow" | "review" | "decline";

/**
 * Whether what they last chose in the thread lets their account be used for
 * its work: `review` too, which only holds what would be posted for them.
 */
export const ownAccountAllowed = (chosen: string | null): boolean =>
  chosen === "allow" || chosen === "review";

/** What is known of a channel thread whose work needs its asker's account. */
type OwnAccountNeed = {
  /** Whether anyone is to be asked there at all. */
  askable: boolean;
  /** Whether only people of the company read the channel. */
  place: "internal" | "external" | "unconfirmed" | "stale";
  /** Whether the person has an account of the server that works. */
  connected: boolean;
  /** What they last chose of the server in this thread. */
  chosen: Chosen | null;
  /** They were asked to connect the account and since have. */
  connectedSince: boolean;
  /** Since the work said it needs the account. */
  waitedMs: number;
};

/** What is done about it; `choice` is what they chose here before. */
export type OwnAccountStep =
  | {
      step: "drop" | "wait" | "ask_to_connect" | "ask_to_use" | "tell_declined";
    }
  | { step: "as_before"; choice: Exclude<Chosen, "decline"> };

/**
 * A person's own account serves a channel's work only once they said so there:
 * they are asked, unless they chose in the thread before. Not where another
 * organization reads, nor while that is not known.
 */
export function ownAccountStep(need: OwnAccountNeed): OwnAccountStep {
  if (!need.askable || need.place === "external") return { step: "drop" };
  if (need.place !== "internal") {
    return {
      step:
        !need.connectedSince && need.waitedMs > PLACE_UNKNOWN_FOR_MS
          ? "drop"
          : "wait",
    };
  }
  if (need.connectedSince) {
    // Connecting it is no word to use it here: that is asked now.
    return { step: need.connected ? "ask_to_use" : "wait" };
  }
  if (need.chosen === "decline") return { step: "tell_declined" };
  if (!need.connected) return { step: "ask_to_connect" };
  return need.chosen === null
    ? { step: "ask_to_use" }
    : { step: "as_before", choice: need.chosen };
}
