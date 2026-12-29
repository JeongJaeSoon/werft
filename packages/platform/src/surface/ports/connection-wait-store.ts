import type { SlackMessageRef, UserLocale } from "@werft-ai/contracts";
import type { AccountAskPlace } from "./account-ask-pass-store.ts";

/** Work whose account is there now, for going on with it. */
export type ConnectionWaitDue = AccountAskPlace & {
  appId: string;
  /** What the agent runs now; null when it has none. */
  releaseId: string | null;
  sessionId: string;
  /** The session's link to where it answers now. */
  linkId: string;
  /** The post the work was asked with: another's, where the person had it continued. */
  message: SlackMessageRef;
  /** The person's language. */
  locale: UserLocale | null;
  /** A connection that had ended is back; false for a first one. */
  again: boolean;
};

export type ConnectionWaitStore = {
  /**
   * Waits whose account is there, and those taken up and not done, the oldest
   * first. Those of a day ago are ended.
   */
  due(limit: number): Promise<string[]>;
  /**
   * Takes the wait up, to go on with once, however often it is asked. Null
   * when nothing goes on: its session is over or out of sight, a person stopped
   * the work at any of its turns, no account it would use is there, or other
   * work began since, of which its person alone is told.
   */
  takeUp(id: string): Promise<ConnectionWaitDue | null>;
  /** Nothing is left to do for it: its work went on, or does not after all. */
  end(id: string, as: "went_on" | "ended"): Promise<void>;
};
