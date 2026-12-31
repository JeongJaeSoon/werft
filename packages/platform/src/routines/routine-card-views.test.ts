import { describe, expect, test } from "bun:test";
import type { RoutineLocalTime, RoutineTimeZone } from "@werft-ai/contracts";
import { type CheckedForWorkspace, checkedWith } from "@werft-ai/system";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { callerFor, NOT_FOUND } from "../access-control/index.ts";
import type { RoutineCard } from "./ports/routine-card-store.ts";
import { createRoutineCardViews } from "./routine-card-views.ts";

// Whoever reads a session or a conversation in the console lists and presses
// the cards asked for there; to anyone else they are cards there are not.

const workspaceId = crypto.randomUUID();
const topicId = crypto.randomUUID();
const sessionId = crypto.randomUUID();
const caller = callerFor(
  userPrincipal(crypto.randomUUID(), workspaceId, "member"),
  { kind: "web" },
  crypto.randomUUID(),
);
const words = {
  name: "Morning notes",
  instructions: "Read the channel.",
  schedule: { kind: "daily" as const, time: "09:00" as RoutineLocalTime },
  timeZone: "Asia/Seoul" as RoutineTimeZone,
};

const rig = (
  over: {
    place?: RoutineCard["place"];
    unreadable?: unknown;
    channel?: string | null;
    refused?: unknown;
    closed?: boolean;
    guest?: boolean;
    instructions?: string;
    checked?: CheckedForWorkspace;
  } = {},
) => {
  const card: RoutineCard = {
    id: crypto.randomUUID(),
    workspaceId,
    agentId: crypto.randomUUID(),
    act: "change",
    routineId: crypto.randomUUID(),
    place: over.place ?? { topicId, turnId: crypto.randomUUID() },
    version: 1,
    state: "open",
    before: {
      ...words,
      instructions: over.instructions ?? words.instructions,
    },
    revision: 1,
    changes: { name: "Evening notes" },
    target: null,
    channelId: "C0PLANS",
    threadTs: null,
    closedToGuests: over.closed ?? false,
    decidedByUserId: null,
    decidedAt: null,
  };
  const pressed: string[] = [];
  const views = createRoutineCardViews({
    cards: {
      find: async (workspace, id) =>
        workspace === workspaceId && id === card.id ? card : null,
      listOf: async () => [card],
      turnsOf: async () => new Map([[card.id, "turn-1"]]),
    },
    press: async (_caller, id) => {
      pressed.push(id);
      if (over.refused) throw over.refused;
      return { outcome: "done", card };
    },
    readable: async () => {
      if (over.unreadable) throw over.unreadable;
    },
    ...(over.checked && { checked: over.checked }),
    isGuest: async () => over.guest ?? false,
    channelNamed: async () =>
      over.channel === null ? null : { name: over.channel ?? "plans" },
  });
  return { card, pressed, views };
};
const inSession = { sessionId, turnSequence: 1 };

describe("[보안] a place the caller may not read", () => {
  test("has no cards: a conversation's list is empty, as one with none, and a session is not found", async () => {
    const talk = rig({ unreadable: NOT_FOUND() });
    expect(await talk.views.list(caller, { topic_id: topicId })).toEqual({
      items: [],
    });
    const session = rig({ place: inSession, unreadable: NOT_FOUND() });
    await expect(
      session.views.list(caller, { session_id: sessionId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test.each([
    ["conversation", undefined],
    ["session", inSession],
  ] as const)("a %s's card is not pressed", async (_name, place) => {
    const { card, pressed, views } = rig({
      ...(place && { place }),
      unreadable: NOT_FOUND(),
    });
    await expect(views.press(caller, card.id, 1)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(pressed).toEqual([]);
  });

  test("that could not be read just now is not said to have none", async () => {
    const down = new Error("down");
    await expect(
      rig({ unreadable: down }).views.list(caller, { topic_id: topicId }),
    ).rejects.toBe(down);
  });
});

test("[보안] a card shows what an agent wrote with what the workspace's rules find hidden, as it is listed and as it is pressed", async () => {
  const asked: unknown[] = [];
  const rules = companyRules({
    name: "고객 번호",
    regex: /customer-\d+/g,
    blocksPush: false,
  });
  const { card, views } = rig({
    instructions: "Read about customer-42.",
    checked: (owner, run) => {
      asked.push(owner);
      return checkedWith({ rules }, run);
    },
  });
  const hidden = "Read about [Hidden value: 고객 번호].";
  const shown = {
    before: { name: words.name, instructions: hidden },
    after: { name: "Evening notes", instructions: hidden },
  };
  const { items } = await views.list(caller, { topic_id: topicId });
  expect(items).toMatchObject([shown]);
  expect((await views.press(caller, card.id, 1)).card).toMatchObject(shown);
  expect(asked).toEqual([{ workspaceId }, { workspaceId }]);
});

test("[보안] a card of a routine no guest is to know of is neither listed for a guest nor pressed by one", async () => {
  const seen = async (over: { closed: boolean; guest: boolean }) => {
    const { card, pressed, views } = rig(over);
    const { items } = await views.list(caller, { topic_id: topicId });
    const press = await views
      .press(caller, card.id, 1)
      .then(({ outcome }) => outcome)
      .catch((error: { code: string }) => error.code);
    return [items.length, press, pressed.length];
  };
  expect(await seen({ closed: true, guest: true })).toEqual([
    0,
    "NOT_FOUND",
    0,
  ]);
  expect(await seen({ closed: true, guest: false })).toEqual([1, "done", 1]);
  expect(await seen({ closed: false, guest: true })).toEqual([1, "done", 1]);
});

test("[보안] a channel the caller may not see is told by neither name nor id", async () => {
  const seen = async (channel: string | null) => {
    const { items } = await rig({ channel }).views.list(caller, {
      topic_id: topicId,
    });
    return items.map(({ channel_id, channel_name }) => [
      channel_id,
      channel_name,
    ]);
  };
  expect(await seen("plans")).toEqual([["C0PLANS", "plans"]]);
  expect(await seen(null)).toEqual([[null, null]]);
});

test("a press refused for the routine's agent says they may not, not that the card they read is not there", async () => {
  const { card, views } = rig({ refused: NOT_FOUND() });
  await expect(views.press(caller, card.id, 1)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});
