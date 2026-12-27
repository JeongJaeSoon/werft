import { expect, test } from "bun:test";
import {
  createSessionToolsGate,
  type SessionToolsPlace,
} from "./session-tools-gate.ts";

const SESSION = { sessionId: "session-1" };

/** A gate over places a test moves, with what Slack was asked. */
function world(
  places: Record<string, SessionToolsPlace>,
  answer: (sessionId: string) => Promise<void> = async () => undefined,
) {
  const asked: unknown[] = [];
  const gate = createSessionToolsGate({
    placeOf: async (of) =>
      places[(of as { sessionId: string }).sessionId] as SessionToolsPlace,
    observePlace: {
      observe: async (of, input) => {
        asked.push({ ...of, ...input });
        await answer((of as { sessionId: string }).sessionId);
      },
    },
    waitMs: 30,
  });
  return { gate, asked, places };
}

test("each place opens or shuts connected tools with a reason of its own", async () => {
  for (const [place, answer] of [
    ["open", { refused: null, shared: false }],
    ["shared", { refused: null, shared: true }],
    ["workspace_off", { refused: "shared_tools_workspace_off" }],
    ["channel_off", { refused: "shared_tools_channel_off" }],
    ["unconfirmed", { refused: "shared_tools_unconfirmed" }],
    ["stale", { refused: "shared_tools_unconfirmed" }],
  ] as const) {
    const { gate, asked } = world({ "session-1": place });
    expect([place, await gate(SESSION)]).toEqual([place, answer]);
    expect(asked).toHaveLength(
      place === "unconfirmed" || place === "stale" ? 1 : 0,
    );
  }
});

test("Slack is asked once for the calls of a session that wait together, again for the next old word, and for each session apart", async () => {
  const at = world(
    { "session-1": "stale", "session-2": "stale" },
    async (sessionId) => {
      await Bun.sleep(5);
      at.places[sessionId] = sessionId === "session-1" ? "open" : "channel_off";
    },
  );
  expect(
    await Promise.all([
      at.gate(SESSION),
      at.gate(SESSION),
      at.gate({ sessionId: "session-2" }),
    ]),
  ).toEqual([
    { refused: null, shared: false },
    { refused: null, shared: false },
    { refused: "shared_tools_channel_off" },
  ]);
  expect(at.asked).toEqual([
    { sessionId: "session-1", asked: [], staleOnly: true },
    { sessionId: "session-2", asked: [], staleOnly: true },
  ]);
  at.places["session-1"] = "stale";
  await at.gate(SESSION);
  expect(at.asked).toHaveLength(3);
});

test("a Slack that fails or does not answer in time leaves the tools off", async () => {
  for (const answer of [
    () => new Promise<void>(() => undefined),
    async () => {
      throw new Error("Slack is down");
    },
  ]) {
    const { gate } = world({ "session-1": "stale" }, answer);
    expect(await gate(SESSION)).toEqual({
      refused: "shared_tools_unconfirmed",
    });
  }
});
