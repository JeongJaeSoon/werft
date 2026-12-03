import { describe, expect, test } from "bun:test";
import { readGate } from "./checkpoint-support.ts";

describe("readGate", () => {
  test("keeps the bytes read at once within its limit, and runs a larger read alone", async () => {
    const read = readGate(100);
    let now = 0;
    let most = 0;
    const order: string[] = [];
    const item = (name: string, bytes: number) =>
      read(bytes, async () => {
        now += bytes;
        most = Math.max(most, now);
        order.push(`start ${name}`);
        await Bun.sleep(5);
        now -= bytes;
        order.push(`end ${name}`);
      });

    await Promise.all([
      item("a", 40),
      item("b", 40),
      item("big", 256),
      item("c", 40),
    ]);

    expect(most).toBe(256);
    // The big one waited for the two before it and ran with nothing beside it.
    const big = order.indexOf("start big");
    expect(order.slice(0, big)).toEqual(
      expect.arrayContaining(["end a", "end b"]),
    );
    expect(order[big + 1]).toBe("end big");
  });
});
