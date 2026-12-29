import { expect, test } from "bun:test";
import type { SseEvent } from "@werft-ai/contracts";
import { callerFor } from "../access-control/policy.ts";
import { releasesNamedIn, withoutHiddenReleases } from "./event-agent-refs.ts";
import { sessionReads } from "./session-reads.ts";

const event = (name: string, data: unknown): SseEvent =>
  ({ event: name, data: { data } }) as unknown as SseEvent;
const moved = (from: unknown, to: unknown) =>
  event("system", {
    subtype: "agent_settings_changed",
    from,
    to,
    from_model: "a",
    to_model: "b",
  });

// Keep an agent's releases out of the stream, stored events included, for who
// is not told of the agent.
test("a session's events are read without them", async () => {
  const asked: unknown[] = [];
  const reads = sessionReads(
    {
      authorization: {
        authorize: async () => ({ outcome: "allow", reason_code: "role" }),
      },
      reader: {
        readEvents: async () => ({ items: [moved("r1", "r2")], more: false }),
        hiddenAgentRefs: async (_: string, __: unknown, refs: unknown) => {
          asked.push(refs);
          return { agentIds: new Set(), releaseIds: new Set(["r1", "r2"]) };
        },
      },
    } as never,
    {} as never,
  );
  const caller = callerFor(
    { kind: "api_key", id: "k", ownerId: "w", scopes: [] } as never,
    { kind: "api" },
    "request",
  );
  const page = await reads.readEvents(caller, "s", {} as never);
  expect(page.items).toEqual([moved(null, null)]);
  expect(asked).toEqual([
    { agentIds: [], releaseIds: ["r1", "r2"], sessionId: null },
  ]);
});

test("a release change loses the releases that are hidden and keeps its models", () => {
  const other = event("system", {
    subtype: "worker_image_replaced",
    from: "r1",
    to: "r2",
  });
  expect(releasesNamedIn([moved("r1", "r2"), other])).toEqual(["r1", "r2"]);
  expect(withoutHiddenReleases(moved("r1", "r2"), new Set(["r1"]))).toEqual(
    moved(null, "r2"),
  );
  expect(withoutHiddenReleases(other, new Set(["r1", "r2"]))).toBe(other);
});
