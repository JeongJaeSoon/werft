import { describe, expect, test } from "bun:test";
import type { UploadsPurge } from "../checkpoints/index.ts";
import type {
  SessionPurge,
  SessionPurgeClaim,
  SessionPurgeRows,
} from "./ports/session-purge.ts";
import { purgeDeletedSessions } from "./session-purge.ts";

const ROWS: SessionPurgeRows = {
  events: 7,
  turns: 2,
  checkpoints: 3,
  other: 5,
};
const claimOf = (sessionId: string, takenOver = false): SessionPurgeClaim => ({
  sessionId,
  takenOver,
});

/** A purge that records its calls; `refuse` makes the named step throw. */
function recorded(
  claimed: SessionPurgeClaim[],
  options: {
    refuse?: { step: "rows" | "finish"; sessionId: string };
    endedElsewhere?: string;
    waiting?: number;
    /** Purged sessions not marked as gone over to their end. */
    earlier?: string[];
  } = {},
) {
  const calls: string[] = [];
  const finished: unknown[] = [];
  const refused = (step: string, sessionId: string) =>
    options.refuse?.step === step && options.refuse.sessionId === sessionId;
  const batches = [claimed];
  const steps: SessionPurge = {
    async claim() {
      calls.push("claim");
      return { claimed: batches.shift() ?? [], waiting: options.waiting ?? 0 };
    },
    purgedBefore: async () => options.earlier ?? [],
    async cleared(sessionId) {
      calls.push(`cleared ${sessionId}`);
    },
    async rows(sessionId) {
      calls.push(`rows ${sessionId}`);
      if (refused("rows", sessionId)) throw new Error("rows refused");
      return ROWS;
    },
    async finish(claim, done) {
      calls.push(`finish ${claim.sessionId}`);
      if (refused("finish", claim.sessionId)) throw new Error("finish refused");
      finished.push({ sessionId: claim.sessionId, ...done });
      return claim.sessionId !== options.endedElsewhere;
    },
  };
  return { calls, finished, steps };
}

function store(calls: string[], refuse?: string) {
  return {
    async purgeSession(sessionId: string) {
      calls.push(`objects ${sessionId}`);
      if (sessionId === refuse) throw new Error("objects refused");
      return { archiveObjects: 1, objects: 4 };
    },
    async purgeUploads(options: UploadsPurge) {
      if (options.dryRun || !options.deletedOnly) throw new Error("not asked");
      if (refuse === "uploads") throw new Error("uploads refused");
      return 5;
    },
  };
}

