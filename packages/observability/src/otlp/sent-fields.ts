// What of a log line's fields and error leaves the installation. The line on
// stdout holds more: a field goes out only when it is named here, and only
// with a value of the shape its kind has. The public docs list the same names
// (data-locations, "sent-logs"), and a test holds the two together.
import type { LogError } from "@werft-ai/system/log-record";
import type { OtlpAttributes, OtlpAttributeValue } from "./signals.ts";

/**
 * The fields that are text. A number, `true` or `false` goes under any name,
 * and so do an id under `…_id` or `…_ids` and a time under `…_at`. Never one
 * that can hold what a worker, a person or an outside service wrote.
 */
export const SENT_TEXT_FIELDS = {
  /** A word this code chose. */
  word: [
    "action",
    "backend",
    "binding_kind",
    "call_kind",
    "channel_kind",
    "decision",
    "error_name",
    "event_kind",
    "handling",
    "key_kind",
    "kind",
    "metric",
    "mode",
    "operation",
    "outcome",
    "pause_reason",
    "previous_state",
    "provider_ref",
    "purpose",
    "reason_code",
    "retry_outcome",
    "run_reason",
    "setting",
    "signal",
    "start_outcome",
    "state",
    "status",
    "termination_reason",
    "turn_outcome",
    "waited_on",
  ],
  /** A route as it is registered, never the address that was asked for. */
  route: ["route_template"],
  host: ["host", "to_host"],
  repository: ["repository_id"],
} as const;

/** A name or a number: no space in it, so no sentence, and not much of a line of code. */
export const WORD = /^[A-Za-z0-9_.:-]{1,80}$/;

const SHAPES = {
  word: WORD,
  route: /^[A-Za-z0-9_/:*{}.-]{1,200}$/,
  // A name or an address, with or without its port: no path, query or user.
  host: /^[[\]A-Za-z0-9.:-]{1,259}$/,
  repository: /^[\w.-]{1,100}(?:\/[\w.-]{1,100})?$/,
} as const satisfies Record<keyof typeof SENT_TEXT_FIELDS, RegExp>;

const NAMED: ReadonlyMap<string, RegExp> = new Map(
  (Object.keys(SHAPES) as (keyof typeof SHAPES)[]).flatMap((kind) =>
    SENT_TEXT_FIELDS[kind].map((name) => [name, SHAPES[kind]] as const),
  ),
);

// A UUID, another service's id (Slack's, GitHub's) or a digest: no name.
const ID =
  /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{12,64}|[A-Z0-9]{1,64})$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;

const shapeOf = (name: string): RegExp | undefined =>
  NAMED.get(name) ??
  (/_ids?$/.test(name) ? ID : name.endsWith("_at") ? TIME : undefined);

function sentValue(
  value: unknown,
  shape: RegExp | undefined,
): OtlpAttributeValue | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number")
    return Number.isFinite(value) ? value : undefined;
  if (typeof value === "bigint") return String(value);
  if (shape === undefined) return undefined;
  if (typeof value === "string") return shape.test(value) ? value : undefined;
  if (value instanceof Date) return sentValue(value.toJSON(), shape);
  if (!Array.isArray(value)) return undefined;
  const sent = value
    .map((one) => sentValue(one, shape))
    .filter((one) => typeof one === "string" || typeof one === "number");
  return sent.length === 0 ? undefined : sent;
}

/** `fields` as they go out, each under `werft.`. */
export const sentFields = (
  fields: Readonly<Record<string, unknown>>,
): OtlpAttributes =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([name, value]) => {
      const sent = /^[a-z][a-z0-9_]{0,63}$/.test(name)
        ? sentValue(value, shapeOf(name))
        : undefined;
      return sent === undefined ? [] : [[`werft.${name}`, sent]];
    }),
  );

/** `value` when it is a word, and nothing when it says more. */
export const wordOf = (value: string | undefined): string | undefined =>
  value !== undefined && WORD.test(value) ? value : undefined;

/**
 * An error by its names alone. Its text, and that of the errors under it, may
 * quote what a command, an engine or another service wrote.
 */
export function sentError(error: LogError): OtlpAttributes {
  const kind = wordOf(error.kind) ?? "Error";
  const causes = (error.causes ?? [])
    .map(({ code, kind: under, source_code: theirs }) =>
      Object.fromEntries(
        Object.entries({
          code: wordOf(code),
          kind: wordOf(under),
          source_code: wordOf(theirs),
        }).flatMap(([name, held]) =>
          held === undefined ? [] : [[name, held]],
        ),
      ),
    )
    .filter((cause) => Object.keys(cause).length > 0);
  const named: Record<string, OtlpAttributeValue | undefined> = {
    "error.type": wordOf(error.code) ?? kind,
    "exception.type": kind,
    "werft.error.type": wordOf(error.type),
    "werft.error.category": wordOf(error.category),
    "werft.error.retryable":
      typeof error.retryable === "boolean" ? error.retryable : undefined,
    "werft.error.source": wordOf(error.source),
    "werft.error.source_code": wordOf(error.source_code),
    "werft.error.causes": causes.length === 0 ? undefined : causes,
  };
  return Object.fromEntries(
    Object.entries(named).flatMap(([name, held]) =>
      held === undefined ? [] : [[name, held]],
    ),
  );
}
