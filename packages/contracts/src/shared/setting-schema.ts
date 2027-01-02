import { z } from "zod";
import type { NumberValue } from "./setting-kind.ts";
import { CHECKED_VALUES as VALUES } from "./setting-value-checked.ts";

// The server's check of a setting, made from what setting-value.ts says of
// it, so a range is written once.

type SchemaOf<V> = V extends { kind: "switch" }
  ? z.ZodBoolean
  : V extends { kind: "choice"; values: infer C extends readonly string[] }
    ? z.ZodEnum<{ [K in C[number]]: K }>
    : V extends { kind: "number"; empty: true }
      ? z.ZodNullable<z.ZodType<NumberOf<V>, NumberOf<V>>>
      : V extends { kind: "number" }
        ? z.ZodType<NumberOf<V>, NumberOf<V>>
        : never;

type NumberOf<V> = V extends { only: infer N extends readonly number[] }
  ? N[number]
  : number;

/** A number as the setting takes it; empty is the caller's to add. */
function numberSchema({
  min,
  max,
  aboveMin,
  zero,
  fraction,
  only,
}: NumberValue): z.ZodType<number, number> {
  if (only) return z.literal([...only]);
  const whole = fraction ? z.number() : z.number().int();
  // 0 beside a range that starts at 1 is a range that starts at 0.
  const joins = zero === true && min === 1;
  const from = aboveMin ? whole.gt(min) : whole.min(joins ? 0 : min);
  const range = max === Number.POSITIVE_INFINITY ? from : from.max(max);
  return zero && !joins ? z.union([z.literal(0), range]) : range;
}

/** The schema of a switch, a choice or a number, by its value's definition. */
export function valueSchema<V>(value: V): SchemaOf<V>;
export function valueSchema(
  value:
    | NumberValue
    | { kind: "switch" }
    | { kind: "choice"; values: readonly string[] },
): z.ZodType {
  switch (value.kind) {
    case "switch":
      return z.boolean();
    case "choice":
      return z.enum(value.values);
    case "number":
      return value.empty ? numberSchema(value).nullable() : numberSchema(value);
  }
}

type Checked = {
  [K in keyof typeof VALUES]: [SchemaOf<(typeof VALUES)[K]>] extends [never]
    ? never
    : K;
}[keyof typeof VALUES];

/** The same, by the setting's id. */
export const settingSchema = <K extends Checked>(
  id: K,
): SchemaOf<(typeof VALUES)[K]> => valueSchema(VALUES[id]);
