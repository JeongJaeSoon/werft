import { expect, test } from "bun:test";
import {
  SLACK_NOTICE_MESSAGES,
  slackPublicLineText,
} from "@werft-ai/contracts";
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

const userLine = SLACK_NOTICE_MESSAGES.ko.budgetAccountUser;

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
        text: slackPublicLineText("ko", "requestUnanswered"),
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
  expect(await textOf(reserved("ko", "2.867200"))).toEqual([
    "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 어드민이 월 예산을 올리면 풀려요",
  ]);
  expect(await textOf(reserved("en", "2.867200"))).toEqual([
    "This agent has a little of this month's budget left, but too little for one call, so the model was not called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the monthly budget",
  ]);
  expect(await textOf(reserved("ja", "2.867200"))).toEqual([
    "このエージェントの今月の予算は少し残っていますが、1回の呼び出しには足りないため、モデルを呼び出しませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に月間予算を上げてもらってください",
  ]);
  // The day and the zone the refusal kept.
  const zoned = reserved("ko", "2.867200");
  Object.assign(zoned.budgetRefusal ?? {}, {
    timeZone: "Asia/Seoul",
    liftsOn: "2027-01-01",
  });
  expect((await textOf(zoned))[0]).toContain("2027-01-01(Asia/Seoul)에 풀리고");
  expect(await textOf(reserved("ko", "2.867200", true, true))).toEqual([
    "이 에이전트가 하고 있는 다른 일이 이번 달 남은 예산을 잡아 두고 있어 모델을 부르지 못했어요. 그 일이 끝난 뒤 다시 해 보세요",
  ]);
  // Not said whether it may be is as told it may not.
  for (const tellable of [false, null]) {
    for (const held of [false, true]) {
      expect(await textOf(reserved("ko", "2.867200", tellable, held))).toEqual([
        "지금은 답할 수 없어요. 이 에이전트를 관리하는 사람에게 알려 주세요.",
      ]);
    }
  }
  // A session's notice names no mention: its task is already someone's request.
  expect((await textOf(reserved("en", "2.867200")))[0]).not.toContain(
    "Mention",
  );
  expect(await textOf(reserved("ko"))).toEqual([
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀려요",
  ]);
});

test("a limit reached says no more than a short budget does where the reason may not be told, whoever's limit it is", async () => {
  const untold = {
    ko: "지금은 답할 수 없어요. 이 에이전트를 관리하는 사람에게 알려 주세요.",
    en: "I can't answer right now. Please tell whoever manages this agent.",
    ja: "今は返信できません。このエージェントを管理している人に知らせてください。",
  } as const;
  for (const owner of ["user", "team", "agent"] as const) {
    for (const locale of ["ko", "en", "ja"] as const) {
      const rows = await rowsFor([
        turn(1, {
          locale,
          budgetTellable: false,
          budgetRefusal: { owner, first: true, liftsOn: "2027-02-01" },
        }),
      ]);
      expect(rows.map((row) => row.text)).toEqual([untold[locale]]);
    }
  }
});

test("a refusal names whose monthly limit it is in each language", async () => {
  const textOf = async (
    owner: "user" | "team" | "agent",
    locale: "ko" | "en" | "ja",
  ) =>
    (
      await rowsFor([
        turn(1, { locale, budgetRefusal: { owner, first: true } }),
      ])
    )
      .filter((row) => !row.dedupeKey.startsWith("everyone:"))
      .map((row) => row.text);
  expect(await textOf("agent", "ko")).toEqual([
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀려요",
  ]);
  expect(await textOf("agent", "en")).toEqual([
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit",
  ]);
  expect(await textOf("agent", "ja")).toEqual([
    "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください",
  ]);
  // The two that were there before keep their words to the byte.
  expect(await textOf("user", "ko")).toEqual([
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀려요",
  ]);
  expect(await textOf("user", "en")).toEqual([
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC)",
  ]);
  expect(await textOf("user", "ja")).toEqual([
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます",
  ]);
  expect(await textOf("team", "ko")).toEqual([
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀려요",
  ]);
  expect(await textOf("team", "en")).toEqual([
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit",
  ]);
  expect(await textOf("team", "ja")).toEqual([
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください",
  ]);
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
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(Asia/Seoul)에 풀리고, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀려요",
  ]);
  expect(await textOf(zoned("en", "user", "Asia/Seoul"))).toEqual([
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (Asia/Seoul)",
  ]);
  expect(await textOf(zoned("ja", "team", "Asia/Seoul"))).toEqual([
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（Asia/Seoul）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください",
  ]);
  expect(await textOf(zoned("en", "agent", "Asia/Seoul"))).toEqual([
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (Asia/Seoul), or sooner when a workspace admin raises the limit",
  ]);
  for (const timeZone of ["UTC", null, undefined]) {
    expect(await textOf(zoned("en", "user", timeZone))).toEqual([
      "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC)",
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
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 2027-02-01(UTC)에 풀리고, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀려요",
  ]);
  expect(await textOf(dated("en", "UTC"))).toEqual([
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on 2027-02-01 (UTC), or sooner when a workspace admin raises the limit",
  ]);
  expect(await textOf(dated("ja", "Pacific/Pago_Pago"))).toEqual([
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。2027-02-01（Pacific/Pago_Pago）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください",
  ]);
});

test("an agent's own account refusal kept with the day it lifts on names that day and its zone, in each language", async () => {
  const dated = (locale: "ko" | "en" | "ja") =>
    turn(1, {
      locale,
      budgetRefusal: {
        owner: "agent",
        first: true,
        timeZone: "Asia/Seoul",
        liftsOn: "2027-02-01",
      },
    });
  const textOf = async (t: SurfaceUnansweredTurn) =>
    (await rowsFor([t])).map((row) => row.text);
  expect(await textOf(dated("ko"))).toEqual([
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 2027-02-01(Asia/Seoul)에 풀리고, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀려요",
  ]);
  expect(await textOf(dated("en"))).toEqual([
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on 2027-02-01 (Asia/Seoul), or sooner when a workspace admin raises the limit",
  ]);
  expect(await textOf(dated("ja"))).toEqual([
    "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。2027-02-01（Asia/Seoul）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください",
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
      slackPublicLineText(locale, "requestUnanswered"),
    ]),
  );
  expect(
    rows
      .filter((row) => !beside.includes(row))
      .map((row) => [row.kind, row.slackUserId, row.text]),
  ).toEqual([
    [
      "notice",
      "U0ASKER",
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 예산을 정하면 바로 움직입니다.",
    ],
    [
      "notice",
      "U0ASKER",
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 워크스페이스 어드민(Ada, &lt;!here&gt; 외 2명)이 예산을 정하면 움직입니다.",
    ],
    [
      "notice",
      "U0ASKER",
      "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 어드민(Ada, &lt;!here&gt; 외 2명)이 예산을 정하면 쓸 수 있습니다.",
    ],
    [
      "notice",
      "U0ASKER",
      "月間予算がないため、今は動きません。ワークスペースの管理者が予算を設定すると使えます。",
    ],
    ["notice", "U0ASKER", "지금은 쓸 수 없습니다."],
    [
      "failure_notice",
      null,
      "It has no monthly budget, so it does not run now. You can use it once a workspace admin (Ada, &lt;!here&gt; +2) sets one.",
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
    slackPublicLineText("ko", "requestUnanswered"),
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

test("the budget page's link is given to a workspace admin alone, on a line no one else reads", async () => {
  const page = "https://console.example/agents/agent-1?tab=settings";
  const reader = (role: "owner" | "agent_manager" | "member") => ({
    role,
    owners: ["Admin"],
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
