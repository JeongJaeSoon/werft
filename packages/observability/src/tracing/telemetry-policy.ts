import type {
  ContentMode,
  ContentSettings,
  SamplerKind,
  TracingSettings,
} from "./config.ts";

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
      readonly content_mode: ContentMode;
      readonly content_max_bytes: number;
      readonly sampler: SamplerKind;
      readonly sampler_arg: number;
    };

export interface TelemetryPolicy {
  /** The `telemetry` block of a bootstrap claim. */
  claim(workspaceContentMode?: ContentMode): Promise<ClaimTelemetry>;
  /** The `content_mode` of a nextInput; undefined while tracing is off. */
  contentMode(
    workspaceContentMode?: ContentMode,
  ): Promise<ContentMode | undefined>;
}

/** A workspace can only lower the installation's ceiling, never raise it. */
export function effectiveContentMode(
  installation: ContentMode,
  workspace: ContentMode | undefined,
): ContentMode {
  return installation === "metadata" || workspace === "metadata"
    ? "metadata"
    : "full";
}

// Spans carry no content while the settings cannot say they may: a blocked
// or unreadable key closes what it sets, never the claim it rides on.
const CLOSED: ContentSettings = { mode: "metadata", maxBytes: 1 };

/**
 * `settings` is what `parseTracingSettings` returned: undefined means off.
 * `installation.traceContent` is read at each claim and input.
 */
export function createTelemetryPolicy(
  settings: TracingSettings | undefined,
  installation: { traceContent: () => Promise<ContentSettings> },
): TelemetryPolicy {
  const contentNow = () => installation.traceContent().catch(() => CLOSED);
  return {
    async claim(workspaceContentMode) {
      if (settings === undefined) return { enabled: false };
      const { mode, maxBytes } = await contentNow();
      return {
        enabled: true,
        ingest_url: settings.ingest.url,
        content_mode: effectiveContentMode(mode, workspaceContentMode),
        content_max_bytes: maxBytes,
        sampler: settings.sampler.kind,
        sampler_arg: settings.sampler.ratio,
      };
    },
    async contentMode(workspaceContentMode) {
      if (settings === undefined) return undefined;
      const { mode } = await contentNow();
      return effectiveContentMode(mode, workspaceContentMode);
    },
  };
}
