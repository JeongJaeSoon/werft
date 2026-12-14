import { expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import {
  type CheckpointCollectorDependencies,
  sessionObjectPrefix,
} from "@werft-ai/platform";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";

import { runCheckpointGc } from "./checkpoint-gc.ts";

function logger() {
  const lines: Array<{ fields?: unknown; message: string }> = [];
  return Object.assign(
    createLogger({
      sinks: [
        {
          write({ fields, message }) {
            lines.push({ fields, message });
          },
        },
      ],
    }),
    { lines },
  );
}

const s3 = {
  AWS_ACCESS_KEY_ID: "id",
  AWS_REGION: "ap-northeast-1",
  AWS_SECRET_ACCESS_KEY: "secret",
  S3_BUCKET: "claude-sessions",
};

test.each([
  [{ CHECKPOINT_OBJECT_STORE: "disabled" }, "CHECKPOINT_OBJECT_STORE=disabled"],
  [
    { ...s3, CHECKPOINT_OBJECT_PROTECTION: "unversioned" },
    "CHECKPOINT_OBJECT_PROTECTION=unversioned holds nothing and pins no versions",
  ],
])(
  "a deployment with nothing held exits 0 without touching a store: %p",
  async (environment, reason) => {
    const log = logger();
    let connected = false;

    const code = await runCheckpointGc({
      connect: async () => {
        connected = true;
        throw new Error("must not connect");
      },
      environment,
      logger: log,
    });

    expect(code).toBe(0);
    expect(connected).toBe(false);
    expect(log.lines).toEqual([
      { message: "Checkpoint GC skipped", fields: { reason } },
    ]);
  },
);

test("a pass deletes what a failed fork's copy left, the held versions too, and counts it", async () => {
  const log = logger();
  const objects = createMemoryCheckpointObjectStore({ versioned: true });
  const forkId = "5f0c1d3e-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
  const key = `${sessionObjectPrefix(forkId)}checkpoints/0000000001/fork/left`;
  const put = await objects.putImmutable(key, new TextEncoder().encode("x"));
  if (put.outcome !== "created" || put.version === undefined) {
    throw new Error("the store wrote no version");
  }
  await objects.hold?.(key, put.version);
  const cleaned: string[] = [];

  const code = await runCheckpointGc({
    connect: async () => ({
      close: async () => {},
      collector: objects,
      forks: {
        failedUncleaned: async () => (cleaned.length === 0 ? [forkId] : []),
        markCleaned: async (id) => {
          cleaned.push(id);
        },
      },
      objects,
      // No session to collect: only the list is read.
      store: {
        listSessionIds: async () => [],
      } as unknown as CheckpointCollectorDependencies["store"],
    }),
    environment: {
      ...s3,
      CHECKPOINT_OBJECT_PROTECTION: "locked",
      DATABASE_URL: "postgresql://unused.invalid/none",
    },
    logger: log,
  });

  expect(code).toBe(0);
  expect(cleaned).toEqual([forkId]);
  expect(await objects.listVersions(sessionObjectPrefix(forkId))).toEqual([]);
  expect(log.lines).toEqual([
    {
      message: "Checkpoint GC completed",
      fields: {
        dry_run: false,
        failed: 0,
        failed_fork_objects: 1,
        failed_forks: 1,
        purged: 0,
        sessions: 0,
        settled: 0,
      },
    },
  ]);
});

test("refuses a dry-run flag it cannot read rather than deleting", async () => {
  await expect(
    runCheckpointGc({
      environment: { ...s3, CHECKPOINT_GC_DRY_RUN: "yes" },
      logger: logger(),
    }),
  ).rejects.toThrow("CHECKPOINT_GC_DRY_RUN must be true, false, 1, or 0");
});
