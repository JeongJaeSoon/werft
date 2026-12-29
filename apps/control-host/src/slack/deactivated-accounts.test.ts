import { expect, test } from "bun:test";
import type { LinkedSlackTeam } from "@werft-ai/db";
import type { AccessEnds } from "@werft-ai/platform";
import {
  type SlackPeopleDirectoryApi,
  SlackRateLimitedError,
} from "../wiring/chat-slack.ts";
import {
  PEOPLE_PAGE_SPACING_MS,
  PEOPLE_READ_EVERY_MS,
  PEOPLE_READ_PAUSE_MS,
  peopleReadState,
  slackDeactivatedAccounts,
} from "./deactivated-accounts.ts";

type Page = Awaited<ReturnType<SlackPeopleDirectoryApi["listPeople"]>>;
type Seen = Parameters<AccessEnds["slackAccountsSeen"]>[0];

const team = (teamId = "T0A", agentIds = ["a"]): LinkedSlackTeam => ({
  workspaceId: "ws",
  teamId,
  agentIds,
});
const page = (
  people: Record<string, boolean | undefined>,
  nextCursor: string | null = null,
): Page => ({
  people: Object.entries(people).map(([id, deleted]) => ({
    id,
    team_id: "T0A",
    name: `Name of ${id}`,
    ...(deleted === undefined ? {} : { deleted }),
  })),
  nextCursor,
});

function world(
  teams: LinkedSlackTeam[],
  answer: (token: string, cursor: string | null) => Page | Error,
) {
  const clock = { now: 1_000_000 };
  const state = peopleReadState();
  const asked: [string, string | null][] = [];
  const seen: Seen[] = [];
  const warned: unknown[] = [];
  const told = { fails: false };
  return {
    asked,
    seen,
    warned,
    told,
    async passAfter(ms: number) {
      clock.now += ms;
      await slackDeactivatedAccounts({
        teams: () => Promise.resolve(teams),
        slack: {
          listPeople(token, cursor) {
            asked.push([token, cursor]);
            const said = answer(token, cursor);
            return said instanceof Error
              ? Promise.reject(said)
              : Promise.resolve(said);
          },
        },
        botToken: (_workspaceId, agentId) =>
          Promise.resolve(agentId === "tokenless" ? null : `bot-${agentId}`),
        accountsSeen: (said) => {
          if (told.fails) return Promise.reject(new Error("the store is down"));
          seen.push(said);
          return Promise.resolve();
        },
        logger: { warn: (...line) => void warned.push(line) },
        state,
        now: () => clock.now,
      });
    },
  };
}

test("each page is told on as it is read, with when it was asked, and only for whom Slack said", async () => {
  const w = world([team()], (_token, cursor) =>
    cursor === null
      ? page({ U0ON: false, U0OFF: true, U0UNSAID: undefined }, "next")
      : page({ U0LATE: true }),
  );
  await w.passAfter(0);
  await w.passAfter(PEOPLE_PAGE_SPACING_MS - 1);
  expect(w.asked).toHaveLength(1);
  await w.passAfter(1);
  const said = (at: number, accounts: Seen["accounts"]): Seen => ({
    workspaceId: "ws",
    teamId: "T0A",
    at: new Date(at),
    accounts,
  });
  expect(w.seen).toEqual([
    said(1_000_000, [
      { slackUserId: "U0ON", deactivated: false },
      { slackUserId: "U0OFF", deactivated: true },
    ]),
    said(1_000_000 + PEOPLE_PAGE_SPACING_MS, [
      { slackUserId: "U0LATE", deactivated: true },
    ]),
  ]);
});

test("a team is read again half an hour after its read began, within the hour promised", async () => {
  const w = world([team()], () => page({ U0ON: false }));
  await w.passAfter(0);
  await w.passAfter(PEOPLE_READ_EVERY_MS - 1);
  expect(w.asked).toHaveLength(1);
  await w.passAfter(PEOPLE_READ_PAUSE_MS);
  expect(w.asked).toHaveLength(2);
});

