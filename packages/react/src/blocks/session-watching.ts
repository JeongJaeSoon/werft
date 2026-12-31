import type { StatusDotStatus } from "@werft-ai/ui";
import type { ReactNode } from "react";

/** One thing the session watches, as a row of its log. */
export interface SessionWatchRow {
  readonly id: string;
  /** When it was set. */
  readonly at: string;
  readonly what: string;
  readonly status: { readonly dot: StatusDotStatus; readonly label: string };
  /** When it goes on, stopped or ended, then why. */
  readonly meta: readonly string[];
  /** Who asked for it, when the reader may know. */
  readonly by?: string | undefined;
}

/** A reminder that went to the session's thread: a line of its chat. */
export interface SessionReminder {
  readonly id: string;
  readonly at: string;
  readonly text: string;
}

/**
 * What the session set to come back to, in the host's words: threads to look
 * at again and pull requests it waits on. The host reads it, since the
 * server lists what of it the reader may see apart from the session.
 */
export interface SessionWatching {
  readonly rows: readonly SessionWatchRow[];
  readonly reminders: readonly SessionReminder[];
  /** What a turn no person asked for went on from, by the turn's id. */
  readonly continued: ReadonlyMap<string, string>;
  /** Whether the work itself waits: for a pull request, a reply or a time. */
  readonly waits?: boolean;
  /** What is still open, at the chat's end. */
  readonly card?: ReactNode;
}
