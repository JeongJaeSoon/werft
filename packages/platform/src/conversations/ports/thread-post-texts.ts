import type { SourcePlace } from "../source-sets.ts";

/**
 * A chat post's text as the chat holds it now: `loading` while a slow read
 * goes on, `unavailable` when the chat could not be read or would not say,
 * `deleted` when the thread was read and the post is no longer in it,
 * `not_loaded` when the thread runs on past what one read goes through
 * before the post: asking of fewer posts at once reads it.
 */
export type ThreadPostText =
  | { state: "read"; text: string }
  | {
      state: "loading" | "unavailable" | "deleted" | "not_loaded";
      /**
       * Set on `unavailable` when it will stay so: the app can no longer read
       * the channel, or the post is a guest's or another organization's.
       */
      why?: "no_access" | "outsider";
    };

/**
 * People's posts in one chat thread, read from the chat each time and never
 * stored. The caller names only a thread and posts it was allowed to read;
 * nothing here judges who may read them.
 */
export interface ThreadPostTexts {
  /** Keyed by each post's ts. */
  texts(input: {
    workspaceId: string;
    agentId: string;
    thread: SourcePlace;
    /** Werft's rows hold the thread to be a one-to-one DM, as the reader's `dm`. */
    dm: boolean;
    /** `sentAt`: when Werft took it, an ISO timestamp. */
    posts: { ts: string; sentAt: string }[];
  }): Promise<Map<string, ThreadPostText>>;
}
