import { isIP } from "node:net";
import { reportTokenOf } from "./denial-report.ts";
import type { ForwardAllow } from "./forward-allow.ts";
import type { ProxyAuthorization } from "./request.ts";

/**
 * A worker's `POST /egress-bind`: its `egress_report` token, bound by the
 * authorizer to the address this proxy sees the worker at, before the
 * worker's engine holds the token. Nothing is dialled. 200 once bound, 409
 * when another address had bound it first and it is revoked now, 403 when
 * refused otherwise, 503 when the worker may ask again; the proxy writes it.
 */
export type BindReply = { status: number; message: string; head?: string };

const AGAIN = "retry-after: 1\r\n";

export function createEgressBind(
  forwardAllow: ForwardAllow | undefined,
  /** Told the address of each bind answered 200. */
  onBound: (client: string) => void = () => {},
): (
  proxyAuthorization: ProxyAuthorization,
  client: string,
) => Promise<BindReply> {
  return async (proxyAuthorization, client) => {
    if (forwardAllow === undefined) {
      return { status: 404, message: "no allowed addresses are asked about" };
    }
    const token = reportTokenOf(proxyAuthorization());
    if (token === undefined) {
      return { status: 403, message: "no egress report token" };
    }
    // As for a forward question: with no peer the token is held to no one.
    if (isIP(client) === 0) {
      return { status: 503, message: "no peer address", head: AGAIN };
    }
    const bound = await forwardAllow.bind({ token, client });
    if (bound === "bound") {
      onBound(client);
      return { status: 200, message: "bound" };
    }
    if (bound === "revoked") {
      return {
        status: 409,
        message: "egress report token bound elsewhere first, and revoked",
      };
    }
    if (bound === "refused") {
      return { status: 403, message: "egress report token refused" };
    }
    return {
      status: 503,
      message: "the token could not be bound",
      head: AGAIN,
    };
  };
}
