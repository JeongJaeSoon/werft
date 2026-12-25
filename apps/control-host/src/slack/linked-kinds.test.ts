import { expect, test } from "bun:test";
import type { LinkedSurfaceAccount } from "@werft-ai/platform";
import type { SlackLinkedKinds } from "../wiring/chat-slack.ts";
import {
  LINKED_KIND_PAUSE_MS,
  LINKED_KIND_SPACING_MS,
  linkedKindFillState,
  slackLinkedKindFill,
} from "./linked-kinds.ts";

type Answer = Awaited<ReturnType<SlackLinkedKinds["ask"]>>;

const account = (
  slackUserId: string,
  teamId = "T0A",
): LinkedSurfaceAccount => ({
  workspaceId: "ws",
  teamId,
  slackUserId,
  kind: null,
  installs: [{ installationId: "i", agentId: "a" }],
  ask: true,
});

function world(
  lists: LinkedSurfaceAccount[][],
  answer: (slackUserId: string) => Answer | Error = () => "member",
) {
  const clock = { now: 1_000_000 };
  const state = linkedKindFillState();
  const asked: string[] = [];
  const warned: unknown[] = [];
  let reads = 0;
  return {
    asked,
    warned,
    reads: () => reads,
    async passAfter(ms: number) {
      clock.now += ms;
      await slackLinkedKindFill({
        accounts: {
          due: async () => {
            reads += 1;
            return [...(lists.shift() ?? [])];
          },
        },
        kinds: {
          ask: async ({ slackUserId }) => {
            asked.push(slackUserId);
            const said = answer(slackUserId);
            if (said instanceof Error) throw said;
            return said;
          },
        },
        logger: { warn: (...line) => void warned.push(line) },
        state,
        now: () => clock.now,
      });
    },
  };
}

test("the first pass asks, then one account a spacing, and the list is read again only a pause after its last", async () => {
  const w = world([[account("U1"), account("U2")], [account("U3")]]);
  await w.passAfter(0);
  expect(w.asked).toEqual(["U1"]);
  await w.passAfter(LINKED_KIND_SPACING_MS - 1);
  expect(w.asked).toEqual(["U1"]);
  await w.passAfter(1);
  expect(w.asked).toEqual(["U1", "U2"]);
  await w.passAfter(LINKED_KIND_PAUSE_MS - 1);
  expect(w.reads()).toBe(1);
  await w.passAfter(1);
  expect(w.asked).toEqual(["U1", "U2", "U3"]);
});

test("one Slack cannot tell of now pauses the pass, and the others still get their turn", async () => {
  const w = world([[account("U1"), account("U2")]], (id) =>
    id === "U1" ? "unconfirmed" : "member",
  );
  await w.passAfter(0);
  await w.passAfter(LINKED_KIND_PAUSE_MS - 1);
  expect(w.asked).toEqual(["U1"]);
  await w.passAfter(1);
  expect(w.asked).toEqual(["U1", "U2"]);
});

test("a team whose tokens are refused is left until the list is read again, and another team's is not", async () => {
  const w = world(
    [[account("U1"), account("U2"), account("U3", "T0B")]],
    (id) => (id === "U1" ? "unreadable" : "member"),
  );
  await w.passAfter(0);
  await w.passAfter(LINKED_KIND_SPACING_MS);
  expect(w.asked).toEqual(["U1", "U3"]);
});

test("a failure is logged and leaves the pass going", async () => {
  const w = world([[account("U1")]], () => new Error("store down"));
  await w.passAfter(0);
  expect(w.warned).toHaveLength(1);
});
