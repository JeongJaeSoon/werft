import { CONVERSATION_THREAD_READ_MESSAGE_LIMIT } from "@werft-ai/contracts";
import type { ConversationThreadReader } from "./ports/conversation-read-tool-store.ts";
import type {
  ThreadPostText,
  ThreadPostTexts,
} from "./ports/thread-post-texts.ts";

/**
 * How long a thread's read answers (`freshMs`), how long a failed one stands
 * before the chat is asked again (`failedMs`), how long a read is waited on
 * before its posts say `loading` (`waitMs`), and how many threads are held.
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

type Read =
  | {
      kind: "read";
      at: number;
      /** The ts it read from: a post before it is not in it. */
      from: string;
      texts: Map<string, string>;
      withheld: number;
      /** The newest ts the read reached. */
      reached: string | null;
      /** Fewer posts came than were asked for: the thread ended there. */
      ended: boolean;
    }
  | { kind: "failed"; at: number };

type Flight = { at: number; from: string; read: Promise<Read> };

// Slack's ts: seconds, a dot, then a fraction of a fixed width in practice.
function tsAfter(a: string, b: string): boolean {
  const [as = "", af = ""] = a.split(".");
  const [bs = "", bf = ""] = b.split(".");
  const seconds = BigInt(as) - BigInt(bs);
  if (seconds !== 0n) return seconds > 0n;
  return af.padEnd(20, "0") > bf.padEnd(20, "0");
}

function textOf(read: Read, ts: string): ThreadPostText {
  if (read.kind === "failed") return { state: "unavailable" };
  const text = read.texts.get(ts);
  if (text !== undefined) return { state: "read", text };
  // A post left out by the audience is not known to be gone.
  if (read.withheld > 0) return { state: "unavailable" };
  const passed = read.reached !== null && tsAfter(read.reached, ts);
  return passed || read.ended ? { state: "deleted" } : { state: "unavailable" };
}

/**
 * Chat posts' texts over one thread read each, held in this process's
 * memory alone: a read answers while it is fresh, began at or before every
 * post asked about and is newer than each, so a post the chat had not yet
 * given is read again. Asks of one thread at once share a read; a read slower
 * than `waitMs` goes on and fills the next ask.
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

  function answers(
    read: Read | undefined,
    newest: number,
    oldest: string,
  ): boolean {
    if (read === undefined) return false;
    const age = now() - read.at;
    if (read.kind === "failed") return age < timing.failedMs;
    return (
      age < timing.freshMs && read.at >= newest && !tsAfter(read.from, oldest)
    );
  }

  function fly(
    key: string,
    input: Parameters<ThreadPostTexts["texts"]>[0],
    oldest: string,
  ): Flight {
    const at = now();
    const read = deps.threads
      .read({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        thread: input.thread,
        limit: CONVERSATION_THREAD_READ_MESSAGE_LIMIT,
        oldest,
      })
      .then((thread): Read => {
        if (thread.outcome !== "read") return { kind: "failed", at };
        const texts = new Map<string, string>();
        let reached: string | null = null;
        for (const message of thread.messages) {
          if (message.author.kind === "person") {
            texts.set(message.ts, message.text);
          }
          if (reached === null || tsAfter(message.ts, reached)) {
            reached = message.ts;
          }
        }
        return {
          kind: "read",
          at,
          from: oldest,
          texts,
          withheld: thread.withheld,
          reached,
          ended:
            thread.messages.length + thread.withheld <
            CONVERSATION_THREAD_READ_MESSAGE_LIMIT,
        };
      })
      .catch((error: unknown): Read => {
        deps.logger.warn("Thread post text read failed", {
          event: "conversation.thread_post_texts.failed",
          agent_id: input.agentId,
          channel_id: input.thread.channelId,
          error: error instanceof Error ? error.name : "unknown",
        });
        return { kind: "failed", at };
      })
      .then((done) => {
        hold(key, done);
        if (flights.get(key)?.read === read) flights.delete(key);
        return done;
      });
    const flight = { at, from: oldest, read };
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
      let newest = Date.parse(first.sentAt);
      let oldest = first.ts;
      for (const post of rest) {
        newest = Math.max(newest, Date.parse(post.sentAt));
        if (tsAfter(oldest, post.ts)) oldest = post.ts;
      }
      let read = held.get(key);
      if (!answers(read, newest, oldest)) {
        const flying = flights.get(key);
        const flight =
          flying !== undefined &&
          flying.at >= newest &&
          !tsAfter(flying.from, oldest)
            ? flying
            : fly(key, input, oldest);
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
