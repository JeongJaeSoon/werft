import { randomBytes } from "node:crypto";
import {
  MONITORING_DESTINATIONS,
  MONITORING_SIGNAL_VALUES,
  type MonitoringSignal,
  type MonitoringSource,
  type MonitoringTestResult,
} from "@werft-ai/contracts";
import type { MonitoringStore, OpenMonitoringRecord } from "@werft-ai/db";
import {
  type LogSink,
  type OtlpLog,
  type OtlpMetric,
  type OtlpResource,
  type OtlpTemporality,
  otlpLogOf,
  roughBytes,
  SEVERITY_NUMBERS,
  type StructuredLogger,
} from "@werft-ai/observability";
import {
  encodeLogs,
  encodeMetrics,
  encodeSpans,
  type OtlpBody,
  type ReadableSpan,
  readableSpanOf,
  type SpanExporterLike,
} from "@werft-ai/observability/otel";
import type { EngineRecord, WordsPlace } from "../ingest/ports.ts";
import type { Family } from "../metrics/families.ts";
import {
  type Deliver,
  type Delivery,
  type EnvironmentCollector,
  keepsTenantsApart,
  type Receiver,
} from "./delivery.ts";
import { createOwnMetrics, sendSharedMetrics } from "./metric-sender.ts";
import { createSendQueue } from "./send-queue.ts";

/** How often the stored connection is read again, and the metrics' turn asked for. */
const BEAT_MS = 5_000;
/** How often a signal that goes on as it did is written down. */
const SAME_OUTCOME_MS = 30_000;
const DROPS_LOGGED_MS = 60_000;
const CLOSE_MS = 2_000;

const WORKSPACE_ATTRIBUTE = "werft.workspace_id";

export type MonitoringDeps = {
  store: Pick<
    MonitoringStore,
    "open" | "recordOutcome" | "claimMetricTurn" | "keepTold"
  >;
  deliver: Deliver;
  environment: EnvironmentCollector | null;
  /** The figures /metrics reads from the database. */
  sharedFamilies: () => Promise<Family[]>;
  /** What this process alone counts. */
  ownFamilies: () => Family[];
  /** The ids of those places whose words may leave as they stand now. */
  wordsOpenIn: (places: readonly WordsPlace[]) => Promise<ReadonlySet<string>>;
};

export type MonitoringPipeline = {
  readonly resource: OtlpResource;
  /** Beside stdout, for the api's own logger. */
  readonly logSink: LogSink;
  /** Where the api's own spans, and those handed in by others, go. */
  readonly spanExporter: SpanExporterLike;
  /** A line another process or an engine handed in. */
  log(log: OtlpLog | EngineRecord<OtlpLog>): void;
  /** A span an engine handed in. */
  span(span: EngineRecord<ReadableSpan>): void;
  /** A figure an engine handed in, in the way of counting it was asked for. */
  metric(metric: EngineRecord<OtlpMetric>): void;
  /**
   * What an engine that starts now is to send, null while nothing goes
   * anywhere or the connection was not read yet.
   */
  sends(): {
    signals: readonly MonitoringSignal[];
    includeContent: boolean;
    /** Null where no metric is taken. */
    metrics: OtlpTemporality | null;
  } | null;
  /** Whether a signal goes anywhere now. Unknown yet counts as yes. */
  wants(signal: MonitoringSignal): boolean;
  start(deps: MonitoringDeps): Promise<void>;
  /**
   * Reads the connection again, so that a change holds at once in the api
   * process it was made in. Another reads it within `BEAT_MS`.
   */
  refresh(): Promise<void>;
  /** One made-up record of each signal, sent now. */
  test(
    receiver: Receiver,
    signals: readonly MonitoringSignal[],
  ): Promise<MonitoringTestResult[]>;
  close(): Promise<void>;
};

