import type { AuditAuthorKind } from "@werft-ai/contracts";
import type { SourcePlace } from "../source-sets.ts";
import type {
  ConversationThreadRead,
  ConversationThreadReader,
} from "./conversation-read-tool-store.ts";

/**
 * A chat post's text as the chat holds it now: `loading` while a slow read
 * goes on, `unavailable` when the chat could not be read or would not say,
 * `deleted` when the thread was read and the post is no longer in it,
 * `not_loaded` when the thread runs on past what one read goes through
 * before the post: asking of fewer posts at once reads it.
 */
export type ThreadPostText =
  | {
      state: "read";
      text: string;
      /** Set by an audit read alone, which leaves no author out. */
      authorKind?: AuditAuthorKind;
    }
  | {
      state: "loading" | "unavailable" | "deleted" | "not_loaded";
      /** Set on `unavailable` when the app can no longer read the channel. */
      why?: "no_access";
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

export type AuditThreadPost = {
  ts: string;
  text: string;
  /** Null for a post of a bot's own. */
  authorKind: AuditAuthorKind | null;
};

/**
 * Reads a chat thread whoever wrote in it and whoever shares its channel, for
 * an audit read alone. It is no `ConversationThreadReader`, so what it reads
 * cannot be handed to a turn's tools.
 */
export interface AuditThreadReader {
  readEveryone(
    input: Omit<
      Parameters<ConversationThreadReader["read"]>[0],
      "dm" | "continued"
    >,
  ): Promise<
    | { outcome: "read"; posts: AuditThreadPost[]; next?: string }
    | Extract<
        ConversationThreadRead,
        { outcome: "rate_limited" | "unavailable" }
      >
  >;
}
