import type { z } from "zod";
import type { SmallCallAnswerSchema } from "../catalog/index.ts";

/**
 * A model's answer asked for as one JSON object, or null for one that holds no
 * object of `shape`. Words or a code fence around the object cost the answer
 * nothing: it is read from its first brace to its last.
 */
export function readJsonAnswer<T>(text: string, shape: z.ZodType<T>): T | null {
  const value =
    parsed(text) ??
    parsed(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  const read = shape.safeParse(value);
  return read.success ? read.data : null;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export const NULLABLE_STRING = { type: ["string", "null"] } as const;

export const nullableOneOf = (values: readonly string[]) => ({
  anyOf: [{ type: "string", enum: [...values] }, { type: "null" }],
});

/**
 * An object with every one of `properties` and no other, as a provider's
 * structured outputs take one.
 */
export const answerObject = (
  properties: Readonly<Record<string, unknown>>,
): SmallCallAnswerSchema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
