// How the slack role, the scheduler and the reconciler hand their logs and
// spans to the api, which alone sends them to a monitoring tool.
import { randomUUID } from "node:crypto";
import { issueTelemetrySenderToken, type TelemetrySender } from "@werft-ai/db";
import { createEnforcedPool } from "@werft-ai/db/pool";
import * as schema from "@werft-ai/db/schema";
import {
  consoleLogSink,
  createLogger,
  type StructuredLogger,
  setProcessLogSink,
  telemetryIngestUrl,
} from "@werft-ai/observability";
import { createLogForwarder, postLogLines } from "@werft-ai/system/log-forward";
import { drizzle } from "drizzle-orm/node-postgres";
import { queueDatabaseUrl } from "../database-url.ts";
import { INSTANCE_HEADER } from "../ingest/own-process-lane.ts";

type Environment = Readonly<Record<string, string | undefined>>;

const TOKEN_TTL_MS = 60 * 60 * 1_000;
const POST_TIMEOUT_MS = 5_000;

export type RoleTelemetry = {
  /** Sends one OTLP/JSON body of spans; throws when the api did not take it. */
  sendSpans(body: Uint8Array): Promise<void>;
  /** Whether the api sends spans on: false for a while after it said not. */
  spansWanted(): boolean;
  /** Sends what is held, for `withinMs` at most, and takes no more. */
  close(withinMs: number): Promise<void>;
};

/** Issued on a connection of its own, open for that one statement. */
async function issueToken(
  environment: Environment,
  service: TelemetrySender,
  logger: StructuredLogger,
): Promise<string> {
  const pool = createEnforcedPool(
    queueDatabaseUrl(environment),
    logger,
    "telemetry-token",
    { connectMs: 2_000, statementMs: 2_000, queryMs: 3_000 },
    { max: 1 },
  );
  try {
    return await issueTelemetrySenderToken(
      drizzle(pool, { schema }),
      service,
      TOKEN_TTL_MS,
    );
  } finally {
    await pool.end();
  }
}

/**
 * A token kept until half its life is over, or until the api refuses it: a
 * restored database may not know it.
 */
export function heldToken(
  issue: () => Promise<string>,
  now: () => number = Date.now,
): { get(): Promise<string>; refused(): void } {
  let held: { token: Promise<string>; until: number } | undefined;
  return {
    get() {
      if (held === undefined || now() >= held.until) {
        const token = issue();
        const mine = { token, until: now() + TOKEN_TTL_MS / 2 };
        held = mine;
        token.catch(() => {
          if (held === mine) held = undefined;
        });
      }
      return held.token;
    },
    refused() {
      held = undefined;
    },
  };
}

/**
 * Has every logger of this process hand its lines to the api beside stdout.
 * Null while the deployment names no address of the api's ingest. Nothing
 * here waits for the api: what it does not take is dropped.
 */
export function startRoleTelemetry(
  service: TelemetrySender,
  environment: Environment,
  options: {
    issue?: () => Promise<string>;
    /** Writes to stdout alone, or what is said of the sending would be sent. */
    local?: StructuredLogger;
  } = {},
): RoleTelemetry | null {
  const url = telemetryIngestUrl(environment)?.replace(/\/$/, "");
  if (url === undefined) return null;
  const local = options.local ?? createLogger({ sinks: [consoleLogSink()] });
  const token = heldToken(
    options.issue ?? (() => issueToken(environment, service, local)),
  );
  const instanceId = randomUUID();
  const headers = async () => ({
    authorization: `Bearer ${await token.get()}`,
    [INSTANCE_HEADER]: instanceId,
  });
  const lines = createLogForwarder({
    onDropped: (count) =>
      local.warn("Telemetry dropped", {
        event: "monitoring.dropped",
        signal: "logs",
        count,
      }),
  });
  const post = postLogLines(`${url}/v1/logs`, headers);
  lines.open(async (body) => {
    const response = await post(body);
    if (response.status === 401) token.refused();
    return response;
  });
  setProcessLogSink(lines);

  let spansUnwantedUntil = 0;
  return {
    async sendSpans(body) {
      const response = await fetch(`${url}/v1/traces`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(await headers()) },
        body: new TextDecoder().decode(body),
        redirect: "error",
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
      await response.body?.cancel();
      if (response.status === 401) token.refused();
      if (!response.ok)
        throw new Error(`Telemetry ingest answered ${response.status}`);
      const pause = Number(response.headers.get("retry-after") ?? 0) * 1_000;
      if (pause > 0) spansUnwantedUntil = Date.now() + pause;
    },
    spansWanted: () => Date.now() >= spansUnwantedUntil,
    async close(withinMs) {
      setProcessLogSink(undefined);
      await lines.close(withinMs);
    },
  };
}
