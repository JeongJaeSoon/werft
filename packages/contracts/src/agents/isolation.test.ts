import { describe, expect, test } from "bun:test";
import {
  ISOLATION_DEVIATION_VALUES,
  isolationDeviationSchema,
  SECURITY_LEVEL_VALUES,
  securityLevelSchema,
  WORKER_RUNTIME_VALUES,
  workerRuntimeSchema,
} from "./isolation.ts";

const NOT_VALUES = [
  "HIGHEST",
  "Standard",
  " highest",
  "highest ",
  "",
  undefined,
  null,
  "maximum",
  0,
  true,
  [],
  {},
] as const;

const schemas = [
  ["securityLevelSchema", securityLevelSchema, SECURITY_LEVEL_VALUES],
  ["workerRuntimeSchema", workerRuntimeSchema, WORKER_RUNTIME_VALUES],
  [
    "isolationDeviationSchema",
    isolationDeviationSchema,
    ISOLATION_DEVIATION_VALUES,
  ],
] as const;

describe("isolation vocabulary", () => {
  for (const [name, schema, values] of schemas) {
    test(`${name} accepts exactly its values`, () => {
      for (const value of values) {
        expect(schema.safeParse(value)).toEqual({ success: true, data: value });
      }
    });

    test(`${name} rejects anything else instead of defaulting`, () => {
      for (const value of NOT_VALUES) {
        if ((values as readonly unknown[]).includes(value)) continue;
        expect(schema.safeParse(value).success).toBe(false);
      }
    });
  }

  test("values keep their order, weakest first", () => {
    expect([...SECURITY_LEVEL_VALUES]).toEqual([
      "reduced",
      "standard",
      "highest",
    ]);
    expect([...WORKER_RUNTIME_VALUES]).toEqual([
      "default",
      "standard",
      "highest",
    ]);
    expect([...ISOLATION_DEVIATION_VALUES]).toEqual([
      "standard_unavailable",
      "highest_unavailable",
    ]);
  });
});
