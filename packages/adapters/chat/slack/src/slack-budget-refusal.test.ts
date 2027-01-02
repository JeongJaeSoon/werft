import { expect, test } from "bun:test";
import { inBudgetTimeZone, SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type {
  SurfaceOutboxEntry,
  SurfaceUnansweredTurn,
} from "@werft-ai/platform";
import { enqueueSlackTurnAnswers } from "./slack-outbox-enqueue.ts";

const turn = (
  turnId: number,
  over: Partial<SurfaceUnansweredTurn>,
): SurfaceUnansweredTurn => ({
  sessionLinkId: "link-1",
  sessionId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "workspace-1",
  agentId: "agent-1",
  slackAppId: "app-1",
  installationId: "installation-1",
  channelId: "C0OPS",
  threadTs: "100.000100",
  locale: "ko",
  turnId,
  sources: null,
  state: "failed",
  requesterSlackUserId: "U0ASKER",
  events: [],
  // A member asked, in a channel the workspace alone reads.
  budgetTellable: true,
  ...over,
});

async function rowsFor(turns: SurfaceUnansweredTurn[]) {
  const rows: SurfaceOutboxEntry[] = [];
  await enqueueSlackTurnAnswers({
    outbox: {
      unansweredTurns: async () => turns,
      enqueue: async (entry) => {
        rows.push(entry);
        return "enqueued" as const;
      },
    },
    consoleOrigin: "https://console.example",
    limit: 10,
  });
  return rows.map(
    ({ kind, channelId, surfaceUserId: slackUserId, body, dedupeKey }) => ({
      kind,
      channelId,
      slackUserId,
      text: body.text,
      mentions: body.mention_user_ids ?? null,
      dedupeKey,
    }),
  );
}

const { ko, en, ja } = SLACK_NOTICE_MESSAGES;
const userLine = ko.budgetAccountUser;
/** The owners' names as Slack text, for a line that says whom to ask. */
const OWNERS = "Ada, &lt;!here&gt;";

test("a refused turn's notice says whose limit, never to try again: the team's to the thread, one person's to them alone, the thread told only that it was not answered", async () => {
  for (const first of [true, false]) {
    expect(
      await rowsFor([
        turn(1, { budgetRefusal: { owner: "user", first } }),
        turn(2, { budgetRefusal: { owner: "team", first } }),
      ]),
    ).toEqual([
      {
        kind: "failure_notice",
        channelId: "C0OPS",
        slackUserId: null,
        text: SLACK_NOTICE_MESSAGES.ko["everyone.requestUnanswered"],
        mentions: null,
        dedupeKey: "everyone:failure:link-1:1",
      },
      {
        kind: "notice",
        channelId: "C0OPS",
        slackUserId: "U0ASKER",
        text: userLine,
        mentions: null,
        dedupeKey: "failure:link-1:1",
      },
      {
        kind: "failure_notice",
        channelId: "C0OPS",
        slackUserId: null,
        text: SLACK_NOTICE_MESSAGES.ko.budgetAccountTeam,
        mentions: ["U0ASKER"],
        dedupeKey: "failure:link-1:2",
      },
    ]);
  }
});

test("a refusal only the call's reserve made says the budget is short, with no amount, in each language, and no reason where the thread may not be told; one an older image kept reads as the limit reached", async () => {
  const reserved = (
    locale: "ko" | "en" | "ja",
    reserveCost?: string,
    budgetTellable: boolean | null = true,
    held = false,
  ) =>
    turn(1, {
      locale,
      // null: the turn does not say, as one without the field.
      budgetTellable: (budgetTellable ?? undefined) as boolean,
      budgetRefusal: {
        owner: "team",
        first: true,
        ...(reserveCost === undefined ? {} : { reserveCost }),
        ...(held ? { held } : {}),
      },
    });
  const textOf = async (t: SurfaceUnansweredTurn) =>
    (await rowsFor([t])).map((row) => row.text);
  expect(await textOf(reserved("ko", "2.867200"))).toEqual([ko.budgetReserve]);
  expect(await textOf(reserved("en", "2.867200"))).toEqual([en.budgetReserve]);
  expect(await textOf(reserved("ja", "2.867200"))).toEqual([ja.budgetReserve]);
  // The day and the zone the refusal kept.
  const zoned = reserved("ko", "2.867200");
  Object.assign(zoned.budgetRefusal ?? {}, {
    timeZone: "Asia/Seoul",
    liftsOn: "2027-01-01",
  });
  expect((await textOf(zoned))[0]).toContain("2027-01-01(Asia/Seoul)에 풀리고");
  expect(await textOf(reserved("ko", "2.867200", true, true))).toEqual([
    ko.budgetHeld,
  ]);
  // Not said whether it may be is as told it may not.
  for (const tellable of [false, null]) {
    for (const held of [false, true]) {
      expect(await textOf(reserved("ko", "2.867200", tellable, held))).toEqual([
        ko.budgetUntold,
      ]);
    }
  }
  // A session's notice names no mention: its task is already someone's request.
  expect((await textOf(reserved("en", "2.867200")))[0]).not.toContain(
    "Mention",
  );
  expect(await textOf(reserved("ko"))).toEqual([ko.budgetAccountTeam]);
});

test("a limit reached says no more than a short budget does where the reason may not be told, whoever's limit it is", async () => {
  for (const owner of ["user", "team", "agent"] as const) {
    for (const locale of ["ko", "en", "ja"] as const) {
      const rows = await rowsFor([
        turn(1, {
          locale,
          budgetTellable: false,
          budgetRefusal: { owner, first: true, liftsOn: "2027-02-01" },
        }),
      ]);
      expect(rows.map((row) => row.text)).toEqual([
        SLACK_NOTICE_MESSAGES[locale].budgetUntold,
      ]);
    }
  }
});

test("a refusal names whose monthly limit it is in each language", async () => {
  for (const [owner, name] of [
    ["agent", "budgetAccountAgent"],
    ["user", "budgetAccountUser"],
    ["team", "budgetAccountTeam"],
  ] as const) {
    for (const locale of ["ko", "en", "ja"] as const) {
      const rows = await rowsFor([
        turn(1, { locale, budgetRefusal: { owner, first: true } }),
      ]);
      expect(
        rows
          .filter((row) => !row.dedupeKey.startsWith("everyone:"))
          .map((row) => row.text),
      ).toEqual([SLACK_NOTICE_MESSAGES[locale][name]]);
    }
  }
});

test("an account's refusal names the budget time zone the month lifts in, in each language; UTC or none keeps the UTC words", async () => {
  const zoned = (
    locale: "ko" | "en" | "ja",
    owner: "user" | "team" | "agent",
    timeZone?: string | null,
  ) =>
    turn(1, {
      locale,
      budgetRefusal: {
        owner,
        first: true,
        ...(timeZone === undefined ? {} : { timeZone }),
      },
    });
  const textOf = async (t: SurfaceUnansweredTurn) =>
    (await rowsFor([t]))
      .filter((row) => !row.dedupeKey.startsWith("everyone:"))
      .map((row) => row.text);
  expect(await textOf(zoned("ko", "team", "Asia/Seoul"))).toEqual([
    inBudgetTimeZone(ko.budgetAccountTeam, "Asia/Seoul"),
  ]);
  expect(await textOf(zoned("en", "user", "Asia/Seoul"))).toEqual([
    inBudgetTimeZone(en.budgetAccountUser, "Asia/Seoul"),
  ]);
  expect(await textOf(zoned("ja", "team", "Asia/Seoul"))).toEqual([
    inBudgetTimeZone(ja.budgetAccountTeam, "Asia/Seoul"),
  ]);
  expect(await textOf(zoned("en", "agent", "Asia/Seoul"))).toEqual([
    inBudgetTimeZone(en.budgetAccountAgent, "Asia/Seoul"),
  ]);
  for (const timeZone of ["UTC", null, undefined]) {
    expect(await textOf(zoned("en", "user", timeZone))).toEqual([
      en.budgetAccountUser,
    ]);
  }
});

test("an account's refusal kept with the day it lifts on names that day, in each language, UTC too", async () => {
  const dated = (locale: "ko" | "en" | "ja", timeZone: string) =>
    turn(1, {
      locale,
      budgetRefusal: {
        owner: "team",
        first: true,
        timeZone,
        liftsOn: "2027-02-01",
      },
    });
  const textOf = async (t: SurfaceUnansweredTurn) =>
    (await rowsFor([t])).map((row) => row.text);
  expect(await textOf(dated("ko", "UTC"))).toEqual([
    inBudgetTimeZone(ko.budgetAccountTeam, "UTC", "2027-02-01"),
  ]);
  expect(await textOf(dated("en", "UTC"))).toEqual([
    inBudgetTimeZone(en.budgetAccountTeam, "UTC", "2027-02-01"),
  ]);
  expect(await textOf(dated("ja", "Pacific/Pago_Pago"))).toEqual([
    inBudgetTimeZone(ja.budgetAccountTeam, "Pacific/Pago_Pago", "2027-02-01"),
  ]);
});

test("an agent with no budget tells whoever asked, alone, what they are to it: whom to ask, and nothing to someone outside", async () => {
  const zero = {
    budgetRefusal: { owner: "agent", first: true, zero: true },
  } as const;
  const named = { owners: ["Ada", "<!here>"], more_owners: 2 };
  const rows = await rowsFor([
    turn(1, { ...zero, budgetZeroReader: { ...named, role: "owner" } }),
    turn(2, { ...zero, budgetZeroReader: { ...named, role: "agent_manager" } }),
    turn(3, { ...zero, budgetZeroReader: { ...named, role: "member" } }),
    turn(4, {
      ...zero,
      locale: "ja",
      budgetZeroReader: { owners: [], more_owners: 0, role: "member" },
    }),
    turn(5, { ...zero, budgetZeroReader: null }),
    turn(6, {
      ...zero,
      channelId: "D0ASKER",
      locale: "en",
      budgetZeroReader: { ...named, role: "member" },
    }),
  ]);
  // The thread hears of each that it was not answered, but of the one told no
  // reason, and in the direct message.
  const beside = rows.filter((row) => row.dedupeKey.startsWith("everyone:"));
  expect(
    beside.map((row) => [row.dedupeKey, row.slackUserId, row.text]),
  ).toEqual(
    (
      [
        [1, "ko"],
        [2, "ko"],
        [3, "ko"],
        [4, "ja"],
      ] as const
    ).map(([id, locale]) => [
      `everyone:failure:link-1:${id}`,
      null,
      SLACK_NOTICE_MESSAGES[locale]["everyone.requestUnanswered"],
    ]),
  );
  expect(
    rows
      .filter((row) => !beside.includes(row))
      .map((row) => [row.kind, row.slackUserId, row.text]),
  ).toEqual([
    ["notice", "U0ASKER", ko.agentBudgetZeroAdmin],
    [
      "notice",
      "U0ASKER",
      ko.agentBudgetZeroAgentAdmin.replace("{admins}", `${OWNERS} 외 2명`),
    ],
    [
      "notice",
      "U0ASKER",
      ko.agentBudgetZeroMember.replace("{admins}", `${OWNERS} 외 2명`),
    ],
    // No owner is named: the line has no empty brackets.
    ["notice", "U0ASKER", ja.agentBudgetZeroMember.replace("（{admins}）", "")],
    ["notice", "U0ASKER", ko.agentUnavailable],
    [
      "failure_notice",
      null,
      en.agentBudgetZeroMember.replace("{admins}", `${OWNERS} +2`),
    ],
  ]);
});

test("a direct message hears every refusal in the thread", async () => {
  const rows = await rowsFor([
    turn(2, {
      channelId: "D0ASKER",
      budgetRefusal: { owner: "user", first: false },
    }),
  ]);
  expect(rows.map((row) => [row.kind, row.slackUserId, row.text])).toEqual([
    ["failure_notice", null, userLine],
  ]);
});

test("a refusal with no Slack account to tell alone goes to the thread", async () => {
  const rows = await rowsFor([
    turn(2, {
      requesterSlackUserId: null,
      budgetRefusal: { owner: "user", first: false },
    }),
  ]);
  expect(rows.map((row) => [row.kind, row.slackUserId, row.text])).toEqual([
    ["failure_notice", null, userLine],
  ]);
});

test("a failed turn a session's own limit refused names the setting that lifts it, never to try again", async () => {
  const rows = await rowsFor([
    turn(4, { sessionLimit: "unknown_price_tokens" }),
    turn(5, { sessionLimit: "spend" }),
  ]);
  expect(rows.map((row) => [row.kind, row.slackUserId, row.text])).toEqual([
    ["failure_notice", null, SLACK_NOTICE_MESSAGES.ko.sessionLimitUnknownPrice],
    ["failure_notice", null, SLACK_NOTICE_MESSAGES.ko.sessionLimitSpend],
  ]);
  for (const row of rows) {
    expect(row.text).not.toBe(SLACK_NOTICE_MESSAGES.ko.failed);
  }
});

test("an account's refusal beside a session limit is told as the account's", async () => {
  const rows = await rowsFor([
    turn(6, {
      budgetRefusal: { owner: "user", first: true },
      sessionLimit: "spend",
    }),
  ]);
  expect(rows.map((row) => row.text)).toEqual([
    SLACK_NOTICE_MESSAGES.ko["everyone.requestUnanswered"],
    userLine,
  ]);
});

test("a completed turn's answer is its own whatever a session limit refused before", async () => {
  const rows = await rowsFor([
    turn(7, { state: "completed", sessionLimit: "unknown_price_tokens" }),
  ]);
  expect(rows.map((row) => row.text)).not.toContain(
    SLACK_NOTICE_MESSAGES.ko.sessionLimitUnknownPrice,
  );
});

test("a failed turn no budget account refused keeps its notice", async () => {
  const rows = await rowsFor([turn(3, { budgetRefusal: null })]);
  expect(rows.map((row) => [row.kind, row.text])).toEqual([
    ["failure_notice", SLACK_NOTICE_MESSAGES.ko.failed],
  ]);
});

test("the budget page's link is given to a workspace owner alone, on a line no one else reads", async () => {
  const page = "https://console.example/agents/agent-1?tab=budget";
  const reader = (role: "owner" | "agent_manager" | "member") => ({
    role,
    owners: ["Owner"],
    more_owners: 0,
  });
  const linkOf = async (
    over: Partial<SurfaceUnansweredTurn>,
    consoleOrigin: string | null = "https://console.example",
  ) => {
    let link: string | undefined;
    await enqueueSlackTurnAnswers({
      outbox: {
        unansweredTurns: async () => [turn(1, over)],
        enqueue: async (entry) => {
          link = entry.body.link_url;
          return "enqueued" as const;
        },
      },
      consoleOrigin,
      limit: 1,
    });
    return link === page;
  };
  const zero = {
    budgetRefusal: { owner: "agent", first: false, zero: true },
    budgetZeroReader: reader("owner"),
  } as const;
  const spent = {
    budgetRefusal: { owner: "agent", first: true },
    budgetZeroReader: reader("owner"),
  } as const;

  expect(await linkOf(zero)).toBe(true);
  expect(await linkOf({ ...spent, channelId: "D0DM" })).toBe(true);
  // A budget of 0 is linked whatever else the turn says of its thread.
  expect(await linkOf({ ...zero, budgetTellable: false })).toBe(true);
  // Untold, a team's own limit, and a call merely larger than what is left.
  for (const over of [
    { ...spent, budgetTellable: false },
    { ...spent, budgetRefusal: { owner: "team", first: true } },
    {
      ...spent,
      budgetRefusal: { owner: "agent", first: true, reserveCost: "2.867200" },
    },
  ] as const) {
    expect(await linkOf({ ...over, channelId: "D0DM" })).toBe(false);
  }
  // An agent's own limit is told to the thread, which others read.
  expect(await linkOf(spent)).toBe(false);
  for (const role of ["agent_manager", "member"] as const) {
    expect(await linkOf({ ...zero, budgetZeroReader: reader(role) })).toBe(
      false,
    );
  }
  // A guest, and a channel shared with another organization.
  expect(await linkOf({ ...zero, budgetZeroReader: null })).toBe(false);
  expect(await linkOf(zero, null)).toBe(false);
});