describe("a run of the purge", () => {
  test("takes each claimed session's objects, then its rows, then ends it", async () => {
    const { calls, finished, steps } = recorded(
      [claimOf("a"), claimOf("b", true)],
      { waiting: 3 },
    );

    const run = await purgeDeletedSessions({ objects: store(calls), steps });

    expect(calls).toEqual([
      "claim",
      "objects a",
      "rows a",
      "finish a",
      "objects b",
      "rows b",
      "finish b",
      "claim",
    ]);
    expect(finished).toEqual([
      {
        sessionId: "a",
        rows: ROWS,
        objects: { archiveObjects: 1, objects: 4, objectsLeft: 0 },
      },
      {
        sessionId: "b",
        rows: ROWS,
        objects: { archiveObjects: 1, objects: 4, objectsLeft: 0 },
      },
    ]);
    expect(run).toEqual({
      purged: 2,
      takenOver: 1,
      waiting: 3,
      failed: 0,
      events: 14,
      turns: 4,
      checkpoints: 6,
      otherRows: 10,
      objects: 8,
      archiveObjects: 2,
      objectsNotCounted: 0,
      uploads: 5,
      earlier: 0,
      earlierRows: 0,
      earlierObjects: 0,
    });
  });

  test("uploads that could not be deleted fail the run, for the next to delete them", async () => {
    const { calls, steps } = recorded([claimOf("a")]);
    const heard: string[] = [];
    const run = await purgeDeletedSessions({
      objects: store(calls, "uploads"),
      onFailure: (error) => heard.push(String(error)),
      steps,
    });
    expect(heard).toEqual(["Error: uploads refused"]);
    expect(run).toMatchObject({ purged: 1, failed: 1, uploads: 0 });
  });

  test("a session whose objects could not be deleted keeps every row, and the next session is purged", async () => {
    const { calls, steps } = recorded([claimOf("a"), claimOf("b")]);
    const heard: string[] = [];

    const run = await purgeDeletedSessions({
      objects: store(calls, "a"),
      onFailure: (error) => heard.push(String(error)),
      steps,
    });

    expect(calls).toEqual([
      "claim",
      "objects a",
      "objects b",
      "rows b",
      "finish b",
      "claim",
    ]);
    expect(heard).toEqual(["Error: objects refused"]);
    expect(run).toMatchObject({ purged: 1, failed: 1, objects: 4, events: 7 });
  });

  test.each([
    ["rows", ["claim", "objects a", "rows a"]],
    ["finish", ["claim", "objects a", "rows a", "finish a"]],
  ] as const)(
    "a session whose %s failed is counted failed, not purged",
    async (step, expected) => {
      const { calls, steps } = recorded([claimOf("a")], {
        refuse: { step, sessionId: "a" },
      });

      const run = await purgeDeletedSessions({ objects: store(calls), steps });

      expect(calls).toEqual([...expected, "claim"]);
      expect(run).toMatchObject({ purged: 0, failed: 1, events: 0 });
    },
  );

  test.each([
    ["no object store", () => null],
    [
      "a store that holds nothing",
      (calls: string[]) => ({
        async purgeSession(sessionId: string) {
          calls.push(`objects ${sessionId}`);
          return null;
        },
        purgeUploads: async () => 0,
      }),
    ],
  ] as const)(
    "with %s the rows still go, and the end says the objects were not counted",
    async (_name, objects) => {
      const { calls, finished, steps } = recorded([claimOf("a")]);

      const run = await purgeDeletedSessions({
        objects: objects(calls),
        steps,
      });

      expect(calls.filter((call) => !call.startsWith("objects"))).toEqual([
        "claim",
        "rows a",
        "finish a",
        "claim",
      ]);
      expect(finished).toEqual([
        {
          sessionId: "a",
          rows: ROWS,
          objects: {
            archiveObjects: 0,
            objects: 0,
            objectsLeft: "not_counted",
          },
        },
      ]);
      expect(run).toMatchObject({
        purged: 1,
        objects: 0,
        objectsNotCounted: 1,
      });
    },
  );

  test("takes batch after batch until none is ready", async () => {
    const { calls, steps } = recorded([]);
    const batches = [[claimOf("a")], [claimOf("b")]];
    const run = await purgeDeletedSessions({
      objects: store(calls),
      steps: {
        ...steps,
        claim: async () => ({ claimed: batches.shift() ?? [], waiting: 0 }),
      },
    });
    expect(run).toMatchObject({ purged: 2, failed: 0 });
  });

  test("a purged session not marked as gone over to its end is gone over once, objects first, and one that fails is left for the next run", async () => {
    const { calls, steps } = recorded([], { earlier: ["a", "b"] });
    const run = await purgeDeletedSessions({
      objects: store(calls, "a"),
      steps,
    });
    expect(calls).toEqual([
      "claim",
      "objects a",
      "objects b",
      "rows b",
      "cleared b",
    ]);
    expect(run).toMatchObject({
      purged: 0,
      failed: 1,
      earlier: 1,
      earlierRows: 17,
      earlierObjects: 5,
    });
  });

  test("a session another run ended first is counted by neither", async () => {
    const { calls, steps } = recorded([claimOf("a", true)], {
      endedElsewhere: "a",
    });

    const run = await purgeDeletedSessions({ objects: store(calls), steps });

    expect(run).toMatchObject({
      purged: 0,
      takenOver: 0,
      failed: 0,
      events: 0,
    });
  });

  test("a claim that failed for a session is counted and heard", async () => {
    const heard: unknown[] = [];
    const steps: SessionPurge = {
      async claim(onFailure) {
        onFailure?.(new Error("lock not available"));
        return { claimed: [], waiting: 0 };
      },
      rows: async () => ROWS,
      finish: async () => true,
      purgedBefore: async () => [],
      cleared: async () => {},
    };

    const run = await purgeDeletedSessions({
      objects: null,
      onFailure: (error) => heard.push(error),
      steps,
    });

    expect(run).toMatchObject({ purged: 0, failed: 1 });
    expect(heard).toEqual([new Error("lock not available")]);
  });
});
