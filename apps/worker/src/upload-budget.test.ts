import { describe, expect, test } from "bun:test";
import { withinUploadBudget } from "./upload-budget.ts";

/** Runs the items, each until the test lets it end, and records what overlapped. */
function recorder() {
  let held = 0;
  let running = 0;
  const peaks = { bytes: 0, count: 0 };
  const started: number[] = [];
  const task = async (bytes: number) => {
    started.push(bytes);
    held += bytes;
    running += 1;
    peaks.bytes = Math.max(peaks.bytes, held);
    peaks.count = Math.max(peaks.count, running);
    await Bun.sleep(1);
    held -= bytes;
    running -= 1;
  };
  return { peaks, started, task };
}

describe("withinUploadBudget", () => {
  test("never holds more bytes at once than the budget, and starts every item in order", async () => {
    const items = [200, 200, 200, 256, 256, 88, 10, 10, 10];
    const { peaks, started, task } = recorder();

    await withinUploadBudget(items, { count: 8, bytes: 256 }, (n) => n, task);

    expect(started).toEqual(items);
    expect(peaks.bytes).toBe(256);
  });

  test("runs an item larger than the budget alone", async () => {
    const { peaks, started, task } = recorder();

    await withinUploadBudget(
      [5, 300, 5],
      { count: 8, bytes: 256 },
      (n) => n,
      task,
    );

    expect(started).toEqual([5, 300, 5]);
    expect(peaks.bytes).toBe(300);
    expect(peaks.count).toBe(1);
  });

  test("gives an item's bytes back when it ends, so the next starts beside one still running", async () => {
    const release = new Map<number, () => void>();
    const events: string[] = [];
    const done = withinUploadBudget(
      [50, 40, 50],
      { count: 8, bytes: 100 },
      (n) => n,
      (n) =>
        new Promise<void>((resolve) => {
          events.push(`start ${n}`);
          release.set(n, () => {
            events.push(`end ${n}`);
            resolve();
          });
        }),
    );
    await Bun.sleep(1);
    expect(events).toEqual(["start 50", "start 40"]);

    release.get(50)?.();
    await Bun.sleep(1);
    // 40 still holds its bytes; the 50 it ended made room for the next.
    expect(events).toEqual(["start 50", "start 40", "end 50", "start 50"]);

    release.get(40)?.();
    release.get(50)?.();
    await done;
  });

  test("keeps to the count when the bytes would allow more", async () => {
    const { peaks, task } = recorder();

    await withinUploadBudget(
      Array.from({ length: 20 }, () => 1),
      { count: 8, bytes: 256 },
      (n) => n,
      task,
    );

    expect(peaks.count).toBe(8);
  });

  test("starts nothing after a failure and throws it once the started ones settle", async () => {
    const started: number[] = [];
    let settled = 0;
    const failing = withinUploadBudget(
      [1, 2, 3, 4],
      { count: 2, bytes: 256 },
      (n) => n,
      async (n) => {
        started.push(n);
        if (n === 1) throw new Error("refused");
        await Bun.sleep(5);
        settled += 1;
      },
    );

    await expect(failing).rejects.toThrow("refused");
    expect(started).toEqual([1, 2]);
    expect(settled).toBe(1);
  });

  test("an empty list is done at once", async () => {
    await withinUploadBudget(
      [],
      { count: 8, bytes: 256 },
      () => 0,
      async () => {
        throw new Error("never run");
      },
    );
  });
});
