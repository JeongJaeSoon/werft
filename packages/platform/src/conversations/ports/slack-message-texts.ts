import type { SourcePlace } from "../source-sets.ts";

/**
 * A Slack post's text as Slack holds it now: `loading` while a slow read
 * goes on, `unavailable` when Slack could not be read or would not say,
 * `deleted` when the thread was read and the post is no longer in it.
 */
export type SlackMessageText =
  | { state: "read"; text: string }
  | { state: "loading" | "unavailable" | "deleted" };

/**
 * People's Slack posts in one thread, read from Slack each time and never
 * stored. The caller names only a thread and posts it was allowed to read;
 * nothing here judges who may read them.
 */
export interface SlackMessageTexts {
  /** Keyed by each post's ts. */
  texts(input: {
    workspaceId: string;
    agentId: string;
    thread: SourcePlace;
    /** `sentAt`: when Werft took it, an ISO timestamp. */
    posts: { ts: string; sentAt: string }[];
  }): Promise<Map<string, SlackMessageText>>;
}
