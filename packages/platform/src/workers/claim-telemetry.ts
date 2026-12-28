import type {
  ClaimEngineTelemetry,
  ClaimTelemetry,
  TraceContentMode,
} from "@werft-ai/contracts";

/**
 * What the gateway needs to say about tracing, owned here so the gateway
 * depends on no tracing package. A workspace's content mode can only lower the
 * installation's ceiling, which is the source's job to enforce.
 */
export interface ClaimTelemetrySource {
  claim(workspaceContentMode?: TraceContentMode): Promise<ClaimTelemetry>;
  /**
   * What an engine of `kind`, or of the kind the response server runs, is to
   * send of itself; undefined while that is nothing.
   */
  engine?(kind?: string): ClaimEngineTelemetry | undefined;
  /** Undefined while tracing is off. */
  contentMode(
    workspaceContentMode?: TraceContentMode,
  ): Promise<TraceContentMode | undefined>;
}

/** What a session claim says of both, for an engine of `kind`. */
export async function telemetryOnWire(
  source: ClaimTelemetrySource | undefined,
  kind: string,
): Promise<{
  telemetry?: ClaimTelemetry;
  engine_telemetry?: ClaimEngineTelemetry;
}> {
  if (source === undefined) return {};
  const engine = source.engine?.(kind);
  return {
    telemetry: await source.claim(),
    ...(engine === undefined ? {} : { engine_telemetry: engine }),
  };
}
