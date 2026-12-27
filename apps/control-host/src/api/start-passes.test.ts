import { describe, expect, mock, test } from "bun:test";
import type { Database } from "@werft-ai/db";
import { runStartPasses } from "./start-passes";

const db = {} as Database;

function logger() {
  return { info: mock(() => {}), warn: mock(() => {}) };
}

describe("runStartPasses", () => {
  test("every start runs the summary-link move, the 1-hour cache write fill and the ending of deleted agents' later work and of others' password sessions on the database", () => {
    const moveSummaryLinks = mock(async (_db: Database) => 0);
    const fillCacheHourWrites = mock(async (_db: Database) => 0);
    const endLaterWorkOfDeletedAgents = mock(async (_db: Database) => 0);
    const endOthersPasswordSessions = mock(async (_db: Database) => 0);
    runStartPasses(db, logger(), {
      moveSummaryLinks,
      fillCacheHourWrites,
      endLaterWorkOfDeletedAgents,
      endOthersPasswordSessions,
    });
    expect(moveSummaryLinks).toHaveBeenCalledWith(db);
    expect(fillCacheHourWrites).toHaveBeenCalledWith(db);
    expect(endLaterWorkOfDeletedAgents).toHaveBeenCalledWith(db);
    expect(endOthersPasswordSessions).toHaveBeenCalledWith(db);
  });

  test("a pass that filled rows is logged with its count, and a pass that failed warns without stopping the others", async () => {
    const log = logger();
    runStartPasses(db, log, {
      moveSummaryLinks: async () => {
        throw new Error("boom");
      },
      fillCacheHourWrites: async () => 7,
      endLaterWorkOfDeletedAgents: async () => 2,
      endOthersPasswordSessions: async () => 3,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log.info).toHaveBeenCalledWith("1-hour cache writes filled", {
      pairs: 7,
    });
    expect(log.info).toHaveBeenCalledWith(
      "Routines and reminders of deleted agents ended",
      { agents: 2 },
    );
    expect(log.info).toHaveBeenCalledWith(
      "Password sessions ended while passwords are closed",
      { sessions: 3 },
    );
    expect(log.warn).toHaveBeenCalledTimes(1);
  });
});
