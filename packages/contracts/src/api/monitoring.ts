import { z } from "zod";
import { timestampSchema } from "../shared/index.ts";
import { runtimeKindSchema } from "../shared/runtime-kind.ts";

/** Whose data a connection sends: the server's own, or an engine's. */
export type MonitoringSource = "werft" | z.infer<typeof runtimeKindSchema>;

/** What is sent, in the order the console lists it. */
export const MONITORING_SIGNAL_VALUES = ["logs", "metrics", "traces"] as const;
export const monitoringSignalSchema = z.enum(MONITORING_SIGNAL_VALUES);
export type MonitoringSignal = z.infer<typeof monitoringSignalSchema>;

/** Datadog's sites, as its OTLP intake names them. */
export const DATADOG_SITE_VALUES = [
  "ap1.datadoghq.com",
  "ap2.datadoghq.com",
  "datadoghq.com",
  "us3.datadoghq.com",
  "us5.datadoghq.com",
  "datadoghq.eu",
] as const;

/** Langfuse Cloud's regions and the host each is served from. */
export const LANGFUSE_REGION_HOSTS = {
  jp: "jp.cloud.langfuse.com",
  us: "us.cloud.langfuse.com",
  eu: "cloud.langfuse.com",
} as const;
export const LANGFUSE_REGION_VALUES = ["jp", "us", "eu"] as const;

/**
 * Where monitoring data may go: which signals each takes, how it counts,
 * which fields say where, and what its credential is. The one table the
 * console's form, the API and the sender read.
 *
 * `metrics` is how the receiver counts a counter. Datadog answers a
 * cumulative one with a success and drops it; Langfuse does so with any
 * metric, so it is offered none.
 */
export const MONITORING_DESTINATIONS = {
  grafana_cloud: {
    signals: ["logs", "metrics", "traces"],
    metrics: "cumulative",
    fields: ["endpoint", "instance_id"],
    credential: "api_token",
  },
  datadog: {
    signals: ["logs", "metrics", "traces"],
    metrics: "delta",
    fields: ["site"],
    credential: "api_key",
  },
  langfuse: {
    signals: ["traces"],
    metrics: null,
    fields: ["region", "project_id"],
    credential: "secret_key",
  },
  custom: {
    signals: ["logs", "metrics", "traces"],
    metrics: "cumulative",
    fields: ["endpoint"],
    credential: "auth_header",
  },
} as const satisfies Record<
  string,
  {
    signals: readonly MonitoringSignal[];
    metrics: "cumulative" | "delta" | null;
    fields: readonly string[];
    credential: string;
  }
>;
export type MonitoringDestination = keyof typeof MONITORING_DESTINATIONS;

/** `endpoint` and `id` check what is typed; an answer only repeats it. */
export const monitoringTargetOf = (endpoint: z.ZodString, id: z.ZodString) =>
  z.discriminatedUnion("destination", [
    z.strictObject({
      destination: z.literal("grafana_cloud"),
      endpoint,
      instance_id: id,
    }),
    z.strictObject({
      destination: z.literal("datadog"),
      site: z.enum(DATADOG_SITE_VALUES),
    }),
    z.strictObject({
      destination: z.literal("langfuse"),
      region: z.enum(LANGFUSE_REGION_VALUES),
      project_id: id,
    }),
    z.strictObject({ destination: z.literal("custom"), endpoint }),
  ]);
const monitoringTargetSchema = monitoringTargetOf(z.string(), z.string());
export type MonitoringTarget = z.infer<typeof monitoringTargetSchema>;

/**
 * Why data did not go, in Werft's words alone: what the receiver wrote may
 * repeat what it was sent, so nobody is shown it. Every cause is here, and
 * the console has a sentence for each.
 */
