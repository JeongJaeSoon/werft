import type { LineGrade } from "./provider-line-hold.ts";

/**
 * The line a credential exchange waits in for a slot. So many exchanges are
 * open at once, and one past that waits its turn rather than being refused.
 * The turn is the provider line's: the first grade ahead of the second, and
 * inside a grade whoever has waited longest. Only an exchange whose token
 * the authorizer has named second grade stands behind: one it has said
 * nothing of yet stands with the first, so a call a person waits on is never
 * put behind work known to be no one's.
 *
 * An exchange waits as long as a model call of its token is held for its
 * turn in its provider's line, counted from its arrival: the two waits are
 * one span, inside what an engine waits for an answer's first bytes, and the
 * wait for its body's room (request-bodies.ts) falls in the same span. One
 * still waiting then is told to come again, and its place is kept: the same
 * token's next request stands where this one stood.
 *
 * Nothing is asked of the authorizer before a slot, so a grade is what it
 * last said of the token, kept under the token's hash and never the token.
 *
 * A judgment's or a summary's call never stands in it: its caller waits its
 * turn itself, its place given back, and cuts the call long before a hold
 * here would end. It goes on to the authorizer at once, whose answer tells
 * it when to come again. So "the authorizer is asked of no more exchanges at
 * once than there are slots" holds for the calls in the line only: these
 * are asked of over and above them.
 */

/** The token of a judgment's or a summary's one call. */
const CALLER_WAITS_TOKEN_PREFIX = "wec_";

/** How long a model call is held, by what is known of it. */
export type HoldMs = Readonly<Record<LineGrade | "conversation", number>>;

/** How long an ended wait's place is kept for the request that follows it. */
const PLACE_KEPT_MS = 60_000;
/** How long what the authorizer said of a token is kept without a new answer. */
const GRADE_KEPT_MS = 10 * 60_000;

export type Place = {
  readonly key: string;
  /** Never in the line: see CALLER_WAITS_TOKEN_PREFIX. */
  readonly callerWaits: boolean;
  readonly arrivedAt: number;
  /** When its token began to wait: before `arrivedAt` for a kept place. */
  readonly since: number;
  grade: LineGrade | undefined;
  /** A conversation turn's call, whose turn ends before a work call's hold. */
  conversation: boolean;
};

type Waiter = {
  place: Place;
  settle: (release: (() => void) | null) => void;
};

/** Whether `one` stands behind `other`. */
export function behind(one: Place, other: Place): boolean {
  const back = (place: Place) => (place.grade === "second" ? 1 : 0);
  return back(one) === back(other)
    ? one.since > other.since
    : back(one) > back(other);
}

export function createExchangeLine(options: { slots: number; holdMs: HoldMs }) {
  const { slots } = options;
  let open = 0;
  const waiting: Waiter[] = [];
  // Both in the order written, so the oldest is the first.
  const said = new Map<
    string,
    { grade: LineGrade | undefined; conversation: boolean; at: number }
  >();
  const kept = new Map<string, { since: number; at: number }>();

  function forget(map: Map<string, { at: number }>, afterMs: number): void {
    const now = performance.now();
    for (const [key, entry] of map) {
      if (now - entry.at < afterMs) return;
      map.delete(key);
    }
  }

  function take(): () => void {
    open += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      open -= 1;
      while (open < slots && waiting.length > 0) {
        waiting.shift()?.settle(take());
      }
    };
  }

  /** A model call's hold by grade: a conversation call's is one span. */
  function holdMs(place: Place): Readonly<Record<LineGrade, number>> {
    const { conversation } = options.holdMs;
    return place.conversation
      ? { first: conversation, second: conversation }
      : options.holdMs;
  }

  function keep(place: Place): void {
    kept.delete(place.key);
    kept.set(place.key, { since: place.since, at: performance.now() });
  }

  /** When the place's wait ends: its hold, the shorter grade's if unknown. */
  function waitEndsAt(place: Place): number {
    return place.arrivedAt + holdMs(place)[place.grade ?? "second"];
  }

  return {
    holdMs,
    keep,
    waitEndsAt,
    /** Where a request arriving now stands. */
    place(token: string): Place {
      forget(said, GRADE_KEPT_MS);
      forget(kept, PLACE_KEPT_MS);
      const key = new Bun.CryptoHasher("sha256").update(token).digest("base64");
      const arrivedAt = performance.now();
      return {
        key,
        callerWaits: token.startsWith(CALLER_WAITS_TOKEN_PREFIX),
        arrivedAt,
        since: kept.get(key)?.since ?? arrivedAt,
        grade: said.get(key)?.grade,
        conversation: said.get(key)?.conversation ?? false,
      };
    },
    /** What the authorizer's answer said of the place's token. */
    learned(place: Place, grade: LineGrade | undefined, conversation = false) {
      place.grade = grade ?? place.grade;
      place.conversation ||= conversation;
      if (place.grade === undefined && !place.conversation) return;
      said.delete(place.key);
      said.set(place.key, {
        grade: place.grade,
        conversation: place.conversation,
        at: performance.now(),
      });
    },
    /**
     * A slot's release, now or when the place's turn comes; null once its
     * wait has ended, its place then kept, or once `gone` aborts. The
     * release may be called more than once.
     */
    enter(place: Place, gone: AbortSignal): Promise<(() => void) | null> {
      if (gone.aborted) return Promise.resolve(null);
      if (place.callerWaits) return Promise.resolve(() => {});
      if (open < slots && waiting.length === 0) {
        kept.delete(place.key);
        return Promise.resolve(take());
      }
      return new Promise((resolve) => {
        const leave = (release: (() => void) | null) => {
          clearTimeout(timer);
          gone.removeEventListener("abort", hungUp);
          const at = waiting.indexOf(waiter);
          if (at >= 0) waiting.splice(at, 1);
          if (release !== null) kept.delete(place.key);
          resolve(release);
        };
        const waiter: Waiter = { place, settle: leave };
        const timer = setTimeout(() => {
          keep(place);
          leave(null);
        }, waitEndsAt(place) - performance.now());
        const hungUp = () => leave(null);
        gone.addEventListener("abort", hungUp, { once: true });
        const at = waiting.findIndex((other) => behind(other.place, place));
        waiting.splice(at < 0 ? waiting.length : at, 0, waiter);
      });
    },
  };
}

export type ExchangeLine = ReturnType<typeof createExchangeLine>;
