import {
  LANGFUSE_REGION_HOSTS,
  type MonitoringSignal,
  type MonitoringTarget,
} from "@werft-ai/contracts";
import {
  type Database,
  type MonitoringCredential,
  readMonitoringTargets,
} from "@werft-ai/db";
import { egressHostOf } from "@werft-ai/platform";

/**
 * The address a target's data goes to, without the signal's own path. A
 * credential is good for this address alone: another one asks for its own.
 */
export function baseUrlOf(target: MonitoringTarget): string {
  switch (target.destination) {
    case "grafana_cloud":
    case "custom":
      return target.endpoint;
    case "datadog":
      return `https://otlp.${target.site}`;
    case "langfuse":
      return `https://${LANGFUSE_REGION_HOSTS[target.region]}/api/public/otel`;
  }
}

/** The hosts monitoring data goes to now, which no agent is let reach. */
export async function monitoringHosts(db: Database): Promise<string[]> {
  const targets = await readMonitoringTargets(db);
  return targets.flatMap(
    (target) => egressHostOf(new URL(baseUrlOf(target)).hostname) ?? [],
  );
}

export const signalUrlOf = (
  target: MonitoringTarget,
  signal: MonitoringSignal,
): string => `${baseUrlOf(target)}/v1/${signal}`;

/** Whether a credential stored for `before` may be sent to `after` too. */
export const sameReceiver = (
  before: MonitoringTarget,
  after: MonitoringTarget,
): boolean =>
  before.destination === after.destination &&
  baseUrlOf(before) === baseUrlOf(after);

const HEADER_NAME = /^[!#$&'*+.^_`|~0-9A-Za-z-]+$/;

/** Headers the request itself is made of: none may be named by a person. */
export const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  "accept-encoding",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "expect",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * The one header a person typed for an address of their own: `Name: value`,
 * or the value of `Authorization` alone. null when the name is one the
 * request is made of.
 */
export function headersOfLine(line: string): Record<string, string> | null {
  const at = line.indexOf(":");
  const name = at < 0 ? "" : line.slice(0, at).trim();
  if (!HEADER_NAME.test(name)) return { Authorization: line.trim() };
  const value = line.slice(at + 1).trim();
  if (value === "" || RESERVED_HEADERS.has(name.toLowerCase())) return null;
  return { [name]: value };
}

/** What a person typed into a target's credential field, as it is stored. */
export function credentialOf(
  target: MonitoringTarget,
  typed: string,
): MonitoringCredential | null {
  if (target.destination !== "custom") return { value: typed };
  const headers = headersOfLine(typed);
  return headers && { headers };
}

/** The headers that say who sends, and what the destination wants beside. */
export function headersOf(
  target: MonitoringTarget,
  signal: MonitoringSignal,
  credential: MonitoringCredential | null,
): Record<string, string> {
  if (credential === null) return {};
  if ("headers" in credential) return { ...credential.headers };
  const { value } = credential;
  switch (target.destination) {
    case "grafana_cloud":
      return {
        Authorization: `Basic ${Buffer.from(`${target.instance_id}:${value}`, "utf8").toString("base64")}`,
      };
    case "datadog":
      return { "dd-api-key": value };
    case "langfuse":
      return {
        Authorization: `Bearer ${value}`,
        "langfuse-project-id": target.project_id,
        ...(signal === "traces" ? { "x-langfuse-ingestion-version": "4" } : {}),
      };
    case "custom":
      return { Authorization: value };
  }
}
