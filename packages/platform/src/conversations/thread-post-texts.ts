import { CONVERSATION_THREAD_READ_MESSAGE_LIMIT } from "@werft-ai/contracts";
import type { ConversationThreadReader } from "./ports/conversation-read-tool-store.ts";
import type {
  ThreadPostText,
  ThreadPostTexts,
} from "./ports/thread-post-texts.ts";

/**
 * How long a thread's read answers (`freshMs`), how long a failed one stands
 * before the chat is asked again when the chat named no wait (`failedMs`),
 * how long a read is waited on before its posts say `loading` (`waitMs`),
 * and how many threads are held.
 */
export const THREAD_POST_TEXT_TIMING: Readonly<{
  freshMs: number;
  failedMs: number;
  waitMs: number;
  entries: number;
}> = {
  freshMs: 30_000,
  failedMs: 10_000,
  waitMs: 1_500,
  entries: 1_000,
};

/**
 * How many pages of a thread one read goes through, from the earliest post
 * asked about toward the newest: a post past them is `not_loaded`.
 */
export const THREAD_POST_TEXT_PAGES = 4;

type Read =
  | {
      kind: "read";
      at: number;
      /** The ts it read from: a post before it is not in it. */
      from: string;
      /** The ts it read up to: a post after it is not in it. */
      to: string;
      texts: Map<string, string>;
      withheld: number;
      outsiders: Set<string>;
      /** The newest ts the read reached. */
      reached: string | null;
      /** The chat said the range had no more: it was read through `to`. */
      ended: boolean;
    }
  | {
      kind: "failed";
      at: number;
      standsMs: number;
      why?: "no_access" | "outsider";
    };

type Range = { at: number; from: string; to: string };
type Flight = Range & { read: Promise<Read> };

// Slack's ts: seconds, a dot, then a fraction of a fixed width in practice.
function tsAfter(a: string, b: string): boolean {
  const [as = "", af = ""] = a.split(".");
  const [bs = "", bf = ""] = b.split(".");
  const seconds = BigInt(as) - BigInt(bs);
  if (seconds !== 0n) return seconds > 0n;
  return af.padEnd(20, "0") > bf.padEnd(20, "0");
}

// A read begun after every post asked about was taken, over all their ts.
function covers(read: Range, asked: Range): boolean {
  return (
    read.at >= asked.at &&
    !tsAfter(read.from, asked.from) &&
    !tsAfter(asked.to, read.to)
  );
}

function textOf(read: Read, ts: string): ThreadPostText {
  if (read.kind === "failed") {
    return { state: "unavailable", ...(read.why && { why: read.why }) };
  }
  const text = read.texts.get(ts);
  if (text !== undefined) return { state: "read", text };
  if (read.outsiders.has(ts)) return { state: "unavailable", why: "outsider" };
  // A post left out by the audience is not known to be gone.
  if (read.withheld > 0) return { state: "unavailable" };
  const passed = read.reached !== null && tsAfter(read.reached, ts);
  return passed || read.ended ? { state: "deleted" } : { state: "not_loaded" };
}

/**
 * Chat posts' texts over one thread read each, held in this process's
 * memory alone: a read answers while it is fresh, began after every post
 * asked about was taken and spans their ts, so a post the chat had not yet
 * given is read again. A read goes page by page from the earliest post asked
 * about to the newest, at most `THREAD_POST_TEXT_PAGES` pages. Asks of one
 * thread at once share a read; a read slower than `waitMs` goes on and fills
 * the next ask.
 */
