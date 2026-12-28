import {
  MONITORING_DESTINATIONS,
  type MonitoringTarget,
} from "@werft-ai/contracts";
import type { MonitoringStore, OpenMonitoringRecord } from "@werft-ai/db";
import type { OtlpResource } from "@werft-ai/observability";
import { encodeMetrics, type OtlpBody } from "@werft-ai/observability/otel";
import type { Family } from "../metrics/families.ts";
import {
  type MetricTotals,
  otlpMetrics,
  totalsOf,
} from "../metrics/otlp-metrics.ts";
import type { Delivery } from "./delivery.ts";

export const METRICS_EVERY_MS = 60_000;

type Send = (
  connection: OpenMonitoringRecord,
  body: OtlpBody,
) => Promise<Delivery>;

const temporalityOf = (target: MonitoringTarget) =>
  MONITORING_DESTINATIONS[target.destination].metrics;

/**
 * The figures read from the database, once a minute from whichever api takes
 * the turn. A receiver told what was added is told it from the totals the
 * turn before left, so nothing is told twice and nothing goes down when
 * another process goes on: the totals are moved on before they are sent, and
 * moved back when the receiver plainly took none of them. One that may have
 * taken them is not told them again.
 */
export async function sendSharedMetrics(deps: {
  connection: OpenMonitoringRecord;
  store: Pick<MonitoringStore, "claimMetricTurn" | "keepTold">;
  families: () => Promise<Family[]>;
  resource: OtlpResource;
  send: Send;
  now?: () => number;
}): Promise<void> {
  const { connection, store, resource, send } = deps;
  const temporality = temporalityOf(connection.target);
  if (temporality === null) return;
  const claimed = await store.claimMetricTurn(
    connection.revision,
    METRICS_EVERY_MS,
  );
  if (claimed === null) return;
  const families = await deps.families();
  const atMs = (deps.now ?? Date.now)();
  const told = claimed.told as MetricTotals | null;
  const metrics = otlpMetrics(
    families,
    temporality === "cumulative"
      ? { atMs, temporality, sinceMs: connection.createdAt.getTime() }
      : { atMs, temporality, told },
  );
  // False once another process took a later turn: this one was too slow.
  const next = temporality === "delta" ? totalsOf(families, atMs) : null;
  if (!(await store.keepTold(claimed.turn, next))) return;
  if (metrics.length === 0) return;
  const delivery = await send(connection, encodeMetrics(resource, metrics));
  if (!delivery.ok && delivery.untaken && temporality === "delta" && told)
    await store.keepTold(claimed.turn, told);
}

/**
 * What this process alone counts, under its own `service.instance.id`: every
 * api sends its own, whoever has the turn.
 */
export function createOwnMetrics(deps: {
  families: () => Family[];
  resource: OtlpResource;
  send: Send;
  startedMs?: number;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const startedMs = deps.startedMs ?? now();
  let told: (MetricTotals & { revision: number }) | null = null;
  let sentAt = Number.NEGATIVE_INFINITY;
  return async (connection: OpenMonitoringRecord): Promise<void> => {
    const temporality = temporalityOf(connection.target);
    const atMs = now();
    if (temporality === null || atMs - sentAt < METRICS_EVERY_MS) return;
    sentAt = atMs;
    const families = deps.families();
    const before = told?.revision === connection.revision ? told : null;
    const metrics = otlpMetrics(
      families,
      temporality === "cumulative"
        ? { atMs, temporality, sinceMs: startedMs }
        : { atMs, temporality, told: before },
    );
    told = { ...totalsOf(families, atMs), revision: connection.revision };
    if (metrics.length === 0) return;
    const delivery = await deps.send(
      connection,
      encodeMetrics(deps.resource, metrics),
    );
    if (!delivery.ok && delivery.untaken && before) told = before;
  };
}
