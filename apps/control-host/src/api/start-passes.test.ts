import { describe, expect, mock, test } from "bun:test";
import type { Database } from "@werft-ai/db";
import { runStartPasses } from "./start-passes";

const db = {} as Database;

function logger() {
  return { info: mock(() => {}), warn: mock(() => {}) };
}

describe("runStartPasses", () => {
  test("every start runs the 1-hour cache write fill, the ending of deleted agents' later work and of others' password sessions, the move of old web texts and the keeping of repository numbers on the database", () => {
    const keepRepositoryNumbers = mock(async (_db: Database) => 0);
    const fillCacheHourWrites = mock(async (_db: Database) => 0);
    const endLaterWorkOfDeletedAgents = mock(async (_db: Database) => 0);
    const endOthersPasswordSessions = mock(async (_db: Database) => 0);
    const moveWebInputTexts = mock(async (_db: Database) => 0);
    runStartPasses(db, logger(), {
      fillCacheHourWrites,
      endLaterWorkOfDeletedAgents,
      endOthersPasswordSessions,
      moveWebInputTexts,
      keepRepositoryNumbers,
    });
    expect(keepRepositoryNumbers).toHaveBeenCalledWith(db);
    expect(moveWebInputTexts).toHaveBeenCalledWith(db);
    expect(fillCacheHourWrites).toHaveBeenCalledWith(db);
    expect(endLaterWorkOfDeletedAgents).toHaveBeenCalledWith(db);
    expect(endOthersPasswordSessions).toHaveBeenCalledWith(db);
  });

  test("a pass that filled rows is logged with its count, and a pass that failed warns without stopping the others", async () => {
    const log = logger();
    runStartPasses(db, log, {
      fillCacheHourWrites: async () => {
        throw new Error("boom");
      },
      endLaterWorkOfDeletedAgents: async () => 2,
      endOthersPasswordSessions: async () => 3,
      moveWebInputTexts: async () => 4,
      keepRepositoryNumbers: async () => 5,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(log.info).toHaveBeenCalledWith(
      "Routines and reminders of deleted agents ended",
      { agents: 2 },
    );
    expect(log.info).toHaveBeenCalledWith(
      "Password sessions ended while passwords are closed",
      { sessions: 3 },
    );
    expect(log.info).toHaveBeenCalledWith(
      "Texts of old web messages moved to their turns",
      { inputs: 4 },
    );
    expect(log.info).toHaveBeenCalledWith(
      "GitHub's numbers of repositories kept",
      { repositories: 5 },
    );
    expect(log.warn).toHaveBeenCalledTimes(1);
  });
});
