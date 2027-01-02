import { timingSafeEqual } from "node:crypto";
import { hashToken } from "@werft-ai/platform";

/**
 * The token the API and the egress proxies share: one value, or the present
 * one and the one before it while an operator changes it. Both are accepted
 * then, so a proxy still on the earlier value is answered until it restarts.
 */
export type ProxyToken = string | readonly [present: string, previous: string];

export const proxyTokensOf = (token: ProxyToken): readonly string[] =>
  typeof token === "string" ? [token] : token;

/** Whether a request carries the egress proxy's bearer. */
export function proxyBearer(token: ProxyToken): (request: Request) => boolean {
  const accepted = proxyTokensOf(token).map((one) =>
    hashToken(`Bearer ${one}`),
  );
  return (request) => {
    // Compared as digests so neither the length nor a prefix of the secret
    // leaks through timing, and against every one, so nor does which matched.
    const given = hashToken(request.headers.get("authorization") ?? "");
    return accepted.map((one) => timingSafeEqual(given, one)).includes(true);
  };
}
