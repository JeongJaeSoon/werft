/**
 * How a process other than the api hands its log lines to the api, which
 * alone sends them to a monitoring tool. stdout has every line first; this is
 * a copy, held in memory of a fixed size and dropped when the api does not
 * take it, so no process waits for the api or stops with it.
 *
 * Imports only files beside it, as log-record.ts does and for its reason.
 */
import type { LogRecord } from "./log-record.ts";

/** One JSON record per line, as stdout has them. */
export const LOG_LINES_TYPE = "application/x-ndjson";
/** The most one request carries, and the most the api reads of one. */
export const LOG_LINES_BYTES = 512 * 1024;

const HELD_BYTES = 2 * 1024 * 1024;
const EVERY_MS = 2_000;
const PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 60_000;
const POST_TIMEOUT_MS = 5_000;
const DROPS_SAID_MS = 60_000;

export type LogPost = (body: string) => Promise<Response>;

/** POSTs lines to `url` as whoever `headers` says is sending. */
export const postLogLines =
  (
    url: string,
    headers: () => Record<string, string> | Promise<Record<string, string>>,
    call: (url: string, init: RequestInit) => Promise<Response> = fetch,
  ): LogPost =>
  async (body) =>
    call(url, {
      method: "POST",
      headers: { "content-type": LOG_LINES_TYPE, ...(await headers()) },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });

export type LogForwarder = {
  /** Never waits and never throws. */
  write(record: LogRecord): void;
  /** Where the lines go from here on, those held so far included. */
  open(post: LogPost): void;
  /** Sends what is held, for `withinMs` at most, and takes no more. */
  close(withinMs: number): Promise<void>;
};

export function createLogForwarder(
  options: {
    /** Told how many lines were dropped, at most once a minute; it must not write here. */
    onDropped?: (count: number) => void;
    everyMs?: number;
    pauseMs?: number;
    heldBytes?: number;
  } = {},
): LogForwarder {
  const { everyMs = EVERY_MS, pauseMs = PAUSE_MS } = options;
  const mostHeld = options.heldBytes ?? HELD_BYTES;
  let held: { line: string; bytes: number }[] = [];
  let bytes = 0;
  let post: LogPost | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<void> | undefined;
  /** The next try is no earlier: the last one failed. */
  let notBefore = 0;
  /** Until then the api asked for nothing: nobody reads the lines. */
  let unwantedUntil = 0;
  let dropped = 0;
  let droppedSaidAt = Number.NEGATIVE_INFINITY;

  const drop = (count: number) => {
    dropped += count;
    if (Date.now() - droppedSaidAt < DROPS_SAID_MS) return;
    droppedSaidAt = Date.now();
    const said = dropped;
    dropped = 0;
    options.onDropped?.(said);
  };

  const takeBatch = () => {
    let size = 0;
    let count = 0;
    for (const { bytes: next } of held) {
      if (count > 0 && size + next > LOG_LINES_BYTES) break;
      size += next;
      count += 1;
    }
    const batch = held.slice(0, count);
    held = held.slice(count);
    bytes -= size;
    return batch;
  };

  /** Sends everything held; the wait before the next try. */
  const sendHeld = async (to: LogPost): Promise<number> => {
    while (held.length > 0) {
      const batch = takeBatch();
      const answer = await to(batch.map(({ line }) => line).join("")).catch(
        () => undefined,
      );
      void answer?.body?.cancel().catch(() => {});
      const asked = Number(answer?.headers.get("retry-after") ?? 0) * 1_000;
      const pause = Math.min(
        Number.isFinite(asked) && asked > 0 ? asked : 0,
        LONGEST_PAUSE_MS,
      );
      if (answer?.ok !== true) {
        drop(batch.length);
        // An api from before this path answers 404 however often it is asked.
        return answer?.status === 404
          ? LONGEST_PAUSE_MS
          : Math.max(pause, pauseMs);
      }
      if (pause > 0) {
        held = [];
        bytes = 0;
        unwantedUntil = Date.now() + pause;
        return 0;
      }
    }
    return 0;
  };

  const schedule = () => {
    if (timer !== undefined || sending || closed || !post || held.length === 0)
      return;
    timer = setTimeout(
      () => {
        timer = undefined;
        send();
      },
      Math.max(everyMs, notBefore - Date.now()),
    );
    timer.unref();
  };

  const send = () => {
    if (!post || sending) return;
    sending = sendHeld(post)
      .then((wait) => {
        // Kept though nothing is held now: the next line waits it out too.
        notBefore = Date.now() + wait;
      })
      .finally(() => {
        sending = undefined;
        schedule();
      });
  };

  return {
    write(record) {
      if (closed || Date.now() < unwantedUntil) return;
      let line: string;
      try {
        line = `${JSON.stringify(record)}\n`;
      } catch {
        return;
      }
      const size = Buffer.byteLength(line);
      if (size > LOG_LINES_BYTES) return drop(1);
      held.push({ line, bytes: size });
      bytes += size;
      let lost = 0;
      while (bytes > mostHeld) {
        bytes -= held.shift()?.bytes ?? 0;
        lost += 1;
      }
      if (lost > 0) drop(lost);
      schedule();
    },
    open(to) {
      post = to;
      schedule();
    },
    async close(withinMs) {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      const to = post;
      if (to === undefined) return;
      const last = (async () => {
        await sending;
        await sendHeld(to);
      })();
      let over: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        last,
        new Promise<void>((resolve) => {
          over = setTimeout(resolve, withinMs);
        }),
      ]);
      clearTimeout(over);
      held = [];
      bytes = 0;
    },
  };
}
