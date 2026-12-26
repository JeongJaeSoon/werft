import type { SamplerKind, TracingSettings } from "./config.ts";

/**
 * What the API tells a worker about tracing. Shaped like the worker protocol's
 * claim `telemetry` without importing it; the consumer owns the port and this
 * satisfies it structurally.
 */
export type ClaimTelemetry =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly ingest_url: string;
      readonly content_mode: "metadata";
      readonly content_max_bytes: number;
      readonly sampler: SamplerKind;
      readonly sampler_arg: number;
    };

export interface TelemetryPolicy {
  /** The `telemetry` block of a bootstrap claim. */
  claim(): Promise<ClaimTelemetry>;
  /** The `content_mode` of a nextInput; undefined while nothing is sent. */
  contentMode(): Promise<"metadata" | undefined>;
}

/**
 * Tells a worker to send while the installation sends its logs or its traces
 * somewhere, `wanted` asked at each claim and input. What it draws never
 * holds the words of a conversation or of code: no setting raises that.
 */
export function createTelemetryPolicy(
  settings: Pick<TracingSettings, "ingest" | "sampler">,
  wanted: (signal: "logs" | "traces") => boolean,
): TelemetryPolicy {
  const { ingest, sampler } = settings;
  return {
    async claim() {
      const traces = wanted("traces");
      if (ingest.url === undefined || !(traces || wanted("logs")))
        return { enabled: false };
      return {
        enabled: true,
        ingest_url: ingest.url,
        content_mode: "metadata",
        content_max_bytes: 1,
        sampler: traces ? sampler.kind : "always_off",
        sampler_arg: traces ? sampler.ratio : 0,
      };
    },
    async contentMode() {
      return ingest.url !== undefined && (wanted("traces") || wanted("logs"))
        ? "metadata"
        : undefined;
    },
  };
}
