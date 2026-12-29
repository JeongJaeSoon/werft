import { expect } from "bun:test";
import type { Database } from "../queries.ts";
import { checkStorageCounter } from "../sessions/storage-counter-check.ts";

/** The bytes the turns hold, which the stored counter has to equal already. */
export async function countedBytes(db: Database): Promise<number> {
  const check = await checkStorageCounter(db, { timeoutMs: 10_000 });
  if (check.outcome !== "checked") throw new Error(check.outcome);
  expect(check.counterBytes).toBe(check.actualBytes);
  return check.actualBytes;
}
