/** What one Messages request costs: one request, and its declared tokens. */
export type RequestCost = {
  input: number;
  output: number;
  /** The caller's order class (0 a person waits, 1 asked by a person, 2 background); null when the request names none. */
  class: number | null;
};

type Dimension = "requests" | "input_tokens" | "output_tokens";
const DIMENSIONS: Dimension[] = ["requests", "input_tokens", "output_tokens"];

type ClassCounts = { requests: number; refused: number };

export type BucketCounts = {
  requests: number;
  refused: number;
  /** Refusals by the dimension that ran out first in the request's check. */
  short_of: Record<Dimension, number>;
  /** Keyed by the class number, or `none`. */
  by_class: Record<string, ClassCounts>;
};

export type Bucket = {
  /** Takes the cost and returns null, or leaves the bucket as it was and says how many seconds until it would fit. */
  take(cost: RequestCost): { retryAfterSec: number } | null;
  counts(): BucketCounts;
};

/**
 * What FAKE_MESSAGES_BUCKET asks of the fake Messages API: a provider's
 * per-minute ceilings as token buckets, `<rpm>:<itpm>:<otpm>:<burst_sec>`.
 * A `-` leaves that dimension open. Each bucket holds `burst_sec` worth of
 * its per-minute rate, starts full and refills continuously. Unset or empty
 * is no bucket. Anything else throws: a typo must not pass for "no ceiling"
 * in a load run.
 */
export function bucketFrom(
  spec: string | undefined,
  now: () => number = () => performance.now() / 1000,
): Bucket | undefined {
  if (spec === undefined || spec.trim() === "") return undefined;
  const parts = spec.trim().split(":");
  const rates = parts
    .slice(0, 3)
    .map((part) => (part === "-" ? null : Number(part)));
  const burst = Number(parts[3]);
  const valid =
    parts.length === 4 &&
    rates.every(
      (rate) => rate === null || (Number.isFinite(rate) && rate > 0),
    ) &&
    rates.some((rate) => rate !== null) &&
    Number.isFinite(burst) &&
    burst > 0;
  if (!valid) {
    throw new Error(
      `FAKE_MESSAGES_BUCKET must be <rpm>:<itpm>:<otpm>:<burst_sec>, each rate a positive number or -, at least one rate, burst_sec > 0; not ${JSON.stringify(spec)}`,
    );
  }
  const buckets = DIMENSIONS.flatMap((dimension, index) => {
    const perMinute = rates[index];
    if (perMinute === null || perMinute === undefined) return [];
    const capacity = (perMinute * burst) / 60;
    return [{ dimension, perSec: perMinute / 60, capacity, level: capacity }];
  });
  let filledAt = now();
  const counts: BucketCounts = {
    requests: 0,
    refused: 0,
    short_of: { requests: 0, input_tokens: 0, output_tokens: 0 },
    by_class: {},
  };
  return {
    take(cost) {
      const at = now();
      for (const bucket of buckets) {
        bucket.level = Math.min(
          bucket.capacity,
          bucket.level + (at - filledAt) * bucket.perSec,
        );
      }
      filledAt = at;
      const amounts: Record<Dimension, number> = {
        requests: 1,
        input_tokens: cost.input,
        output_tokens: cost.output,
      };
      // A request bigger than a whole bucket would never fit: it waits for a full one.
      const needs = buckets.map((bucket) =>
        Math.min(bucket.capacity, amounts[bucket.dimension]),
      );
      const key = cost.class === null ? "none" : String(cost.class);
      const byClass = counts.by_class[key] ?? { requests: 0, refused: 0 };
      counts.by_class[key] = byClass;
      counts.requests += 1;
      byClass.requests += 1;
      const short = buckets.findIndex(
        (bucket, index) => bucket.level < (needs[index] ?? 0),
      );
      if (short >= 0) {
        counts.refused += 1;
        byClass.refused += 1;
        const dimension = buckets[short]?.dimension ?? "requests";
        counts.short_of[dimension] += 1;
        const waits = buckets.map(
          (bucket, index) =>
            Math.max(0, (needs[index] ?? 0) - bucket.level) / bucket.perSec,
        );
        // Whole seconds, as the provider's retry-after; never 0, which reads as "now".
        return { retryAfterSec: Math.max(1, Math.ceil(Math.max(...waits))) };
      }
      buckets.forEach((bucket, index) => {
        bucket.level -= needs[index] ?? 0;
      });
      return null;
    },
    counts: () => structuredClone(counts),
  };
}

/** One request the bucket turned away: numbered from 1, so a reader can tell what fell off the log. */
export type Refusal = {
  n: number;
  at: string;
  spec_id: string | null;
  class: number | null;
};

/** One request the bucket let through, numbered as refusals are, with the tokens it took. */
export type Admission = Refusal & {
  input_tokens: number;
  output_tokens: number;
};

/** The latest `keep` entries; `after(n)` gives the ones numbered past n, oldest first. */
function createNumberedLog<T extends object>(keep: number, now: () => Date) {
  const kept: ({ n: number; at: string } & T)[] = [];
  let count = 0;
  return {
    add(entry: T) {
      count += 1;
      kept.push({ n: count, at: now().toISOString(), ...entry });
      if (kept.length > keep) kept.splice(0, kept.length - keep);
    },
    after: (seen: number) => kept.filter((entry) => entry.n > seen),
  };
}

export function createRefusalLog(keep: number, now = () => new Date()) {
  const log = createNumberedLog<Omit<Refusal, "n" | "at">>(keep, now);
  return {
    add: (specId: string | null, cls: number | null) =>
      log.add({ spec_id: specId, class: cls }),
    after: log.after,
  };
}

export function createAdmissionLog(keep: number, now = () => new Date()) {
  const log = createNumberedLog<Omit<Admission, "n" | "at">>(keep, now);
  return {
    add: (specId: string | null, cost: RequestCost) =>
      log.add({
        spec_id: specId,
        class: cost.class,
        input_tokens: cost.input,
        output_tokens: cost.output,
      }),
    after: log.after,
  };
}

/** The provider's answer to a request the bucket refused. */
export function rateLimitResponse(retryAfterSec: number): Response {
  return Response.json(
    {
      type: "error",
      error: {
        type: "rate_limit_error",
        message:
          "Number of request tokens has exceeded your per-minute rate limit",
      },
    },
    {
      status: 429,
      headers: {
        "request-id": `req_${crypto.randomUUID()}`,
        "retry-after": String(retryAfterSec),
      },
    },
  );
}