export const MONITORING_FAILURE_VALUES = [
  /** 401 or 403. */
  "credential_refused",
  /** 404 or 405: the address is not an OTLP receiver's. */
  "not_found",
  /** 413. */
  "too_large",
  /** 429. */
  "too_many_requests",
  /** Any 3xx: nothing is sent to where it points. */
  "redirected",
  /** Any other 4xx. */
  "request_refused",
  /** 5xx. */
  "receiver_error",
  /** A 2xx that says some records were not taken. */
  "records_refused",
  "unreachable",
  "timed_out",
  /** A cloud metadata or link-local address, loopback, or Werft's own. */
  "address_not_allowed",
  /** `http://` at a public address. */
  "https_required",
  /** A public address with no authorization header. */
  "credential_required",
  /** Werft cannot tell its own addresses yet, so it sends to none. */
  "addresses_pending",
  /** The stored key does not open under this server's master key. */
  "credential_unreadable",
] as const;
export const monitoringFailureReasonSchema = z.enum(MONITORING_FAILURE_VALUES);
export type MonitoringFailureReason = z.infer<
  typeof monitoringFailureReasonSchema
>;

const failureSchema = z.strictObject({
  reason: monitoringFailureReasonSchema,
  /** The HTTP status, where there was an answer. */
  status: z.number().int().nullable(),
});
export type MonitoringFailure = z.infer<typeof failureSchema>;

export const monitoringSignalStateSchema = z.strictObject({
  signal: monitoringSignalSchema,
  /** Null while none was sent. Having nothing to send is no failure. */
  last_sent_at: timestampSchema.nullable(),
  /** The latest try's failure; null once one goes through. */
  failure: failureSchema.extend({ at: timestampSchema }).nullable(),
});

export const monitoringConnectionSchema = z.strictObject({
  target: monitoringTargetSchema,
  /** Whether a credential is stored; never which. */
  has_credential: z.boolean(),
  state: z.enum(["connected", "partly_failing", "failing"]),
  /** The latest of the signals'. */
  last_sent_at: timestampSchema.nullable(),
  signals: z.array(monitoringSignalStateSchema).min(1),
  /** Carried over from the server's environment, and sends traces alone. */
  from_environment: z.boolean(),
  /** The words of conversations and code go too. Never the server's own. */
  include_content: z.boolean(),
  updated_at: timestampSchema,
  /** What a change of it sends back. Absent from a release before it. */
  revision: z.number().int().positive().optional(),
});
export type MonitoringConnection = z.infer<typeof monitoringConnectionSchema>;

export const monitoringResponseSchema = z.strictObject({
  connection: monitoringConnectionSchema.nullable(),
  /** The engines whose own data can be sent, each through its connection. */
  engines: z.array(
    z.strictObject({
      engine: runtimeKindSchema,
      /** The name its maker gives it. */
      name: z.string(),
      /** The signals its maker calls a beta. */
      beta_signals: z.array(monitoringSignalSchema),
      connection: monitoringConnectionSchema.nullable(),
    }),
  ),
});
export type MonitoringResponse = z.infer<typeof monitoringResponseSchema>;

const testResultSchema = z.strictObject({
  signal: monitoringSignalSchema,
  failure: failureSchema.nullable(),
});
export type MonitoringTestResult = z.infer<typeof testResultSchema>;

/**
 * `failed`: at least one signal did not go through, and nothing was stored.
 * `refused`: nothing was sent, as the field cannot be used as it is.
 */
export const connectMonitoringResponseSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    outcome: z.literal("connected"),
    connection: monitoringConnectionSchema,
  }),
  z.strictObject({
    outcome: z.literal("failed"),
    results: z.array(testResultSchema).min(1),
  }),
  z.strictObject({
    outcome: z.literal("refused"),
    field: z.enum(["endpoint", "credential"]),
    reason: monitoringFailureReasonSchema,
  }),
]);
export type ConnectMonitoringResponse = z.infer<
  typeof connectMonitoringResponseSchema
>;

/** A test of the connection as it is stored; it changes nothing but its state. */
export const testMonitoringResponseSchema = z.strictObject({
  results: z.array(testResultSchema).min(1),
  connection: monitoringConnectionSchema,
});
export type TestMonitoringResponse = z.infer<
  typeof testMonitoringResponseSchema
>;
