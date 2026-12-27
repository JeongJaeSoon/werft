/** What the forward proxy says of a status and of a destination, in answers and log lines. */
import { isIP } from "node:net";
import { packageRouteAdvice } from "./package-security/registry-hosts.ts";

/** A DNS name, as normalizeHost leaves it; an IP literal is told by isIP. */
const DNS_NAME =
  /^(?=.{1,253}$)[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$/;
export const nameable = (host: string) =>
  isIP(host) !== 0 || DNS_NAME.test(host);

/** A name's shape at any length: one too long for DNS is still reported. */
const NAME_SHAPE =
  /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$/;
export const reportable = (host: string) =>
  isIP(host) !== 0 || NAME_SHAPE.test(host);

/**
 * A host as a log line may carry it. A CONNECT authority split at its last
 * colon can hold a bare CR, LF or any other byte, so one that is no name
 * is logged by its length alone, and so is a reason that may quote it.
 */
export function loggedHost(
  host: string,
  named: Record<string, unknown> = {},
): Record<string, unknown> {
  return nameable(host)
    ? { host, ...named }
    : { host: "invalid authority", hostLength: host.length };
}

export function describe(destination: { host: string; port: number }): string {
  return destination.host.includes(":")
    ? `[${destination.host}]:${destination.port}`
    : `${destination.host}:${destination.port}`;
}

/**
 * The lists' 403 text. The host and port are the client's own words back;
 * the reason's text stays first for whoever matches it.
 */
export function refusalWords(
  destination: { host: string; port: number },
  reason: string,
  unlisted: boolean,
): string {
  return unlisted
    ? `egress denied: ${reason} (${describe(destination)})${packageRouteAdvice(destination.host)}`
    : `egress denied: ${reason}`;
}

/**
 * An answer that ends its connection: plain text, unless `head` names its
 * type. `head` lines end in CRLF.
 */
export function plainReply(status: number, message: string, head = ""): string {
  const body = `${message}\n`;
  return (
    `HTTP/1.1 ${status} ${reasonPhrase(status)}\r\n` +
    (/^content-type:/m.test(head)
      ? ""
      : "content-type: text/plain; charset=utf-8\r\n") +
    head +
    `content-length: ${new TextEncoder().encode(body).byteLength}\r\n` +
    "connection: close\r\n\r\n" +
    body
  );
}

export function reasonPhrase(status: number): string {
  switch (status) {
    case 200:
      return "OK";
    case 400:
      return "Bad Request";
    case 403:
      return "Forbidden";
    case 404:
      return "Not Found";
    case 408:
      return "Request Timeout";
    case 409:
      return "Conflict";
    case 431:
      return "Request Header Fields Too Large";
    case 502:
      return "Bad Gateway";
    case 503:
      return "Service Unavailable";
    case 505:
      return "HTTP Version Not Supported";
    default:
      return "Error";
  }
}
