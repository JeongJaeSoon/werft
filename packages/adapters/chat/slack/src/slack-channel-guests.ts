import {
  SLACK_PEOPLE_KINDS_MAX_AGE_MS,
  type SlackUserKind,
  slackUserKindOf,
} from "@werft-ai/contracts";
import type {
  ChannelMemberStore,
  SurfacePeopleKindStore,
} from "@werft-ai/platform";
import type { SlackChannelRef } from "./slack-channel-members.ts";
import {
  SlackApiError,
  type SlackPeopleDirectoryApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/**
 * Whether anyone in a channel is a guest or of another organization.
 * `unknown` whenever that cannot be told, and a caller takes it as `present`.
 */
export type ChannelGuests = "absent" | "present" | "unknown";

/** A channel of one install, and the Slack team the install is in. */
export type SlackGuestQuestion = SlackChannelRef & { teamId: string };

// Kinds this close to their max age still answer and are read again behind.
const REFRESH_AHEAD_MS = 10 * 60_000;
// An install whose read failed is not read again for this long.
const READ_FAILED_HOLD_MS = 60_000;
// How long a caller that can wait does, for the lists it needs.
const SLACK_GUESTS_WAIT_MS = 5_000;

/**
 * Every person of the install's team, page after page, as `slackUserKindOf`
 * tells them. A 429 waits out its Retry-After and asks the same page again;
 * a read past `SLACK_PEOPLE_KINDS_MAX_AGE_MS`, or a cursor that stops moving,
 * ends with no list, since a list cut short would hide a guest.
 */
export async function readPeoplePages(
  slack: SlackPeopleDirectoryApi,
  token: string,
  teamId: string,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> },
): Promise<Map<string, SlackUserKind> | "cursor_stalled" | "too_long"> {
  const began = clock.now();
  const people = new Map<string, SlackUserKind>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    let page: Awaited<ReturnType<SlackPeopleDirectoryApi["listPeople"]>>;
    try {
      page = await slack.listPeople(token, cursor);
    } catch (error) {
      if (!(error instanceof SlackRateLimitedError)) throw error;
      const waitMs = error.retryAfterSeconds * 1000;
      if (clock.now() + waitMs - began >= SLACK_PEOPLE_KINDS_MAX_AGE_MS) {
        return "too_long";
      }
      await clock.sleep(waitMs);
      continue;
    }
    const before = people.size;
    for (const person of page.people) {
      people.set(person.id, slackUserKindOf(person, teamId));
    }
    cursor = page.nextCursor;
    if (cursor === null) return people;
    if (people.size === before || cursors.has(cursor)) return "cursor_stalled";
    cursors.add(cursor);
    if (clock.now() - began >= SLACK_PEOPLE_KINDS_MAX_AGE_MS) return "too_long";
  }
}

/**
 * The channel guest check: the channel's cached member list against the
 * install's people kinds. Never waits on Slack: a member list missing is
 * filled through `fillMembers`, and kinds missing or older than
 * `SLACK_PEOPLE_KINDS_MAX_AGE_MS` are read in the background in this
 * process, one read per install at a time; meanwhile the answer is `unknown`.
 */
