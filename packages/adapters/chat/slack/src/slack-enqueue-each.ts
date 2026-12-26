import type {
  SurfaceOutboxClaim,
  SurfaceOutboxEntry,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import {
  faultOf,
  orderedThread,
  rowErrorWaitMs,
  SLACK_ROW_ERROR_MAX_MS,
} from "./slack-row-errors.ts";

/**
 * The posts whose enqueue threw, by the key their row would have. The role's,
 * kept across its passes: such a post has no row to keep its times in, so a
 * role that starts again times it anew.
 */
export type SlackEnqueueErrors = {
  held: Map<
    string,
    { step: string; since: number; until: number; thread: string | null }
  >;
  /** Threads whose held post went in this pass, and since when it had thrown. */
  wentIn: Map<string, number>;
  /** How many due posts each step passed over last, to read as many more. */
  passedOver: Map<string, number>;
  /** Lines that go beside a turn's answer, which no read finds again. */
  notes: Map<string, SurfaceOutboxEntry>;
};

export const createSlackEnqueueErrors = (): SlackEnqueueErrors => ({
  held: new Map(),
  wentIn: new Map(),
  passedOver: new Map(),
  notes: new Map(),
});

/**
 * Whether a claimed row is to wait for a post of its thread that threw before
 * the row was queued: while that post is held, an hour at most, and through the
 * pass it goes in at last, so that it is sent first. Of that pass, `passMs`
 * old, the rows queued in it go.
 */
export function behindHeldPost(
  errors: Pick<SlackEnqueueErrors, "held" | "wentIn">,
  claim: SurfaceOutboxClaim,
  now: number,
  passMs: number,
): boolean {
  const thread = orderedThread(claim);
  const queuedForMs = claim.queuedForMs;
  if (thread === null || queuedForMs === undefined) return false;
  for (const post of errors.held.values()) {
    const threwForMs = now - post.since;
    if (
      post.thread === thread &&
      queuedForMs < threwForMs &&
      threwForMs < SLACK_ROW_ERROR_MAX_MS
    ) {
      return true;
    }
  }
  const since = errors.wentIn.get(thread);
  return (
    since !== undefined && queuedForMs < now - since && queuedForMs > passMs
  );
}

// More than these are not read past: were every post to throw, each pass
// would read them all again.
const PASSED_OVER_MAX = 100;

type SlackEnqueueStep<T> = {
  name: string;
  limit: number;
  /** What is due, in order; with `after`, what comes past it. */
  read(limit: number, after: T | undefined): Promise<readonly T[]>;
  /** How many pages to read while they fill no `limit`; one unless given. */
  pages?: number;
  /** The row a post given up on leaves, so it is not found due again. */
  endsAs(item: T): SurfaceOutboxEntry;
  /** Whether a row went in. */
  put(item: T): Promise<boolean>;
  /** What giving up on it takes besides the row. */
  end?(item: T): Promise<unknown>;
};

/** Puts in what a step finds due, and returns how many rows went in. */
export type SlackEnqueueEach = <T>(
  step: SlackEnqueueStep<T>,
) => Promise<number>;

/** The row a due post ends as: of its key and place, without its words. */
export const endedRow = (
  due: {
    workspaceId: string;
    agentId: string;
    slackAppId: string;
    installationId: string;
    /** None: the person's DM was not opened yet. */
    channelId?: string;
    /** None: the channel's top. */
    threadTs?: string;
    sessionId?: string;
    sessionLinkId?: string;
    locale?: SurfaceOutboxEntry["body"]["locale"] | null;
  },
  row: Pick<SurfaceOutboxEntry, "kind" | "dedupeKey"> &
    Partial<SurfaceOutboxEntry>,
): SurfaceOutboxEntry => ({
  workspaceId: due.workspaceId,
  agentId: due.agentId,
  appId: due.slackAppId,
  installationId: due.installationId,
  channelId: due.channelId ?? "",
  threadTs: due.threadTs ?? "",
  surfaceUserId: null,
  sessionId: due.sessionId ?? null,
  sessionLinkId: due.sessionLinkId ?? null,
  body: { text: "", ...(due.locale == null ? {} : { locale: due.locale }) },
  givenUp: true,
  ...row,
});

/**
 * For one pass: each post of a step on its own, as a queued row is sent. One
 * that throws is tried again until it has thrown for `SLACK_ROW_ERROR_MAX_MS`,
 * the later ones of its thread behind it, and then given up on. A step whose
 * read throws puts nothing in this pass. An error of the store as a whole is
 * thrown on.
 */
export function slackEnqueueEach(deps: {
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  errors: SlackEnqueueErrors;
  /** Tells the thread of a post given up on, where there are words for it. */
  tell: (ended: SurfaceOutboxEntry) => Promise<void>;
  storeDown?: ((error: unknown) => boolean) | undefined;
  logger: Pick<SlackInboxLogger, "warn">;
  now: () => number;
}): SlackEnqueueEach {
  const { held, wentIn, passedOver } = deps.errors;
  const { logger, now } = deps;
  wentIn.clear();
  const orThrow = (error: unknown) => {
    if (deps.storeDown?.(error)) throw error;
    return faultOf(error);
  };
  const waits = (row: SurfaceOutboxEntry): boolean => {
    const until = held.get(row.dedupeKey)?.until;
    if (until !== undefined && now() < until) return true;
    const thread = orderedThread(row);
    if (thread === null) return false;
    for (const [key, other] of held) {
      if (key !== row.dedupeKey && other.thread === thread) return true;
    }
    return false;
  };
  return async <T>(step: SlackEnqueueStep<T>) => {
    const { name, limit, pages = 1 } = step;
    // Whether it is to be tried again.
    const threw = async (
      item: T,
      row: SurfaceOutboxEntry,
      error: unknown,
    ): Promise<boolean> => {
      const post = {
        step: name,
        kind: row.kind,
        channel_id: row.channelId,
        key: row.dedupeKey,
      };
      logger.warn("Slack post not queued", { ...post, ...orThrow(error) });
      const since = held.get(row.dedupeKey)?.since ?? now();
      const threwForMs = now() - since;
      if (threwForMs >= SLACK_ROW_ERROR_MAX_MS) {
        // First, so a pass that dies between leaves none untold.
        try {
          await deps.tell(row);
        } catch (untellable) {
          logger.warn("Slack thread not told of a post given up", {
            ...post,
            ...orThrow(untellable),
          });
        }
        try {
          await step.end?.(item);
          await deps.outbox.enqueue(row);
          held.delete(row.dedupeKey);
          return false;
        } catch (again) {
          logger.warn("Slack post given up not recorded", {
            ...post,
            ...orThrow(again),
          });
        }
      }
      held.set(row.dedupeKey, {
        step: name,
        since,
        until: now() + rowErrorWaitMs(threwForMs),
        thread: row.kind === "progress" ? null : orderedThread(row),
      });
      return true;
    };

    const asked = limit + Math.min(passedOver.get(name) ?? 0, PASSED_OVER_MAX);
    const found = new Set<string>();
    let enqueued = 0;
    let passed = 0;
    let after: T | undefined;
    let readAll = false;
    for (let page = 0; page < pages && !readAll; page += 1) {
      let due: readonly T[];
      try {
        due = await step.read(asked, after);
      } catch (error) {
        logger.warn("Slack posts to queue not read", {
          step: name,
          ...orThrow(error),
        });
        return enqueued;
      }
      for (const item of due) {
        after = item;
        const row = step.endsAs(item);
        found.add(row.dedupeKey);
        if (waits(row)) {
          passed += 1;
          continue;
        }
        try {
          if (await step.put(item)) {
            enqueued += 1;
            const hold = held.get(row.dedupeKey);
            if (hold?.thread) wentIn.set(hold.thread, hold.since);
          }
          held.delete(row.dedupeKey);
        } catch (error) {
          if (await threw(item, row, error)) passed += 1;
        }
      }
      readAll = due.length < asked;
      if (enqueued >= limit) break;
    }
    passedOver.set(name, passed);
    // No longer due, as when its request was answered on the web: it holds
    // its thread no more.
    if (readAll) {
      for (const [key, post] of held) {
        if (post.step === name && !found.has(key)) held.delete(key);
      }
    }
    return enqueued;
  };
}

/** For a step run by itself: every error is thrown on. */
export const enqueueEachOrThrow: SlackEnqueueEach = (step) =>
  slackEnqueueEach({
    outbox: { enqueue: async () => "duplicate" },
    errors: createSlackEnqueueErrors(),
    tell: async () => {},
    storeDown: () => true,
    logger: { warn: () => {} },
    now: Date.now,
  })(step);
