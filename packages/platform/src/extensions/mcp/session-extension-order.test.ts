import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sessionExtensionBytes } from "@werft-ai/contracts";
import {
  orderSessionExtensions,
  type SessionExtensionCandidate,
  whyNoSessionCarries,
} from "./session-extension-order.ts";

const BUDGET = 2 * 1024 * 1024;

/** A candidate whose snapshot entry costs exactly `bytes` with its comma. */
function costing(
  name: string,
  bytes: number,
  more: Partial<SessionExtensionCandidate> = {},
): SessionExtensionCandidate {
  const id = randomUUID();
  const bare = { id, name, url: "https://mcp.example.com/mcp", tools: [] };
  // `"x"` in the tools array: the name plus two quotes; the comma is costed.
  const pad = bytes - 1 - sessionExtensionBytes(bare) - 2;
  if (pad < 1) throw new Error(`${bytes} is too small`);
  const entry = { ...bare, tools: ["x".repeat(pad)] };
  return {
    entry,
    agentLevel: false,
    lastCalledAt: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    toolsIncomplete: null,
    ...more,
  };
}

describe("orderSessionExtensions", () => {
  test("servers that together come to exactly what a session carries all ride", () => {
    const a = costing("a", BUDGET / 2);
    const b = costing("b", BUDGET / 2);
    const ride = orderSessionExtensions([a, b]);
    expect(ride.carried.map((entry) => entry.name)).toEqual(["a", "b"]);
    expect(ride.leftOut).toEqual([]);
  });

  test("one byte more leaves the last in order out whole, with every tool it had", () => {
    const a = costing("a", BUDGET / 2);
    const b = costing("b", BUDGET / 2 + 1, {
      createdAt: new Date("2026-12-02T00:00:00.000Z"),
    });
    const ride = orderSessionExtensions([a, b]);
    expect(ride.carried.map((entry) => entry.name)).toEqual(["a"]);
    expect(ride.leftOut).toEqual([
      { id: b.entry.id, name: "b", tools: 1, reason: "session_full" },
    ]);
  });

  test("the agent's own ride first, then the ones it called last, then the oldest", () => {
    const half = BUDGET / 2;
    const oldest = costing("oldest", half, {
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const called = costing("called", half, {
      lastCalledAt: new Date("2026-12-08T00:00:00.000Z"),
    });
    const own = costing("own", half, {
      agentLevel: true,
      createdAt: new Date("2026-12-05T00:00:00.000Z"),
    });
    const ride = orderSessionExtensions([oldest, called, own]);
    expect(ride.carried.map((entry) => entry.name)).toEqual(["called", "own"]);
    expect(ride.leftOut.map((server) => server.name)).toEqual(["oldest"]);
    // With no call read, the oldest goes ahead of a newer one.
    const uncalled = orderSessionExtensions([
      oldest,
      { ...called, lastCalledAt: null },
      own,
    ]);
    expect(uncalled.carried.map((entry) => entry.name)).toEqual([
      "oldest",
      "own",
    ]);
    expect(uncalled.leftOut.map((server) => server.name)).toEqual(["called"]);
  });

  test("of two called servers the later call rides first, whichever was registered first", () => {
    const half = BUDGET / 2;
    const own = costing("own", half, { agentLevel: true });
    const earlier = costing("earlier", half, {
      lastCalledAt: new Date("2026-12-01T00:00:00.000Z"),
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const later = costing("later", half, {
      lastCalledAt: new Date("2026-12-08T00:00:00.000Z"),
      createdAt: new Date("2026-06-01T00:00:00.000Z"),
    });
    const ride = orderSessionExtensions([earlier, later, own]);
    expect(ride.carried.map((entry) => entry.name)).toEqual(["later", "own"]);
    expect(ride.leftOut.map((server) => server.name)).toEqual(["earlier"]);
  });

  test("servers one byte under what a session carries all ride", () => {
    const a = costing("a", BUDGET / 2);
    const b = costing("b", BUDGET / 2 - 1);
    expect(orderSessionExtensions([a, b]).leftOut).toEqual([]);
  });

  test("once one is left out every one after it is too, even a smaller one", () => {
    const big = costing("big", BUDGET - 300, {
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const next = costing("next", 400, {
      createdAt: new Date("2026-02-01T00:00:00.000Z"),
    });
    // Fits in the 300 bytes left, yet rides after a server that did not.
    const small = costing("small", 250, {
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    });
    const ride = orderSessionExtensions([big, next, small]);
    expect(ride.carried.map((entry) => entry.name)).toEqual(["big"]);
    expect(ride.leftOut.map((server) => [server.name, server.reason])).toEqual([
      ["next", "session_full"],
      ["small", "session_full"],
    ]);
  });

  test("a server no session could carry is left out on its own and takes nothing", () => {
    const alone = costing("alone", BUDGET + 1, { agentLevel: true });
    const cut = costing("cut", 300, { toolsIncomplete: "too_large" });
    const slow = costing("slow", 300, {
      toolsIncomplete: "unfinished",
      createdAt: new Date("2026-12-02T00:00:00.000Z"),
    });
    const rest = costing("rest", BUDGET);
    const ride = orderSessionExtensions([alone, cut, slow, rest]);
    expect(ride.carried.map((entry) => entry.name)).toEqual(["rest"]);
    expect(ride.leftOut.map((server) => [server.name, server.reason])).toEqual([
      ["alone", "server_too_large"],
      ["cut", "server_too_large"],
      ["slow", "tools_unfinished"],
    ]);
  });

  test("no server rides with some of its tools: each carried entry is the candidate's own", () => {
    const candidates = Array.from({ length: 40 }, (_, n) =>
      costing(`s${n}`, 80_000 + n * 1_000, {
        createdAt: new Date(Date.UTC(2026, 0, 1 + n)),
      }),
    );
    const ride = orderSessionExtensions(candidates);
    expect(ride.leftOut.length).toBeGreaterThan(0);
    for (const entry of ride.carried) {
      expect(entry).toBe(
        candidates.find((candidate) => candidate.entry.id === entry.id)
          ?.entry as typeof entry,
      );
    }
    const named = new Set([
      ...ride.carried.map((entry) => entry.id),
      ...ride.leftOut.map((server) => server.id),
    ]);
    expect(named.size).toBe(40);
    for (const server of ride.leftOut) {
      expect(server.tools).toBe(1);
    }
  });
});

describe("whyNoSessionCarries", () => {
  test("at what a session carries it fits; one byte past it, or a list read short, it does not", () => {
    expect(whyNoSessionCarries(costing("s", BUDGET))).toBe(null);
    expect(whyNoSessionCarries(costing("s", BUDGET + 1))).toBe(
      "server_too_large",
    );
    expect(
      whyNoSessionCarries(costing("s", 300, { toolsIncomplete: "too_large" })),
    ).toBe("server_too_large");
    expect(
      whyNoSessionCarries(costing("s", 300, { toolsIncomplete: "unfinished" })),
    ).toBe("tools_unfinished");
  });
});
