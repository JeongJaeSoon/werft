// The three signals as plain data, on their way to a monitoring tool. No SDK
// import: what builds or queues them does not load one.

export const OTLP_SIGNALS = ["logs", "metrics", "traces"] as const;
export type OtlpSignal = (typeof OTLP_SIGNALS)[number];

export type OtlpAttributeValue =
  | string
  | number
  | boolean
  | readonly OtlpAttributeValue[]
  | { readonly [key: string]: OtlpAttributeValue };
export type OtlpAttributes = Readonly<Record<string, OtlpAttributeValue>>;

/** Who sent it: `service.name` and the rest that is the process's own. */
export type OtlpResource = Readonly<Record<string, string>>;

export interface OtlpLog {
  readonly resource: OtlpResource;
  readonly atMs: number;
  /** OTLP's number and Werft's own word for the level. */
  readonly severity: { readonly number: number; readonly text: string };
  readonly body: string;
  readonly eventName?: string;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly attributes: OtlpAttributes;
}

export interface OtlpHistogram {
  /** Upper bounds, ascending; one count more than bounds, the last above all. */
  readonly bounds: readonly number[];
  readonly counts: readonly number[];
  readonly sum: number;
  readonly count: number;
}

export interface OtlpPoint<T> {
  readonly attributes: Readonly<Record<string, string>>;
  readonly startMs: number;
  readonly atMs: number;
  readonly value: T;
}

/**
 * How a counter and a histogram are told: `cumulative`, the total since
 * `startMs`, or `delta`, what was added since then. A gauge is neither.
 */
export type OtlpTemporality = "cumulative" | "delta";

export type OtlpMetric = {
  readonly name: string;
  readonly unit: string;
  readonly description: string;
} & (
  | { readonly kind: "gauge"; readonly points: readonly OtlpPoint<number>[] }
  | {
      readonly kind: "sum";
      readonly temporality: OtlpTemporality;
      readonly points: readonly OtlpPoint<number>[];
    }
  | {
      readonly kind: "histogram";
      readonly temporality: OtlpTemporality;
      readonly points: readonly OtlpPoint<OtlpHistogram>[];
    }
);