export function createSlackChannelGuests(deps: {
  members: Pick<ChannelMemberStore, "cached">;
  /** Reads a channel's member list in the background. */
  fillMembers(ref: SlackChannelRef): void;
  people: SurfacePeopleKindStore;
  slack: SlackPeopleDirectoryApi;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
  /**
   * A failure of Werft's own store, rethrown rather than read as unknown, so
   * the caller answers it undecided.
   */
  storageUnavailable?: (error: unknown) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}) {
  const now = deps.now ?? Date.now;
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const reads = new Map<string, Promise<void>>();
  const failedUntil = new Map<string, number>();

  const warn = (
    question: SlackGuestQuestion,
    reason: string,
    error?: unknown,
  ) =>
    deps.logger.warn("Slack channel guests unknown", {
      event: "slack.channel_guests.unknown",
      reason,
      workspace_id: question.workspaceId,
      agent_id: question.agentId,
      channel_id: question.channelId,
      ...(error instanceof SlackApiError ? { slack_error: error.code } : {}),
    });

  async function readPeople(
    question: SlackGuestQuestion,
    startedAt: Date,
  ): Promise<string | null> {
    const token = await deps.botToken(question.workspaceId, question.agentId);
    if (token === null) return "no_bot_token";
    const read = await readPeoplePages(deps.slack, token, question.teamId, {
      now,
      sleep,
    });
    if (typeof read === "string") return read;
    const kept = await deps.people.rememberRead(
      question.installationId,
      [...read].map(([slackUserId, kind]) => ({ slackUserId, kind })),
      startedAt,
    );
    return kept === "kept" ? null : kept;
  }

  function refresh(question: SlackGuestQuestion, startedAt: Date): void {
    const key = question.installationId;
    const held = failedUntil.get(key);
    if (reads.has(key) || (held !== undefined && held > now())) return;
    failedUntil.delete(key);
    const run = readPeople(question, startedAt)
      .catch((error: unknown) => {
        warn(question, "read_failed", error);
        return "read_failed";
      })
      .then((failed) => {
        if (failed === null) return;
        if (failed !== "read_failed") warn(question, failed);
        failedUntil.set(key, now() + READ_FAILED_HOLD_MS);
      })
      .finally(() => reads.delete(key));
    reads.set(key, run);
  }

  async function guests(question: SlackGuestQuestion): Promise<ChannelGuests> {
    try {
      const list = await deps.members.cached(
        question.installationId,
        question.channelId,
      );
      if (list.memberIds === null) {
        deps.fillMembers(question);
        return "unknown";
      }
      if (list.memberIds.length === 0) return "unknown";
      const known = await deps.people.kindsOf(
        question.installationId,
        list.memberIds,
      );
      const age =
        known.readAt === null
          ? null
          : known.checkedAt.getTime() - known.readAt.getTime();
      if (age === null || age >= SLACK_PEOPLE_KINDS_MAX_AGE_MS) {
        refresh(question, known.checkedAt);
        return "unknown";
      }
      if (age >= SLACK_PEOPLE_KINDS_MAX_AGE_MS - REFRESH_AHEAD_MS) {
        refresh(question, known.checkedAt);
      }
      const kinds = list.memberIds.map((id) => known.kinds.get(id));
      if (kinds.some((kind) => kind === "guest" || kind === "external")) {
        return "present";
      }
      // Someone the kinds do not know, a joiner whose event was lost, may be
      // a guest.
      return kinds.includes(undefined) ? "unknown" : "absent";
    } catch (error) {
      if (deps.storageUnavailable?.(error)) throw error;
      warn(question, "failed", error);
      return "unknown";
    }
  }

  async function idle(): Promise<void> {
    while (reads.size > 0) await Promise.all([...reads.values()]);
  }

  return {
    guests,
    /** Settles once no background read is running. */
    idle,
    /**
     * `guests` for a caller that can wait: an `unknown` whose lists are being
     * read is asked again once they are in, for `waitMs` in all.
     * `membersIdle` settles once the member lists being read are in.
     */
    async settledGuests(
      question: SlackGuestQuestion,
      membersIdle: () => Promise<void>,
      waitMs = SLACK_GUESTS_WAIT_MS,
    ): Promise<ChannelGuests> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let late = false;
      const deadline = new Promise<void>((done) => {
        timer = setTimeout(() => {
          late = true;
          done();
        }, waitMs);
      });
      try {
        let answer = await guests(question);
        // The first read brings the members, the second the people's kinds.
        for (let read = 0; read < 2 && answer === "unknown" && !late; read++) {
          await Promise.race([Promise.all([membersIdle(), idle()]), deadline]);
          answer = await guests(question);
        }
        return answer;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export type SlackChannelGuests = ReturnType<typeof createSlackChannelGuests>;
