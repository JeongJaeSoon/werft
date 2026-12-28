import type {
  SlackNotice,
  SlackNoticePart,
  SlackRestartedItem,
  SlackSaid,
  UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceOutboxBody, SurfaceOutboxRow } from "@werft-ai/platform";

/**
 * A refusal the person who typed should see, alone, once per thread. The outbox
 * delivers it as an ephemeral message.
 */
export type SlackNoticeRecord = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  slackAppId: string;
  teamId: string;
  channelId: string;
  /** The thread's root ts, where the ephemeral answer goes; "" for the channel. */
  threadTs: string;
  slackUserId: string;
  /** The policy's reason, or the channel kind Slack's event disagreed on. */
  reason: string;
  notice: SlackNotice;
  /** Lines said after `notice`'s, in the same message; its link stays last. */
  more?: readonly SlackNoticePart[];
  /** `<installationId>:<surfaceRef>:<slackUserId>`: the same key, one notice. */
  onceKey: string;
  /** The language it is written in whoever reads it; absent, the reader's. */
  locale?: UserLocale;
  /**
   * What an agent's turn or a bot's post led to, not the answer to what a
   * person just did in Slack: an emergency stop of the agent ends it.
   */
  unasked?: true;
  /** Said in the thread instead when Slack will not show it to them alone. */
  threadIfRefused?: true;
  /**
   * The post it answers is in the channel itself: an ephemeral under it
   * stays unseen until the thread is opened, so it is shown in the channel.
   * `threadTs` still says where a `threadIfRefused` post goes.
   */
  aloneInChannel?: true;
  /**
   * Keyed as the thread line of the same `onceKey`: not said where that
   * line was, nor that line after it.
   */
  unlessThreadLine?: true;
};

/** A line everyone in the thread sees, once per `onceKey`. */
export type SlackThreadNoticeRecord = Omit<
  SlackNoticeRecord,
  "slackUserId" | "reason" | "aloneInChannel" | "unlessThreadLine"
> & {
  /** The thread's session when the agent has one there; null for none. */
  sessionId: string | null;
  /** The thread's link when it has one; null for none. */
  sessionLinkId: string | null;
  /**
   * The Slack user the line answers, whose linked user's language it is
   * written in, else the agent card's; absent, the deployment's.
   */
  readerSlackUserId?: string;
  /**
   * On the line of stopped work, written with its row: the earliest ts of
   * the replies it is said for, and the session's last turn then. `hidden`:
   * the line of a session the cleanup hides. `bots`: the line of a bot talk
   * that waited for a person.
   */
  held?: { fromTs: string; turns: number; hidden?: true; bots?: true };
  /** Posted as a connect card: the words over a button to `link_url`. */
  connectCard?: true;
  /** On a restart's line: what it ended, listed below with [Wait again]. */
  restarted?: { sessionId: string; items: SlackRestartedItem[] };
};

export interface SlackNoticeSink {
  record(notice: SlackNoticeRecord): Promise<void>;
  recordInThread(notice: SlackThreadNoticeRecord): Promise<void>;
  /**
   * The outbox row `recordInThread` writes, unwritten: for a write in
   * another one's transaction.
   */
  threadEntry(notice: SlackThreadNoticeRecord): Promise<SlackThreadNoticeEntry>;
}

/** A thread line's row: always Werft's own words. */
export type SlackThreadNoticeEntry = Omit<SurfaceOutboxRow, "kind" | "body"> & {
  kind: "failure_notice";
  body: SurfaceOutboxBody & SlackSaid & { from?: undefined };
};
