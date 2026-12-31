import type { Octokit } from "@octokit/core";
import { sendOnce, sendTimed } from "./timed-send.ts";

type Send = (url: string, init: RequestInit) => Promise<Response>;
type Kept = { etag: string; body: string; headers: [string, string][] };

/** What is kept of the answers, all together; the longest unread go first. */
const KEPT_MAX_CHARS = 32 * 1024 * 1024;

/**
 * Answers GitHub gave, by address, so a read asked again is sent with the
 * `ETag` of the last one: one that did not change is answered 304, which
 * takes nothing of the rate limit. What is kept is given back only on that
 * 304, so to a token GitHub lets read it now.
 */
export function createKeptAnswers(maxChars = KEPT_MAX_CHARS) {
  const kept = new Map<string, Kept>();
  let chars = 0;

  function forget(url: string): void {
    chars -= kept.get(url)?.body.length ?? 0;
    kept.delete(url);
  }
  function keep(url: string, answer: Kept): void {
    forget(url);
    if (answer.body.length > maxChars / 8) return;
    kept.set(url, answer);
    chars += answer.body.length;
    for (const oldest of kept.keys()) {
      if (chars <= maxChars) break;
      forget(oldest);
    }
  }

  return {
    /** `send` for reads, calling `onUnchanged` for each that took nothing. */
    through:
      (send: Send, onUnchanged: () => void): Send =>
      async (url, init) => {
        const before = kept.get(url);
        const headers = new Headers(init.headers);
        if (before !== undefined) headers.set("if-none-match", before.etag);
        const answered = await send(url, {
          ...init,
          headers: Object.fromEntries(headers),
        });
        if (answered.status === 304 && before !== undefined) {
          onUnchanged();
          keep(url, before);
          const now = new Headers(before.headers);
          for (const [name, value] of answered.headers) now.set(name, value);
          return new Response(before.body, { status: 200, headers: now });
        }
        const etag = answered.headers.get("etag");
        if (answered.status !== 200 || etag === null) return answered;
        const body = await answered.text();
        const named = ["content-type", "link"].flatMap(
          (name): [string, string][] => {
            const value = answered.headers.get(name);
            return value === null ? [] : [[name, value]];
          },
        );
        keep(url, { etag, body, headers: named });
        return new Response(body, { status: 200, headers: answered.headers });
      },
  };
}

/** `octokit`, its requests sent by `send`. */
const sentBy = (octokit: Octokit, send: Send): Octokit =>
  ({
    request: octokit.request.defaults({ request: { fetch: send } }),
  }) as unknown as Octokit;

/**
 * A connection's two clients, for what is read again and again. Each call
 * counts its own reads that took nothing; what is kept is the connection's.
 */
export function keptReadsOf(
  client: Octokit,
  once: Octokit,
  send: typeof fetch | undefined,
) {
  const answers = createKeptAnswers();
  return () => {
    let unchanged = 0;
    const kept = (sending: Send) =>
      answers.through(sending, () => {
        unchanged += 1;
      });
    return {
      again: {
        client: sentBy(client, kept(sendTimed(send))),
        once: sentBy(once, kept(sendOnce(send))),
      },
      unchangedReads: () => unchanged,
    };
  };
}
