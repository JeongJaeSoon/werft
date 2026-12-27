import { describe, expect, test } from "bun:test";
import { endedRuntimes } from "./conversation-runtime-liveness.ts";

const NOW = new Date("2026-12-27T09:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

/** A runtime by its name, in minutes before now. */
const runtime = (
  id: string,
  at: { enrolled: number; asked?: number; ended?: number },
  revokeReason: string | null = null,
  enrolledVia: string | null = "socket",
) => ({
  id,
  enrolledVia,
  createdAt: ago(at.enrolled),
  reportedAt: at.asked === undefined ? null : ago(at.asked),
  revokedAt: at.ended === undefined ? null : ago(at.ended),
  revokeReason,
});
const ended = (
  runtimes: ReturnType<typeof runtime>[],
  held = new Map<string, number>(),
) => [...endedRuntimes(runtimes, held, NOW)].sort();

describe("the runtimes that ended as they should have", () => {
  test("one that said it left, or whose seat enrolled again, has ended", () => {
    expect(
      ended([
        runtime("a", { enrolled: 60, asked: 31, ended: 30 }, "left"),
        runtime("b", { enrolled: 60, asked: 31, ended: 30 }, "reenrolled"),
      ]),
    ).toEqual(["a", "b"]);
  });

  test("one that left with a turn still held has not", () => {
    expect(
      ended(
        [runtime("a", { enrolled: 60, asked: 31, ended: 30 }, "left")],
        new Map([["a", 1]]),
      ),
    ).toEqual([]);
  });

  test("ones killed at every upgrade have ended, each succeeded by the next", () => {
    expect(
      ended([
        runtime("a", { enrolled: 300, asked: 200 }),
        runtime("b", { enrolled: 199, asked: 100 }),
        runtime("c", { enrolled: 99, asked: 0 }),
      ]),
    ).toEqual(["a", "b"]);
  });

  test("the last one killed with nothing in its place has not", () => {
    expect(
      ended([
        runtime("a", { enrolled: 300, asked: 200 }),
        runtime("b", { enrolled: 199, asked: 100 }),
      ]),
    ).toEqual(["a"]);
  });

  test("of two servers, the one that hangs is missing while the other is replaced", () => {
    for (const reason of ["left", "operator"]) {
      expect(
        ended([
          runtime("hung", { enrolled: 300, asked: 100 }),
          runtime("old", { enrolled: 300, asked: 61, ended: 60 }, reason),
          runtime("new", { enrolled: 59, asked: 0 }),
        ]),
      ).not.toContain("hung");
    }
  });

  test("one that hung after the other started is not succeeded by it", () => {
    expect(
      ended([
        runtime("hung", { enrolled: 300, asked: 10 }),
        runtime("other", { enrolled: 299, asked: 0 }),
      ]),
    ).toEqual([]);
  });

  test("what an operator took back, a copy, and an environment's token stay", () => {
    expect(
      ended([
        runtime("cut", { enrolled: 300, asked: 201, ended: 200 }, "operator"),
        runtime("copy", { enrolled: 300, asked: 201, ended: 200 }, "misuse"),
        runtime("env", { enrolled: 300, asked: 200 }, null, null),
        runtime("new", { enrolled: 10, asked: 0 }),
      ]),
    ).toEqual([]);
  });
});
