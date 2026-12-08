/** What the forward proxy says of a status and of a destination, in answers and log lines. */
import { isIP } from "node:net";

/** A DNS name, as normalizeHost leaves it; an IP literal is told by isIP. */
const DNS_NAME =
  /^(?=.{1,253}$)[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$/;
export const nameable = (host: string) =>
  isIP(host) !== 0 || DNS_NAME.test(host);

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

export function reasonPhrase(status: number): string {
  switch (status) {
    case 200:
      return "OK";
    case 400:
      return "Bad Request";
    case 403:
      return "Forbidden";
    case 408:
      return "Request Timeout";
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
