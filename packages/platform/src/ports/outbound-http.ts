import { OutsideError } from "@werft-ai/runtime-core";

/** One request control-host sends a server itself, under the outbound policy. */
export type OutboundRequest = {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** The whole request's deadline; the implementation's own when absent. */
  timeoutMs?: number;
  /** A longer body fails the request; the implementation's own when absent. */
  maxBodyBytes?: number;
};
export type OutboundResponse = {
  status: number;
  headers: Headers;
  text: string;
  /** The body as it came, for one that is not text. */
  bytes?: Uint8Array;
};
/**
 * Throws OutboundRefusedError when the request may not be sent, did not
 * complete, or answered 5xx; any other answer is the caller's to read.
 */
export type OutboundHttp = (
  request: OutboundRequest,
) => Promise<OutboundResponse>;

export class OutboundRefusedError extends OutsideError {
  constructor(
    readonly reason:
      | "address_not_allowed"
      | "unreachable"
      | "answered"
      /** The installation's own hosts cannot be told, and a public one waits. */
      | "installation_hosts_pending",
    message: string,
    /**
     * `status`, `headers`, `text`: what an `answered` server answered, its
     * body as read; `timedOut`: an `unreachable` request ran out of time.
     */
    readonly detail: {
      status?: number;
      timedOut?: boolean;
      headers?: Headers;
      text?: string;
    } = {},
  ) {
    super("http", message);
  }
}
