class WindowRateLimiter {
  readonly #windows = new Map<string, { startedAt: number; count: number }>();

  constructor(
    private readonly options: {
      windowMs: number;
      maxKeys: number;
    },
  ) {}

  #live(key: string, now: number) {
    const window = this.#windows.get(key);
    return window !== undefined &&
      now - window.startedAt < this.options.windowMs
      ? window
      : undefined;
  }

  /** Whether one more would stay within `limit`; counts nothing. */
  allows(key: string, limit: number, now: number): boolean {
    return (this.#live(key, now)?.count ?? 0) < limit;
  }

  add(key: string, now: number): number {
    let window = this.#live(key, now);
    if (window === undefined) {
      this.#windows.delete(key);
      if (this.#windows.size >= this.options.maxKeys) {
        const oldest = this.#windows.keys().next().value;
        if (oldest !== undefined) this.#windows.delete(oldest);
      }
      window = { startedAt: now, count: 0 };
      this.#windows.set(key, window);
    }
    window.count += 1;
    return window.count;
  }

  take(key: string, limit: number, now: number): boolean {
    return this.add(key, now) <= limit;
  }

  retryAfterSeconds(key: string, now: number): number {
    const window = this.#windows.get(key);
    if (window === undefined) return 1;
    return Math.max(
      1,
      Math.ceil((window.startedAt + this.options.windowMs - now) / 1000),
    );
  }
}

type Admission = { ok: true } | { ok: false; retryAfter: number };

// Slack sends at most ~30,000 events an hour per app (500 a minute), so
// neither limit is near what a real workspace sends.
const SLACK_EVENTS_GLOBAL_LIMIT_PER_MINUTE = 1000;
const SLACK_EVENTS_AGENT_LIMIT_PER_MINUTE = 600;

/** Counts before the signature is checked: the interaction and GitHub routes. */
export function createSlackEventsLimiter(options?: {
  globalPerMinute?: number;
  agentPerMinute?: number;
}) {
  const globalLimit =
    options?.globalPerMinute ?? SLACK_EVENTS_GLOBAL_LIMIT_PER_MINUTE;
  const agentLimit =
    options?.agentPerMinute ?? SLACK_EVENTS_AGENT_LIMIT_PER_MINUTE;
  const global = new WindowRateLimiter({ windowMs: 60_000, maxKeys: 1 });
  const perAgent = new WindowRateLimiter({ windowMs: 60_000, maxKeys: 4096 });
  return {
    admit(agentId: string, now = Date.now()): Admission {
      if (!global.take("global", globalLimit, now)) {
        return {
          ok: false,
          retryAfter: global.retryAfterSeconds("global", now),
        };
      }
      const key = agentId.toLowerCase();
      if (!perAgent.take(key, agentLimit, now)) {
        return { ok: false, retryAfter: perAgent.retryAfterSeconds(key, now) };
      }
      return { ok: true };
    },
  };
}

export type SlackEventsLimiter = ReturnType<typeof createSlackEventsLimiter>;

/**
 * Signing secret reads for agents this process has not found, per process:
 * an unknown agent id is read from the database each time, and a forged
 * request is not counted anywhere else. A known agent's stale secret is read
 * again without counting, so such a flood never refuses a real agent.
 */
export const SLACK_EVENTS_SECRET_LOOKUPS_PER_MINUTE = 1000;

export type SlackEventsLimits = {
  globalPerMinute: number;
  agentPerMinute: number;
  botPerMinute: number;
};

/**
 * Counts Slack events once their signature holds. Another bot's posts fill
 * a bucket of their own, so they never push a person's mention to 429; an
 * event is counted only when both its bucket and the global one take it.
 */
export function slackEventsGateOf(
  source: { slackEventsLimits(): Promise<SlackEventsLimits> },
  now: () => number = Date.now,
) {
  const minute = (maxKeys: number) =>
    new WindowRateLimiter({ windowMs: 60_000, maxKeys });
  const global = minute(1);
  const people = minute(4096);
  const bots = minute(4096);
  const lookups = minute(1);
  return {
    lookup(): Admission {
      const at = now();
      return lookups.take("lookup", SLACK_EVENTS_SECRET_LOOKUPS_PER_MINUTE, at)
        ? { ok: true }
        : { ok: false, retryAfter: lookups.retryAfterSeconds("lookup", at) };
    },
    async admit(input: { agentId: string; bot: boolean }): Promise<Admission> {
      const limits = await source.slackEventsLimits();
      const at = now();
      const key = input.agentId.toLowerCase();
      const [bucket, limit] = input.bot
        ? [bots, limits.botPerMinute]
        : [people, limits.agentPerMinute];
      if (!bucket.allows(key, limit, at)) {
        return { ok: false, retryAfter: bucket.retryAfterSeconds(key, at) };
      }
      if (!global.allows("global", limits.globalPerMinute, at)) {
        return {
          ok: false,
          retryAfter: global.retryAfterSeconds("global", at),
        };
      }
      bucket.add(key, at);
      global.add("global", at);
      return { ok: true };
    },
  };
}
