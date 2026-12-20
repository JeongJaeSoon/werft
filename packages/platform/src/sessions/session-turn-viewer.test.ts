import { describe, expect, test } from "bun:test";
import { testCaller } from "@werft-ai/testkit/callers";
import { createAuthorizationPolicy } from "../access-control/policy.ts";
import { createSessionService } from "./session-service.ts";
import { viewerOf } from "./session-viewer.ts";

const unreachable = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("the store must not be reached");
    },
  },
) as never;

// The reader decides what a turn shows its reader (the routine's name, for
// one who may see the agent) from the viewer it is handed.
function serviceReading() {
  const viewers: unknown[] = [];
  const reader = new Proxy(
    {},
    {
      get: (_target, name) =>
        name === "getSession"
          ? async () => ({ id: "s" })
          : async (...args: unknown[]) => {
              viewers.push(args[3]);
              return name === "listTurns"
                ? { items: [], next_cursor: null }
                : { id: "t" };
            },
    },
  ) as never;
  const service = createSessionService({
    place: { observe: async () => {} },
    authorization: createAuthorizationPolicy(),
    inputs: unreachable,
    controls: unreachable,
    reader,
    catalog: unreachable,
    releases: unreachable,
    limits: unreachable,
  });
  return { service, viewers };
}

describe("a turn read names its reader to the store", () => {
  const caller = testCaller("owner-a");

  test("a list of turns is read as the caller", async () => {
    const { service, viewers } = serviceReading();
    await service.listTurns(caller, "s", { limit: 10 });
    expect(viewers).toEqual([viewerOf(caller)]);
  });

  test("one turn is read as the caller", async () => {
    const { service, viewers } = serviceReading();
    await service.getTurn(caller, "s", "t");
    expect(viewers).toEqual([viewerOf(caller)]);
  });
});
