import { randomBytes } from "node:crypto";
import {
  type ClaimEngineTelemetry,
  MONITORING_SIGNAL_VALUES,
} from "@werft-ai/contracts";
import type { TelemetryExport } from "@werft-ai/runtime-core";
import type { SecretScrubber } from "@werft-ai/system";
import {
  type RelayFailed,
  type RelayWarn,
  relayFailed,
} from "../relay-answer.ts";
import type { FetchLike } from "./session.ts";

/** Whose an engine's data is: the headers that say so, and what it must not hold. */
export type EngineDataSender = {
  readonly credentials: Readonly<Record<string, string>>;
  readonly scrubber: Pick<SecretScrubber, "scrub">;
};

type Exporter = {
  readonly ingestUrl: string;
  sender: EngineDataSender | null;
  /** Until when the sender's name is good for what comes in; null, no end. */
  until: number | null;
};

/** What the ingest listener takes in one request. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 5_000;
/**
 * How long after its turn a topic's engine is still heard: it writes on a
 * clock of its own, its figures once a minute. The listener takes a turn's
 * data for longer than this.
 */
const HEARD_AFTER_TURN_MS = 120_000;

/**
 * Where an engine sends what it writes about itself: a listener on this
 * host's loopback, which puts on the credential the engine never holds, takes
 * out the secrets this process knows, and hands it on to the ingest listener.
 * Each engine has an address nothing else is told. The engine writes in the
 * background, so an ingest that is slow or gone costs its data, not a turn.
 */
export class EngineTelemetryRelay {
  private readonly exporters = new Map<string, Exporter>();
  private server: ReturnType<typeof Bun.serve> | undefined;
  private readonly call: FetchLike;
  private readonly failed: RelayFailed;
  private readonly timeoutMs: number;
  /** Told once until something goes through again. */
  private down = false;
  private readonly now: () => number;

  constructor(
    options: {
      fetch?: FetchLike;
      warn?: RelayWarn;
      timeoutMs?: number;
      now?: () => number;
    } = {},
  ) {
    this.call =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.failed = relayFailed("telemetry", options.warn);
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  /**
   * What a new engine is started with, which is heard once `hold` names its
   * sender. Nothing while no listener opens: the engine runs without it.
   */
  open(claim: ClaimEngineTelemetry): TelemetryExport | undefined {
    try {
      this.server ??= this.listen();
    } catch (error) {
      this.failed("before_answer", error);
      return undefined;
    }
    const key = randomBytes(16).toString("hex");
    this.exporters.set(key, {
      ingestUrl: claim.ingest_url.replace(/\/$/, ""),
      sender: null,
      until: null,
    });
    return {
      endpoint: `${this.server.url.origin}/${key}`,
      signals: claim.signals,
      includeContent: claim.include_content,
      metrics: claim.metrics,
    };
  }

  private listen() {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      maxRequestBodySize: MAX_BODY_BYTES,
      fetch: (request) => this.relay(request),
      error: (error) => {
        this.failed("before_answer", error);
        return new Response(null, { status: 503 });
      },
    });
    server.unref();
    return server;
  }

  /** From here on what the engine sends is this sender's. */
  hold({ endpoint }: TelemetryExport, sender: EngineDataSender): void {
    const exporter = this.exporters.get(keyOf(endpoint));
    if (exporter) Object.assign(exporter, { sender, until: null });
  }

  /** The turn ended: what comes in a while from now is nobody's. */
  release({ endpoint }: TelemetryExport): void {
    const exporter = this.exporters.get(keyOf(endpoint));
    if (exporter) exporter.until = this.now() + HEARD_AFTER_TURN_MS;
  }

  close({ endpoint }: TelemetryExport): void {
    this.exporters.delete(keyOf(endpoint));
  }

  stop(): void {
    this.exporters.clear();
    void this.server?.stop(true);
  }

  private async relay(request: Request): Promise<Response> {
    const [, key = "", ...rest] = new URL(request.url).pathname.split("/");
    const exporter = this.exporters.get(key);
    const signal = MONITORING_SIGNAL_VALUES.find(
      (one) => rest.join("/") === `v1/${one}`,
    );
    if (!exporter || !signal || request.method !== "POST")
      return new Response(null, { status: 404 });
    const { sender, until, ingestUrl } = exporter;
    // Answered as taken, or the engine would hold it and send it again.
    if (sender === null || (until !== null && this.now() > until)) {
      await request.body?.cancel();
      return Response.json({});
    }
    let body: string;
    try {
      body = JSON.stringify(sender.scrubber.scrub(await request.json()));
    } catch {
      return new Response(null, { status: 400 });
    }
    try {
      const response = await this.call(`${ingestUrl}/v1/engine/${signal}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...sender.credentials },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      await response.body?.cancel();
      this.down = false;
      return new Response(response.ok ? "{}" : null, {
        status: response.status,
        headers: { "content-type": "application/json" },
      });
    } catch (error) {
      if (!this.down) this.failed("before_answer", error);
      this.down = true;
      return new Response(null, { status: 503 });
    }
  }
}

const keyOf = (endpoint: string) => new URL(endpoint).pathname.slice(1);
