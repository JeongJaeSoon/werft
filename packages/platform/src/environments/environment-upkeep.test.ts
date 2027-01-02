import { expect, test } from "bun:test";
import { createEnvironmentUpkeep } from "./environment-upkeep.ts";
import { environmentObjectKey } from "./objects.ts";
import type { EnvironmentPlanStore } from "./ports/environment-stores.ts";

const USED = "0190c2a4-6f1e-4b7a-9c3d-2f5e8a1b4c6d";
const LOST = "0190c2a4-6f1e-4b7a-9c3d-2f5e8a1b4c6e";
const GONE = "0190c2a4-6f1e-4b7a-9c3d-2f5e8a1b4c6f";
const CHECKPOINT = "sessions/0190c2a4/checkpoint.tar.zst";

function cleaning(of: { forgotten?: number[]; held?: string[] } = {}) {
  const forgotten = of.forgotten ?? [];
  let stored = [USED, LOST, GONE].map((id) => ({
    key: environmentObjectKey(id),
  }));
  stored.push({ key: CHECKPOINT });
  const seen = {
    lists: 0,
    at: 0,
    removed: 0,
    lost: [] as unknown[],
    held: of.held ?? [],
  };
  const upkeep = createEnvironmentUpkeep({
    plans: {
      forget: async () => forgotten.shift() ?? 0,
      standing: async () => new Set([USED]),
      lost: async (...told: unknown[]) => void seen.lost.push(told),
    } as unknown as EnvironmentPlanStore,
    open: async () => null,
    fetchedFiles: async () => null,
    files: {
      async list() {
        seen.lists += 1;
        return stored;
      },
      async remove(one) {
        seen.removed += 1;
        if (seen.held.some((id) => one.key.includes(id))) {
          throw new Error("the store does not delete it");
        }
        stored = stored.filter((each) => each !== one);
      },
    },
    logger: { warn() {} },
    now: () => seen.at,
  });
  return {
    seen,
    left: () =>
      stored.flatMap(({ key }) =>
        key === CHECKPOINT ? [] : key.split("/")[1],
      ),
    checkpoint: () => stored.some(({ key }) => key === CHECKPOINT),
    /** A pass each minute from `from` until `to`. */
    async passes(from: number, to: number) {
      for (seen.at = from; seen.at < to; seen.at += MINUTE) {
        await upkeep.clean();
      }
    },
  };
}
const MINUTE = 60_000;

test("one whose every unverified file the list now has is prepared again, and no other", async () => {
  const file = (name: string) => `https://files.example.com/${name}`;
  const asked: unknown[] = [];
  const waiting = (repositoryId: string, ...names: string[]) => ({
    workspaceId: "ws",
    repositoryId,
    urls: names.map(file),
  });
  const upkeep = createEnvironmentUpkeep({
    plans: {
      unverified: async () => [
        waiting("all", "a", "b?v=1"),
        waiting("some", "a", "c"),
        waiting("withdrawn", "d"),
        waiting("other-query", "b?v=2"),
      ],
      ask: async (key: { repositoryId: string }) =>
        void asked.push(key.repositoryId),
    } as unknown as EnvironmentPlanStore,
    open: async () => null,
    fetchedFiles: async () => ({
      generated_at: "2027-01-02T00:00:00Z",
      files: new Map([
        [file("a"), { state: "listed", sha256: "a".repeat(64) }],
        [file("b?v=1"), { state: "listed", sha256: "b".repeat(64) }],
        [file("d"), { state: "withdrawn" }],
      ]),
    }),
    files: { list: async () => [], remove: async () => {} },
    logger: { warn() {} },
  });
  await upkeep.askListed();
  expect(asked).toEqual(["all"]);
});

test("the first pass deletes what the database has lost count of, and nothing that is no preparation's", async () => {
  const { passes, left, checkpoint } = cleaning();
  await passes(0, MINUTE);
  expect(left()).toEqual([USED]);
  expect(checkpoint()).toBe(true);
});

test("files are looked through once a preparation went, and each hour", async () => {
  const { seen, passes } = cleaning({ forgotten: [0, 0, 1, 0] });
  await passes(0, 2 * MINUTE);
  expect(seen.lists).toBe(1);
  await passes(2 * MINUTE, 4 * MINUTE);
  expect(seen.lists).toBe(2);
  await passes(61 * MINUTE, 63 * MINUTE);
  expect(seen.lists).toBe(3);
});

test("one file that cannot be deleted keeps no other, nor has all of them looked through again", async () => {
  const { seen, passes, left } = cleaning({ held: [LOST] });
  await passes(0, MINUTE);
  expect(left()).toEqual([USED, LOST]);
  await passes(MINUTE, 180 * MINUTE);
  expect(seen.lists).toBe(3);
  // Two at each look, and then the one some times more.
  expect(seen.removed).toBeLessThan(25);
});

test("one that could not be deleted once is at the next pass, however it was found", async () => {
  const { seen, passes, left } = cleaning({
    forgotten: [0, 0, 1],
    held: [USED, LOST, GONE],
  });
  await passes(0, 3 * MINUTE);
  expect(left()).toHaveLength(3);
  seen.held = [];
  await passes(3 * MINUTE, 4 * MINUTE);
  expect(left()).toEqual([USED]);
  expect(seen.lists).toBe(2);
});

test("the store is told which files are there, for those that are not", async () => {
  const { seen, passes } = cleaning();
  await passes(7_200_000, 7_200_001);
  expect(seen.lost).toEqual([[[USED, LOST, GONE], new Date(3_600_000)]]);
});
