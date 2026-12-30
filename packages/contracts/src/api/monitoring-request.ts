import { z } from "zod";
import { runtimeKindSchema } from "../shared/runtime-kind.ts";
import {
  MONITORING_DESTINATIONS,
  MONITORING_SIGNAL_VALUES,
  type MonitoringDestination,
  type MonitoringSignal,
  type MonitoringTarget,
  monitoringSignalSchema,
  monitoringTargetOf,
} from "./monitoring.ts";

// Apart from monitoring.ts, whose response schemas the console downloads.

export const MONITORING_DESTINATION_VALUES = Object.keys(
  MONITORING_DESTINATIONS,
) as [MonitoringDestination, ...MonitoringDestination[]];

/** An OTLP base address: the signal's own path is put after it. */
const endpointSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine((value) => {
    const url = URL.canParse(value) ? new URL(value) : null;
    return (
      url !== null &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === "" &&
      !/[?#]/.test(value)
    );
  }, "must be an http or https address without credentials, query or fragment")
  .overwrite((value) => value.replace(/\/+$/, ""));

/** An id that goes into a header beside the credential. */
const idSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[\x21-\x39\x3b-\x7e]+$/, "must be printable ASCII without a colon");

const MONITORING_CREDENTIAL_MAX_LENGTH = 4096;

const connectionFields = {
  target: monitoringTargetOf(endpointSchema, idSchema),
  signals: z
    .array(monitoringSignalSchema)
    .min(1)
    .max(MONITORING_SIGNAL_VALUES.length)
    .refine((all) => new Set(all).size === all.length, "must not repeat"),
  /**
   * The API token, API key, secret key or authorization header. Left out,
   * the stored one is kept while the target it was stored for is; with
   * another target it is asked for again, except that a `custom` one on
   * the internal network then has none. null takes the stored one off.
   */
  credential: z
    .string()
    .trim()
    .min(1)
    .max(MONITORING_CREDENTIAL_MAX_LENGTH)
    .regex(/^[\x20-\x7e]+$/, "must be printable ASCII")
    .nullable()
    .optional(),
  expected_revision: z.number().int().positive().optional().meta({
    description:
      "The connection's `revision` as it was read when the change began; left out when there was no connection. 409 when it is not the one there is.",
  }),
};

function takenSignals(
  {
    target,
    signals,
  }: { target: MonitoringTarget; signals: readonly MonitoringSignal[] },
  context: z.RefinementCtx,
) {
  const taken: readonly string[] =
    MONITORING_DESTINATIONS[target.destination].signals;
  for (const signal of signals) {
    if (taken.includes(signal)) continue;
    context.addIssue({
      code: "custom",
      path: ["signals"],
      message: `${target.destination} does not take ${signal}`,
    });
  }
}

export const connectMonitoringRequestSchema = z
  .object(connectionFields)
  .strict()
  .superRefine(takenSignals);
export type ConnectMonitoringRequest = z.infer<
  typeof connectMonitoringRequestSchema
>;

export const connectEngineMonitoringRequestSchema = z
  .object({
    ...connectionFields,
    /**
     * Send the text of prompts and answers, commands, code and tool results
     * too. Registered secret values are masked. Off when left out.
     */
    include_content: z.boolean().default(false),
  })
  .strict()
  .superRefine(takenSignals);
export type ConnectEngineMonitoringRequest = z.infer<
  typeof connectEngineMonitoringRequestSchema
>;

export const monitoringEngineParamsSchema = z.strictObject({
  engine: runtimeKindSchema,
});
