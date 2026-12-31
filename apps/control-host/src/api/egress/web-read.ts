import {
  hashToken,
  type WebReadAnswer,
  type WebReadStore,
} from "@werft-ai/platform";
import { z } from "zod";
import { problem, undecided } from "./http.ts";

/** The proxy's side of a web read, `apps/egress-proxy/src/web-read.ts`. */
const WEB_READ_PATH = "/web-read";
const STATUS_HEADER = "x-werft-web-read-status";
/** Past the proxy's own time for one page, and its question before it. */
const ANSWER_TIMEOUT_MS = 30_000;

/** What a page is asked for with: nothing of the person or the install. */
const REQUEST_HEADERS: readonly [string, string][] = [
  ["accept", "text/html,application/xhtml+xml,text/*;q=0.9,*/*;q=0.5"],
  ["accept-encoding", "identity"],
  ["user-agent", "werft"],
];

export type WebReadGrants = {
  spend: WebReadStore["spend"];
  /** The installation's own hosts, held off the page's; null while untold. */
  hosts: () => Promise<readonly string[] | null>;
};

export const webReadRequestSchema = z
  .object({
    token: z.string().regex(/^wew_[A-Za-z0-9_-]{43}$/),
    purpose: z.literal("web_read"),
  })
  .strict();

/** The one page a web read's token stands for, as the proxy reads it. */
export async function grantWebRead(
  reads: WebReadGrants | undefined,
  token: string,
): Promise<unknown> {
  const page = (await reads?.spend(hashToken(token))) ?? null;
  if (reads === undefined || page === null) {
    return problem(401, "UNAUTHORIZED", "The token stands for no page");
  }
  const deny = await reads.hosts();
  if (deny === null) {
    return undecided("The installation's own hosts are not told yet");
  }
  const { origin, pathname, search } = new URL(page.address);
  const ids = { session_id: page.sessionId, attempt_id: page.attemptId };
  return {
    billing_ref: Buffer.from(JSON.stringify(ids)).toString("base64url"),
    log_fields: ids,
    purpose: "web_read",
    upstream: {
      url: `${origin}/`,
      target: `${pathname}${search}`,
      headers: REQUEST_HEADERS,
      allow: page.network === "private" ? "private" : "public_https",
      deny: [...deny],
    },
  };
}

/**
 * Has the egress proxy at `base` read the page a token stands for. Null
 * when it did not: refused, not reached, or one from before the route.
 */
export function askProxyToRead(
  base: string,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): (token: string) => Promise<WebReadAnswer | null> {
  const send = options.fetch ?? fetch;
  const url = new URL(WEB_READ_PATH, base).href;
  return async (token) => {
    try {
      const response = await send(url, {
        headers: { authorization: `Bearer ${token}` },
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? ANSWER_TIMEOUT_MS),
      });
      const status = Number(response.headers.get(STATUS_HEADER) ?? "");
      if (!Number.isInteger(status) || status < 100) {
        await response.body?.cancel();
        return null;
      }
      const said = (name: string) =>
        response.headers.get(`x-werft-web-read-${name}`);
      return {
        status,
        type: said("type") ?? "",
        encoding: said("encoding"),
        location: said("location"),
        body: await response.bytes(),
      };
    } catch {
      // Its message may hold the address of a redirect or a proxy.
      return null;
    }
  };
}
