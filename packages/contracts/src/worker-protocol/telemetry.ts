import { z } from "zod";
import { monitoringSignalSchema } from "../api/monitoring.ts";

export const TRACE_CONTENT_MODE_VALUES = ["full", "metadata"] as const;
export const traceContentModeSchema = z.enum(TRACE_CONTENT_MODE_VALUES);

export const TRACE_SAMPLER_VALUES = [
  "always_on",
  "always_off",
  "traceidratio",
] as const;
export const traceSamplerSchema = z.enum(TRACE_SAMPLER_VALUES);

// What the API tells the worker about tracing, once per attempt. Off is only
// `enabled: false`: no address and no mode to act on. `sampler` and
// `sampler_arg` are optional because an API that predates them sends neither;
// read the pair with `claimTelemetrySampler`, never field by field.
export const claimTelemetrySchema = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }).strict(),
  z
    .object({
      enabled: z.literal(true),
      ingest_url: z.url(),
      content_mode: traceContentModeSchema,
      content_max_bytes: z.number().int().positive(),
      sampler: traceSamplerSchema.optional(),
      sampler_arg: z.number().min(0).max(1).optional(),
    })
    .strict(),
]);

/**
 * What the engine is to write about itself, and the ingest listener the
 * worker hands that on to. Absent while nothing of an engine's goes anywhere:
 * the engine then runs with no word of it. The console's choice is applied by
 * the server again to all that comes in, so this only saves sending what
 * would be dropped.
 */
export const claimEngineTelemetrySchema = z.object({
  ingest_url: z.url(),
  signals: z.array(monitoringSignalSchema).min(1),
  /** The words of a conversation, code and tools too. */
  include_content: z.boolean(),
  /** How counters are counted; null where no metric is taken. */
  metrics: z.enum(["cumulative", "delta"]).nullable(),
});
/** A session claim's words on both. Top-level so an older worker drops them. */
export const claimTelemetryShape = {
  // Absent from an older API: the worker traces nothing.
  telemetry: claimTelemetrySchema.optional(),
  // Absent from an older API and while the engine is to send nothing.
  engine_telemetry: claimEngineTelemetrySchema.optional(),
};

export type ClaimEngineTelemetry = z.infer<typeof claimEngineTelemetrySchema>;

export type ClaimTelemetry = z.infer<typeof claimTelemetrySchema>;
export type TraceContentMode = z.infer<typeof traceContentModeSchema>;

/**
 * The sampler a claim asks for. A claim without the pair (an older API) reads
 * as `always_on`; a `traceidratio` without its ratio reads as 1, the key's
 * default. `ratio` feeds `sampleByTraceId`.
 */
export function claimTelemetrySampler(telemetry: ClaimTelemetry | undefined): {
  kind: (typeof TRACE_SAMPLER_VALUES)[number];
  ratio: number;
} {
  if (telemetry?.enabled !== true) return { kind: "always_on", ratio: 1 };
  switch (telemetry.sampler) {
    case "always_off":
      return { kind: "always_off", ratio: 0 };
    case "traceidratio":
      return { kind: "traceidratio", ratio: telemetry.sampler_arg ?? 1 };
    default:
      return { kind: "always_on", ratio: 1 };
  }
}
