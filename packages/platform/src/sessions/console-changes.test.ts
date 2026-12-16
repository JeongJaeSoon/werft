import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Caller } from "../access-control/index.ts";
import { createConsoleChanges } from "./console-changes.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";

const callerOf = (ownerId: string, userId: string) =>
  ({
    ownerId,
    subject: { kind: "user", id: userId },
    actor: { userId, apiKeyId: null, agentId: null },
  }) as unknown as Caller;

describe("the console's changes", () => {
  test("judge each viewer once, with its private channels, and tell another owner's caller nothing", async () => {
    const [ann, bob] = [randomUUID(), randomUUID()];
    const asked: SessionViewer[][] = [];
    const changes = createConsoleChanges({
      authorization: {
        privateChannelsOf: async (subject) => ({
          conversationIds: [
            `channel-of-${(subject as unknown as { id: string }).id}`,
          ],
          pending: false,
        }),
      },
      reader: {
        ownersOf: async () => ["ws"],
        changesFor: async (_ownerId, sessionIds, viewers) => {
          asked.push([...viewers]);
          return viewers.map((viewer) =>
            sessionIds.map((id) => ({
              session_id: id,
              status: "running" as const,
              open_request_ids: [viewer.userId ?? ""],
            })),
          );
        },
      },
    });
    const session = randomUUID();
    const told = await changes.changesFor(
      "ws",
      [session],
      [
        callerOf("ws", ann),
        callerOf("ws", bob),
        callerOf("ws", ann),
        callerOf("other", ann),
      ],
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]?.map((viewer) => viewer.userId)).toEqual([ann, bob]);
    expect(asked[0]?.[0]?.privateChannels).toEqual([`channel-of-${ann}`]);
    expect(told.map((list) => list[0]?.open_request_ids[0])).toEqual([
      ann,
      bob,
      ann,
      undefined,
    ]);
  });

  test("nothing to read asks nothing", async () => {
    const changes = createConsoleChanges({
      authorization: {},
      reader: {
        ownersOf: async () => {
          throw new Error("not reached");
        },
        changesFor: async () => {
          throw new Error("not reached");
        },
      },
    });
    expect(await changes.ownersOf([])).toEqual([]);
    expect(
      await changes.changesFor("ws", [], [callerOf("ws", randomUUID())]),
    ).toEqual([[]]);
  });
});