export function createThreadPostTexts(deps: {
  threads: ConversationThreadReader;
  logger: {
    warn(message: string, fields?: Record<string, unknown>): void;
  };
  now?: () => number;
  timing?: typeof THREAD_POST_TEXT_TIMING;
}): ThreadPostTexts {
  const now = deps.now ?? Date.now;
  const timing = deps.timing ?? THREAD_POST_TEXT_TIMING;
  const held = new Map<string, Read>();
  const flights = new Map<string, Flight>();

  function hold(key: string, read: Read) {
    held.delete(key);
    held.set(key, read);
    for (const oldest of held.keys()) {
      if (held.size <= timing.entries) break;
      held.delete(oldest);
    }
  }

  function answers(read: Read | undefined, asked: Range): boolean {
    if (read === undefined) return false;
    const age = now() - read.at;
    if (read.kind === "failed") return age < read.standsMs;
    if (age >= timing.freshMs || !covers(read, asked)) return false;
    // A read its pages ran out on: one from a later post may reach further.
    return (
      read.ended ||
      (read.reached !== null && !tsAfter(asked.to, read.reached)) ||
      !tsAfter(asked.from, read.from)
    );
  }

  async function readPages(
    input: Parameters<ThreadPostTexts["texts"]>[0],
    range: { from: string; to: string },
    at: number,
  ): Promise<Read> {
    const texts = new Map<string, string>();
    let withheld = 0;
    const outsiders = new Set<string>();
    let reached: string | null = null;
    let cursor: string | undefined;
    for (let page = 0; page < THREAD_POST_TEXT_PAGES; page += 1) {
      const thread = await deps.threads.read({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        thread: input.thread,
        dm: input.dm,
        limit: CONVERSATION_THREAD_READ_MESSAGE_LIMIT,
        oldest: range.from,
        latest: range.to,
        ...(cursor === undefined ? {} : { cursor, continued: true }),
      });
      if (thread.outcome === "rate_limited") {
        // As long as the chat asked; one that named no wait, or none, the default.
        const asked = thread.retryAfterMs ?? 0;
        return {
          kind: "failed",
          at,
          standsMs: asked > 0 ? asked : timing.failedMs,
        };
      }
      if (thread.outcome !== "read") {
        // A channel another organization shares is left out as theirs.
        const why =
          thread.outcome === "external_shared"
            ? "outsider"
            : thread.noAccess && "no_access";
        return {
          kind: "failed",
          at,
          standsMs: timing.failedMs,
          ...(why && { why }),
        };
      }
      for (const message of thread.messages) {
        if (message.author.kind === "person") {
          texts.set(message.ts, message.text);
        }
        if (reached === null || tsAfter(message.ts, reached)) {
          reached = message.ts;
        }
      }
      withheld += thread.withheld;
      for (const ts of thread.outsiders ?? []) outsiders.add(ts);
      cursor = thread.next;
      if (
        cursor === undefined ||
        input.posts.every((post) => texts.has(post.ts))
      ) {
        break;
      }
    }
    return {
      kind: "read",
      at,
      ...range,
      texts,
      withheld,
      outsiders,
      reached,
      ended: cursor === undefined,
    };
  }

  function fly(
    key: string,
    input: Parameters<ThreadPostTexts["texts"]>[0],
    range: { from: string; to: string },
  ): Flight {
    const at = now();
    const read = readPages(input, range, at)
      .catch((error: unknown): Read => {
        deps.logger.warn("Thread post text read failed", {
          event: "conversation.thread_post_texts.failed",
          agent_id: input.agentId,
          channel_id: input.thread.channelId,
          error: error instanceof Error ? error.name : "unknown",
        });
        return { kind: "failed", at, standsMs: timing.failedMs };
      })
      .then((done) => {
        hold(key, done);
        if (flights.get(key)?.read === read) flights.delete(key);
        return done;
      });
    const flight = { at, ...range, read };
    flights.set(key, flight);
    return flight;
  }

  return {
    async texts(input) {
      const out = new Map<string, ThreadPostText>();
      const [first, ...rest] = input.posts;
      if (first === undefined) return out;
      const key = [
        input.workspaceId,
        input.agentId,
        input.thread.channelId,
        input.thread.ts,
      ].join(":");
      const asked: Range = {
        at: Date.parse(first.sentAt),
        from: first.ts,
        to: first.ts,
      };
      for (const post of rest) {
        asked.at = Math.max(asked.at, Date.parse(post.sentAt));
        if (tsAfter(asked.from, post.ts)) asked.from = post.ts;
        if (tsAfter(post.ts, asked.to)) asked.to = post.ts;
      }
      let read = held.get(key);
      if (!answers(read, asked)) {
        const flying = flights.get(key);
        const flight =
          flying !== undefined && covers(flying, asked)
            ? flying
            : fly(key, input, { from: asked.from, to: asked.to });
        let cancel = () => {};
        const waited = new Promise<undefined>((resolve) => {
          const timer = setTimeout(resolve, timing.waitMs);
          cancel = () => clearTimeout(timer);
        });
        read = await Promise.race([flight.read, waited]);
        cancel();
      }
      for (const post of input.posts) {
        out.set(
          post.ts,
          read === undefined ? { state: "loading" } : textOf(read, post.ts),
        );
      }
      return out;
    },
  };
}
