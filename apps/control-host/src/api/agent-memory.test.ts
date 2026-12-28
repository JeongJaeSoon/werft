import { expect, mock, test } from "bun:test";
import type { Database } from "@werft-ai/db";
import type { SessionPlaceReaders } from "@werft-ai/platform";
import { startAgentMemory } from "./agent-memory";

test("a start deletes what is left of deleted agents' memory without waiting for it, and sorts the rest though that failed", async () => {
  const log = { info: mock(() => {}), warn: mock(() => {}) };
  const purge = Promise.withResolvers<number>();
  const sorted = Promise.withResolvers<void>();
  const purgeMemoryOfDeletedAgents = mock(() => purge.promise);
  const db = {} as Database;
  startAgentMemory(db, "disabled", {} as SessionPlaceReaders, log, {
    purgeMemoryOfDeletedAgents,
    sortAgentMemory: async () => {
      sorted.resolve();
      return { sorted: 0, left: 0 };
    },
  });
  // It has returned with the deletion still under way.
  expect(purgeMemoryOfDeletedAgents).toHaveBeenCalledWith(db, "disabled");
  purge.reject(new Error("boom"));
  await sorted.promise;
  expect(log.warn).toHaveBeenCalledTimes(1);
});
