// Counts the api's answers to Slack's Events API requests in this process.
// The metrics role reads the database at scrape time, so it cannot count the
// answers given while the database was slow or down; this counter can.
import type { StructuredLogger } from "@werft-ai/observability";
import { METRIC_PREFIX } from "../metrics/families.ts";
import { metricsHandler, metricsPortFromEnv } from "../metrics/server.ts";
import type { AmbiguousPathGuard } from "./ambiguous-path.ts";

/** The codes the route answers; any other status is counted as `other`. */
export const SLACK_EVENT_RESPONSE_CODES = [
  "200",
  "400",
  "401",
  "408",
  "413",
  "429",
  "500",
  "503",
] as const;
const OTHER = "other";

export const SLACK_EVENT_RESPONSES_METRIC = `${METRIC_PREFIX}_slack_event_responses_total`;

export type SlackEventResponses = {
  count(status: number): void;
  /** The counter in the Prometheus text exposition format (0.0.4). */
  render(): string;
};

export function createSlackEventResponses(): SlackEventResponses {
  // Every code starts at 0, so a ratio over them has a series from the start.
  const counts = new Map<string, number>(
    [...SLACK_EVENT_RESPONSE_CODES, OTHER].map((code) => [code, 0]),
  );
  return {
    count(status) {
      const code = String(status);
      const key = counts.has(code) ? code : OTHER;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
    render() {
      const name = SLACK_EVENT_RESPONSES_METRIC;
      return [
        `# HELP ${name} Answers to Slack Events API requests by HTTP status, since this api process started.`,
        `# TYPE ${name} counter`,
        ...[...counts].map(
          ([code, value]) => `${name}{code="${code}"} ${value}`,
        ),
        "",
      ].join("\n");
    },
  };
}

/**
 * The egress authorizer listener's refusals a stolen, replayed or forged
 * call shows up as: 401 (a bearer or token not, or no longer, good) and 409
 * (a report that contradicts one already taken). Other statuses are not
 * counted.
 */
export const EGRESS_AUTHORIZER_REFUSAL_CODES = ["401", "409"] as const;

export const EGRESS_AUTHORIZER_REFUSALS_METRIC = `${METRIC_PREFIX}_egress_authorizer_refusals_total`;

/**
 * The line each counted refusal writes, for a log-based count where nothing
 * scrapes this process (the Compose Datadog overlay).
 */
export const EGRESS_AUTHORIZER_REFUSED_EVENT = "egress.authorizer.refused";

export function createEgressAuthorizerRefusals(
  logger: Pick<StructuredLogger, "info">,
): SlackEventResponses {
  const counts = new Map<string, number>(
    EGRESS_AUTHORIZER_REFUSAL_CODES.map((code) => [code, 0]),
  );
  return {
    count(status) {
      const code = String(status);
      const value = counts.get(code);
      if (value === undefined) return;
      counts.set(code, value + 1);
      logger.info("Egress authorizer listener refused a request", {
        event: EGRESS_AUTHORIZER_REFUSED_EVENT,
        status,
      });
    },
    render() {
      const name = EGRESS_AUTHORIZER_REFUSALS_METRIC;
      return [
        `# HELP ${name} Answers of the egress authorizer listener with status 401 or 409, since this api process started.`,
        `# TYPE ${name} counter`,
        ...[...counts].map(
          ([code, value]) => `${name}{code="${code}"} ${value}`,
        ),
        "",
      ].join("\n");
    },
  };
}

export const MODEL_CALL_RECORDS_DROPPED_METRIC = `${METRIC_PREFIX}_model_call_records_dropped_total`;

/** How many records of a model call's end the egress proxies said they gave up. */
export function createModelCallRecordsDropped() {
  let dropped = 0;
  return {
    add(count: number) {
      dropped += count;
    },
    render() {
      const name = MODEL_CALL_RECORDS_DROPPED_METRIC;
      return [
        `# HELP ${name} Records of how a model call ended that an egress proxy dropped with its waiting line full, as told to this api process since it started. The calls and their cost are not affected.`,
        `# TYPE ${name} counter`,
        `${name} ${dropped}`,
        "",
      ].join("\n");
    },
  };
}

export const PACKAGES_BLOCKED_METRIC = `${METRIC_PREFIX}_malicious_packages_blocked_total`;

/** How many downloads of versions known to be malicious were refused. */
export function createPackagesBlocked() {
  let blocked = 0;
  return {
    add() {
      blocked += 1;
    },
    render() {
      const name = PACKAGES_BLOCKED_METRIC;
      return [
        `# HELP ${name} Package versions known to be malicious that were refused to a session, as recorded by this api process since it started. One version counts once for each attempt of a session.`,
        `# TYPE ${name} counter`,
        `${name} ${blocked}`,
        "",
      ].join("\n");
    },
  };
}

export const MODEL_CALL_DAYS_UNLIKE_METRIC = `${METRIC_PREFIX}_model_call_days_unlike_total`;

/** How often a read of a month found its days added up unlike its calls. */
export function createModelCallDaysUnlike() {
  let reads = 0;
  return {
    add() {
      reads += 1;
    },
    render() {
      const name = MODEL_CALL_DAYS_UNLIKE_METRIC;
      return [
        `# HELP ${name} Reads of the model calls whose days added up did not match the calls, since this api process started. Each was answered from the calls themselves. A few just after a day is added up are of a call written late, and stop with the reconciler's next pass.`,
        `# TYPE ${name} counter`,
        `${name} ${reads}`,
        "",
      ].join("\n");
    },
  };
}

/** Counts the status of every answer `fetch` gives. */
export function countingAnswers<Rest extends unknown[]>(
  counter: Pick<SlackEventResponses, "count">,
  fetch: (request: Request, ...rest: Rest) => Response | Promise<Response>,
): (request: Request, ...rest: Rest) => Promise<Response> {
  return async (request, ...rest) => {
    const response = await fetch(request, ...rest);
    counter.count(response.status);
    return response;
  };
}

/** `guard.front`, with the status of every answer counted after it. */
export function countingFront(
  guard: Pick<AmbiguousPathGuard, "front">,
  counter: Pick<SlackEventResponses, "count">,
): AmbiguousPathGuard["front"] {
  return (listener, fetch) =>
    countingAnswers(counter, guard.front(listener, fetch));
}

/** The counters only this api process holds, served together on /metrics. */
export function apiCounters(logger: Pick<StructuredLogger, "info">) {
  const slackEventResponses = createSlackEventResponses();
  const authorizerRefusals = createEgressAuthorizerRefusals(logger);
  const modelCallRecordsDropped = createModelCallRecordsDropped();
  const modelCallDaysUnlike = createModelCallDaysUnlike();
  const packagesBlocked = createPackagesBlocked();
  return {
    packagesBlocked,
    slackEventResponses,
    authorizerRefusals,
    modelCallRecordsDropped,
    modelCallDaysUnlike,
    render: () =>
      slackEventResponses.render() +
      authorizerRefusals.render() +
      modelCallRecordsDropped.render() +
      modelCallDaysUnlike.render() +
      packagesBlocked.render(),
  };
}

/**
 * The api's own /metrics listener, apart from the public and /internal ones:
 * open only when METRICS_PORT is set.
 */
export function serveApiMetrics(
  environment: Record<string, string | undefined>,
  responses: Pick<SlackEventResponses, "render">,
  logger: StructuredLogger,
  hostname?: string,
) {
  const port = metricsPortFromEnv(environment);
  if (port === undefined) return undefined;
  const server = Bun.serve({
    port,
    ...(hostname === undefined ? {} : { hostname }),
    fetch: metricsHandler(async () => responses.render(), logger),
  });
  logger.info("API metrics listening", { port: server.port });
  return server;
}