test("a list that cannot be read tells on nobody, another team is still read, and it is tried again", async () => {
  const w = world([team("T0BAD", ["bad"]), team("T0OK", ["ok"])], (token) =>
    token === "bot-bad" ? new Error("token_revoked") : page({ U0OFF: true }),
  );
  for (let i = 0; i < 3; i += 1) await w.passAfter(PEOPLE_READ_PAUSE_MS);
  expect(w.seen.map((one) => one.teamId)).toEqual(["T0OK"]);
  expect(w.warned).toHaveLength(1);
  await w.passAfter(PEOPLE_READ_PAUSE_MS);
  expect(w.asked.filter(([token]) => token === "bot-bad")).toHaveLength(2);
});

test("an agent with no token or refused leaves the team to the next agent's app, from the start", async () => {
  const w = world([team("T0A", ["tokenless", "refused", "ok"])], (token) =>
    token === "bot-refused"
      ? new Error("account_inactive")
      : page({ U0: true }),
  );
  for (let i = 0; i < 3; i += 1) await w.passAfter(PEOPLE_READ_PAUSE_MS);
  expect(w.asked).toEqual([
    ["bot-refused", null],
    ["bot-ok", null],
  ]);
  expect(w.seen).toHaveLength(1);
});

test("no team to ask, as after the app or the link is gone, asks Slack nothing", async () => {
  const w = world([], () => page({ U0OFF: true }));
  await w.passAfter(0);
  await w.passAfter(PEOPLE_READ_EVERY_MS);
  expect(w.asked).toEqual([]);
  expect(w.seen).toEqual([]);
});

test("a rate limit waits as long as Slack says and asks the same page", async () => {
  let limited = true;
  const w = world([team()], (_token, cursor) => {
    if (cursor === null) return page({ U0ON: false }, "next");
    if (!limited) return page({ U0OFF: true });
    limited = false;
    return new SlackRateLimitedError("users.list", 90);
  });
  await w.passAfter(0);
  await w.passAfter(PEOPLE_PAGE_SPACING_MS);
  await w.passAfter(89_999);
  expect(w.asked).toHaveLength(2);
  await w.passAfter(1);
  expect(w.asked.at(-1)).toEqual(["bot-a", "next"]);
  expect(w.seen).toHaveLength(2);
});

test("a cursor given again ends the read", async () => {
  const w = world([team()], () => page({ U0ON: false }, "same"));
  for (let i = 0; i < 5; i += 1) await w.passAfter(PEOPLE_PAGE_SPACING_MS);
  expect(w.asked).toHaveLength(2);
});

test("one person's failure keeps nobody on the next page from being told, and the list is read again soon", async () => {
  const w = world([team()], (_token, cursor) =>
    cursor === null ? page({ U0BAD: true }, "next") : page({ U0LATE: true }),
  );
  w.told.fails = true;
  await w.passAfter(0);
  w.told.fails = false;
  await w.passAfter(PEOPLE_PAGE_SPACING_MS);
  expect(w.seen.map(({ accounts }) => accounts[0]?.slackUserId)).toEqual([
    "U0LATE",
  ]);
  await w.passAfter(PEOPLE_READ_PAUSE_MS);
  await w.passAfter(PEOPLE_PAGE_SPACING_MS);
  expect(w.asked.map(([, cursor]) => cursor)).toEqual([
    null,
    "next",
    null,
    "next",
  ]);
  expect(w.seen).toHaveLength(3);
  // All were told: the next read is the usual one.
  await w.passAfter(PEOPLE_READ_PAUSE_MS);
  expect(w.asked).toHaveLength(4);
});

test("what could not be kept is read again, and no line names anybody", async () => {
  const w = world([team()], () => page({ U0OFF: true }));
  w.told.fails = true;
  await w.passAfter(0);
  w.told.fails = false;
  for (let i = 0; i < 3; i += 1) await w.passAfter(PEOPLE_READ_PAUSE_MS);
  expect(w.seen).toHaveLength(1);
  expect(JSON.stringify(w.warned)).not.toMatch(/U0OFF|Name of/);
});