/** A span, a line or a figure that says it is a test and nothing else. */
function testBody(signal: MonitoringSignal, resource: OtlpResource): OtlpBody {
  const atMs = Date.now();
  const name = "werft.monitoring.test";
  if (signal === "logs")
    return encodeLogs([
      {
        resource,
        atMs,
        severity: { number: SEVERITY_NUMBERS.info, text: "info" },
        body: "Werft monitoring test",
        eventName: name,
        attributes: {},
      },
    ]);
  if (signal === "metrics")
    return encodeMetrics(resource, [
      {
        name,
        unit: "1",
        description: "1 each time an owner tests the monitoring connection.",
        kind: "gauge",
        points: [{ attributes: {}, startMs: atMs, atMs, value: 1 }],
      },
    ]);
  const nano = `${BigInt(atMs) * 1_000_000n}`;
  return encodeSpans([
    readableSpanOf({
      traceId: randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
      name,
      kind: 1,
      startUnixNano: nano,
      endUnixNano: nano,
      attributes: {},
      events: [],
      links: [],
      status: { code: 0 },
      resource,
      scope: { name: "@werft-ai/observability" },
    }),
  ]);
}

/** What waits to be sent, and under which consent it holds words. */
type Held<T> = {
  record: T;
  /**
   * The revision of the connection that asked for words as they came. They go
   * to that one alone while it still asks: another, though its address is the
   * same, was not what they were given for. Null for a record without any.
   */
  wordsFor: number | null;
  /** What goes in its place without the words; absent, nothing does. */
  bare?: T;
  place?: WordsPlace;
};

const isEngineRecord = <T>(
  given: T | EngineRecord<T>,
): given is EngineRecord<T> =>
  typeof given === "object" && given !== null && "worded" in given;

/** The points of one metric together, in the order they were handed in. */
function byName(metrics: readonly OtlpMetric[]): OtlpMetric[] {
  const merged = new Map<string, OtlpMetric>();
  for (const metric of metrics) {
    const key = JSON.stringify([
      metric.name,
      metric.kind,
      "temporality" in metric && metric.temporality,
    ]);
    const same = merged.get(key);
    if (same) (same.points as unknown[]).push(...metric.points);
    else
      merged.set(key, { ...metric, points: [...metric.points] } as OtlpMetric);
  }
  return [...merged.values()];
}

/**
 * Everything the server sends to a monitoring tool goes through here, its own
 * data and an engine's each through one of these, in the api process alone.
 * What is handed in is held in memory of a fixed size and sent in the
 * background: no request, turn or shutdown waits for the receiver, and what
 * does not fit or does not go is dropped and counted.
 *
 * `local` writes to stdout alone. What this says about its own sending goes
 * there, or a receiver that fails would be sent the lines about failing.
 */
