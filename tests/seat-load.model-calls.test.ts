import { expect, test } from "bun:test";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { modelCallReport, NO_DATA } from "../scripts/seat-load/model-calls.ts";

test("an install with no model calls reads 값 없음 in every section", async () => {
  const client = await migratedPGlite();
  try {
    const report = await modelCallReport(
      async (text, params) => ({
        rows: (await client.query<Record<string, unknown>>(text, params)).rows,
      }),
      24,
    );
    const empty = { status: "no_data", note: NO_DATA } as const;
    expect(report).toEqual({
      hours: 24,
      resumed_cache_read: empty,
      judgment_calls: empty,
      message_to_judgment: empty,
    });
  } finally {
    await client.close();
  }
});