export function createMonitoringPipeline(options: {
  local: Pick<StructuredLogger, "info" | "warn">;
  /** The api process, on its own lines and on what it alone counts; or the engine. */
  resource: OtlpResource;
  /** The installation, on the figures any api may send: no process in it. */
  sharedResource: OtlpResource;
  /** Whose data it is, which the lines about sending it say. */
  source?: MonitoringSource;
}): MonitoringPipeline {
  const { local, resource, sharedResource, source = "werft" } = options;
  /** undefined until it is read once: what comes before that is held. */
  let connection: OpenMonitoringRecord | null | undefined;
  let deps: MonitoringDeps | undefined;
  let closed = false;

  const wants = (signal: MonitoringSignal): boolean =>
    !closed &&
    (connection === undefined ||
      (connection?.signals.some((one) => one.signal === signal) ?? false));

  const written = new Map<MonitoringSignal, { key: string; atMs: number }>();

  /** Notes what a try came to, for the console, and logs when that changes. */
  const note = (
    { revision }: OpenMonitoringRecord,
    signal: MonitoringSignal,
    delivery: Delivery,
  ) => {
    const failure = delivery.ok ? null : delivery.failure;
    const key = JSON.stringify([revision, failure]);
    const last = written.get(signal);
    if (last?.key === key && Date.now() - last.atMs < SAME_OUTCOME_MS) return;
    written.set(signal, { key, atMs: Date.now() });
    if (last?.key !== key) {
      if (failure)
        local.warn("Monitoring data was not sent", {
          event: "monitoring.send_failed",
          source,
          signal,
          reason_code: failure.reason,
          status: failure.status,
        });
      else if (last !== undefined)
        local.info("Monitoring data is being sent", {
          event: "monitoring.sent",
          source,
          signal,
        });
    }
    void deps?.store
      .recordOutcome({ revision, signal, failure })
      .catch(() => written.delete(signal));
  };

  const deliverNow = async (
    signal: MonitoringSignal,
    body: OtlpBody,
    to: OpenMonitoringRecord | null | undefined = connection,
    workspaceId?: string,
  ): Promise<Delivery> => {
    if (!deps || to === undefined)
      return {
        ok: false,
        failure: { reason: "unreachable", status: null },
        again: true,
        untaken: true,
        retryAfterMs: null,
      };
    // Disconnected, or this signal switched off, since it was held.
    if (to === null || !wants(signal)) return { ok: true };
    const delivery = await deps.deliver(to, signal, body, workspaceId);
    note(to, signal, delivery);
    return delivery;
  };

  const wordsAskedFor = () =>
    connection?.includeContent ? connection.revision : null;

  const held = <T>(given: T | EngineRecord<T>): Held<T> => {
    const wordsFor = wordsAskedFor();
    if (!isEngineRecord(given)) return { record: given, wordsFor };
    const { bare, place } = given;
    if (wordsFor === null) return { record: bare, wordsFor };
    try {
      return { record: given.worded(), wordsFor, bare, place };
    } catch {
      // They could not be masked.
      return { record: bare, wordsFor: null };
    }
  };

  let unjudgedLoggedAt = 0;
  /** Those of `places` that are open. Not known to be is closed. */
  const openOf = async (
    places: readonly WordsPlace[],
  ): Promise<ReadonlySet<string>> => {
    if (!deps || places.length === 0) return new Set();
    try {
      return await deps.wordsOpenIn(places);
    } catch (error) {
      if (Date.now() - unjudgedLoggedAt >= DROPS_LOGGED_MS) {
        unjudgedLoggedAt = Date.now();
        local.warn(
          "Conversation text was left out of monitoring data: who may see it could not be read",
          { event: "monitoring.words_left_out", source, error },
        );
      }
      return new Set();
    }
  };

  /**
   * Sends a batch, each try anew: with the words of those records alone that
   * may still go, by the connection and by who sees the place they are of.
   */
  const deliverHeld = async <T>(
    signal: MonitoringSignal,
    batch: readonly Held<T>[],
    encode: (records: T[]) => OtlpBody,
    workspaceId?: string,
  ): Promise<Delivery> => {
    const places = new Map<string, WordsPlace>();
    for (const { place, wordsFor } of batch)
      if (place && wordsFor !== null && wordsFor === wordsAskedFor())
        places.set(place.id, place);
    const open = await openOf([...places.values()]);
    // From here to the sending nothing waits: this is what the words go by.
    const asked = wordsAskedFor();
    const records = batch.flatMap(({ record, wordsFor, bare, place }) => {
      if (
        wordsFor === null ||
        (wordsFor === asked && (place === undefined || open.has(place.id)))
      )
        return [record];
      return bare === undefined ? [] : [bare];
    });
    if (records.length === 0) return { ok: true };
    return deliverNow(signal, encode(records), connection, workspaceId);
  };

  const heldBytes =
    <T>(sizeOf: (record: T) => number) =>
    ({ record, bare }: Held<T>) =>
      sizeOf(record) + (bare === undefined ? 0 : sizeOf(bare));

  const logs = createSendQueue<Held<OtlpLog>>({
    sizeOf: heldBytes(roughBytes),
    send: (batch) => deliverHeld("logs", batch, encodeLogs),
  });

  const spans = createSendQueue<Held<ReadableSpan>>({
    sizeOf: heldBytes(
      ({ name, attributes, events, links, status }) =>
        256 + roughBytes([name, attributes, status, events, links]),
    ),
    async send(batch) {
      if (
        !deps ||
        !connection ||
        !keepsTenantsApart(connection, deps.environment)
      )
        return deliverHeld("traces", batch, encodeSpans);
      // The environment's collector may keep workspaces apart by a header.
      const groups = new Map<string | undefined, Held<ReadableSpan>[]>();
      for (const span of batch) {
        const given = span.record.attributes[WORKSPACE_ATTRIBUTE];
        const workspaceId = typeof given === "string" ? given : undefined;
        const group = groups.get(workspaceId);
        if (group === undefined) groups.set(workspaceId, [span]);
        else group.push(span);
      }
      let failure: Delivery | undefined;
      let took = false;
      for (const [workspaceId, group] of groups) {
        const delivery = await deliverHeld(
          "traces",
          group,
          encodeSpans,
          workspaceId,
        );
        if (delivery.ok) took = true;
        else failure ??= delivery;
      }
      // Sent again, those that went through would be there twice.
      return failure && !failure.ok
        ? { ...failure, again: failure.again && !took }
        : { ok: true };
    },
  });
  // One metric with every engine's points: a receiver may keep one of two
  // under one name.
  const metrics = createSendQueue<Held<OtlpMetric>>({
    sizeOf: heldBytes(roughBytes),
    send: (batch) =>
      deliverHeld("metrics", batch, (records) =>
        encodeMetrics(resource, byName(records)),
      ),
  });
  const queues = { logs, metrics, traces: spans };

  let asked = 0;
  let answered = 0;
  let unread = false;
  const refresh = async () => {
    if (!deps || closed) return;
    asked += 1;
    const ask = asked;
    try {
      const read = await deps.store.open();
      // A read that began before a change and ends after it is an old one.
      if (ask < answered) return;
      answered = ask;
      connection = read;
      unread = false;
    } catch (error) {
      // The last one read goes on; none read yet is asked for again.
      if (!unread)
        local.warn("The monitoring connection could not be read", {
          event: "monitoring.read_failed",
          source,
          error,
        });
      unread = true;
      return;
    }
    if (!wants("logs")) logs.clear();
    if (!wants("metrics")) metrics.clear();
    if (!wants("traces")) spans.clear();
  };

  let own: ReturnType<typeof createOwnMetrics> | undefined;
  const sendMetrics = async () => {
    const now = connection;
    if (!deps || !now || !wants("metrics")) return;
    const send = (to: OpenMonitoringRecord, body: OtlpBody) =>
      deliverNow("metrics", body, to);
    await Promise.all([
      own?.(now),
      sendSharedMetrics({
        connection: now,
        store: deps.store,
        families: deps.sharedFamilies,
        resource: sharedResource,
        send,
      }),
    ]);
  };

  let dropsLoggedAt = 0;
  const logDrops = () => {
    if (Date.now() - dropsLoggedAt < DROPS_LOGGED_MS) return;
    for (const signal of MONITORING_SIGNAL_VALUES) {
      const count = queues[signal].takeDropped();
      if (count === 0) continue;
      dropsLoggedAt = Date.now();
      local.warn("Monitoring data was dropped", {
        event: "monitoring.dropped",
        source,
        signal,
        count,
      });
    }
  };

  let beating = false;
  const beat = async () => {
    // One at a time: a slow database or receiver is not asked twice over.
    if (beating) return;
    beating = true;
    try {
      await refresh();
      await sendMetrics();
      logDrops();
    } catch (error) {
      local.warn("The metrics could not be sent", {
        event: "monitoring.metrics_failed",
        error,
      });
    } finally {
      beating = false;
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;

  const pushLog: MonitoringPipeline["log"] = (log) => {
    if (wants("logs")) logs.push(held(log));
  };

  return {
    resource,
    logSink: { write: (record) => pushLog(otlpLogOf(record, resource)) },
    log: pushLog,
    spanExporter: {
      export(ended, done) {
        if (wants("traces")) for (const span of ended) spans.push(held(span));
        done({ code: 0 });
      },
      forceFlush: async () => {},
      shutdown: async () => {},
    },
    span(span) {
      if (wants("traces")) spans.push(held(span));
    },
    metric(metric) {
      if (wants("metrics")) metrics.push(held(metric));
    },
    sends: () =>
      connection && !closed
        ? {
            signals: connection.signals.map(({ signal }) => signal),
            includeContent: connection.includeContent,
            metrics:
              MONITORING_DESTINATIONS[connection.target.destination].metrics,
          }
        : null,
    wants,
    async start(given) {
      deps = given;
      own = createOwnMetrics({
        families: given.ownFamilies,
        resource,
        send: (to, body) => deliverNow("metrics", body, to),
      });
      await refresh();
      timer = setInterval(() => void beat(), BEAT_MS);
      timer.unref();
    },
    refresh,
    async test(receiver, signals) {
      const { deliver } = deps ?? {};
      if (!deliver) throw new Error("the monitoring pipeline has not started");
      return Promise.all(
        MONITORING_SIGNAL_VALUES.filter((one) => signals.includes(one)).map(
          async (signal) => {
            const delivery = await deliver(
              receiver,
              signal,
              testBody(signal, resource),
            );
            return { signal, failure: delivery.ok ? null : delivery.failure };
          },
        ),
      );
    },
    async close() {
      clearInterval(timer);
      await Promise.all(
        Object.values(queues).map((queue) => queue.close(CLOSE_MS)),
      );
      closed = true;
    },
  };
}
