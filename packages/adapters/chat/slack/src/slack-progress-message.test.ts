import { describe, expect, test } from "bun:test";
import {
  type ProgressNoteText,
  type ProgressStep,
  SESSION_STATE_WORDS,
  SLACK_CHANNEL_THREAD_TS,
  SLACK_WERFT_LINE,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceAiLabel,
  SurfaceOutboxClaim,
  SurfaceProgressDue,
} from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import type { SlackSendResponse } from "./slack-config-api.ts";
import { slackOutboxPresentation } from "./slack-outbox-render.ts";
import { slackProgressBody } from "./slack-progress-message.ts";
import { slackOneLine } from "./slack-sections.ts";

// 2026-11-27 05:05:00 UTC, and the work's start 13 minutes before.
const NOW = 1_795_755_900;
const STARTED = NOW - 780;
const at = (seconds: number, utc: string) =>
  `<!date^${seconds}^{time}|${utc} UTC>`;
const UPDATED = `${at(NOW, "05:05")} 업데이트`;

const EMPTY: ProgressNoteText = {
  plan: null,
  now: null,
  changed: null,
  learned: null,
  blockedOn: null,
};
const STEPS: ProgressStep[] = [
  { title: "두 번 결제되는 원인 찾기", state: "done" },
  { title: "재시도 코드 고치기", state: "done" },
  { title: "스테이징에서 결제해 보기", state: "now" },
  { title: "PR 올리기", state: "left" },
];
const WORKING: ProgressNoteText = {
  ...EMPTY,
  steps: STEPS,
  now: "스테이징에서 결제해 보기",
  changed: "1분, 6분, 31분 뒤에 다시 보내요.",
  learned: "전에는 한 번만 다시 보냈어요.",
};
const LINE = "4단계 중 3번째 · 스테이징에서 결제해 보기";
const DONE = [
  { task_id: "s0", title: "두 번 결제되는 원인 찾기", status: "complete" },
  { task_id: "s1", title: "재시도 코드 고치기", status: "complete" },
];
const plan = (title: string, tasks: object[]) => ({
  type: "plan",
  block_id: "steps",
  title,
  tasks,
});
const card = (title: string, status = "in_progress") => ({
  type: "task_card",
  task_id: "now",
  title,
  status,
});
const AT_WORK = plan(LINE, [
  ...DONE,
  { task_id: "s2", title: "스테이징에서 결제해 보기", status: "in_progress" },
  { task_id: "s3", title: "PR 올리기", status: "pending" },
]);

type Row = Parameters<typeof slackProgressBody>[0]["row"];
const row = (over: Partial<SurfaceProgressDue> = {}): Row => ({
  state: "running:1",
  note: null,
  startedAt: STARTED,
  since: null,
  personName: null,
  movable: false,
  sessionId: "s1",
  sessionLinkId: "l1",
  channelId: "C0PAY",
  threadTs: "100.000100",
  ...over,
});

const answered = (over: Partial<SlackSendResponse> = {}) => ({
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: true, ts: "200.000200" },
  ...over,
});

type Sent = { ts?: string; text: string; blocks?: Record<string, unknown>[] };

/** The update as Slack is sent it: a first post, or an edit of `ts`. */
async function sent(
  due: Row,
  options: {
    locale?: UserLocale;
    ts?: string | null;
    label?: SurfaceAiLabel;
    linkUrl?: string;
    refuse?: (blocks: unknown[] | undefined) => boolean;
  } = {},
): Promise<Sent[]> {
  const calls: Sent[] = [];
  const take = async (_token: string, input: unknown) => {
    const { ts, text, blocks } = input as Sent;
    calls.push({ ...(ts && { ts }), text, ...(blocks && { blocks }) });
    return options.refuse?.(blocks)
      ? answered({ body: { ok: false, error: "invalid_blocks" } })
      : answered();
  };
  const delivery = createRowDelivery({
    slack: {
      postMessage: take,
      editMessage: take,
      postEphemeral: take,
      userImage: async () => null,
    } as never,
    botToken: async () => "bot",
    consoleOrigin: null,
  });
  const claim: SurfaceOutboxClaim = {
    id: "outbox-1",
    claimToken: "claim-1",
    workspaceId: "w1",
    agentId: "a1",
    appId: "app-1",
    installationId: "i1",
    kind: "progress",
    channelId: due.channelId,
    threadTs: "100.000100",
    surfaceUserId: null,
    sessionId: due.sessionId,
    sessionLinkId: due.sessionLinkId,
    body: slackProgressBody({
      row: due,
      locale: options.locale ?? "ko",
      linkUrl: options.linkUrl,
      nowSeconds: NOW,
    }),
    dedupeKey: "progress:l1:1:x",
    progressKey: "progress:l1",
    attempts: 1,
  };
  await delivery.direct({
    row: claim,
    attempts: 1,
    begin: async () => ({
      agentName: "agent",
      taskTitle: null,
      progress: { ts: options.ts ?? null, reposted: false },
      ...(options.label && { aiLabel: options.label }),
    }),
  });
  return calls;
}

const only = async (...args: Parameters<typeof sent>) => {
  const calls = await sent(...args);
  expect(calls).toHaveLength(1);
  return calls[0] as Sent;
};
const section = (text: string) => ({
  type: "section",
  text: { type: "mrkdwn", text, verbatim: true },
});
/** One Slack never folds. */
const open = (text: string) => ({ ...section(text), expand: true });
const line = (text: string) => ({
  type: "context",
  elements: [{ type: "mrkdwn", text, verbatim: true }],
});
const lineOf = async (...args: Parameters<typeof sent>) =>
  ((await only(...args)).blocks ?? []).find(
    ({ type }) => type === "context",
  ) as { elements: { text: string }[] };
const stop = {
  type: "actions",
  elements: [
    {
      type: "button",
      action_id: "work.stop",
      text: { type: "plain_text", text: "멈추기", emoji: false },
      value: JSON.stringify({ s: "s1", r: "l1" }),
    },
  ],
};
const move = {
  type: "button",
  action_id: "code_channel.open",
  text: { type: "plain_text", text: "코드 채널로 옮기기", emoji: false },
  value: JSON.stringify({ s: "s1", r: "l1" }),
};
const divider = { type: "divider" };

describe("a thread's progress message", () => {
  test("an earlier release's first post: what the agent will do, over when the work began", async () => {
    const note = { ...EMPTY, plan: "세 번 더 보내도록 고칠게요." };
    expect((await only(row({ note }))).blocks).toEqual([
      card(note.plan),
      divider,
      line(`Werft · 진행 중 · ${at(STARTED, "04:52")} 시작`),
      stop,
    ]);
  });

  test.each([
    ["running:1^2~3", "진행 중 · ", " · 파일 2개를 읽지 못함"],
    ["idle:4^1", "마침 · ", " · 파일 1개를 읽지 못함"],
    ["idle:4", "마침 · ", " 업데이트"],
  ])(
    "%s: the files that could not be read are counted at the line's end",
    async (state, starts, ends) => {
      const said = (await lineOf(row({ state, note: WORKING }))).elements[0]
        ?.text;
      expect(said).toStartWith(`Werft · ${starts}`);
      expect(said).toEndWith(ends);
    },
  );

  test("at work: an edit of the same post, the current step on a line that opens into all of them", async () => {
    const call = await only(row({ note: WORKING }), { ts: "150.1" });
    expect(call.ts).toBe("150.1");
    expect(call.blocks).toEqual([
      AT_WORK,
      section(`*바꾼 것*\n${WORKING.changed}`),
      section(`*알아낸 것*\n${WORKING.learned}`),
      divider,
      line(`Werft · 진행 중 · ${UPDATED}`),
      stop,
    ]);
    // Whoever's client shows no blocks still reads where it is.
    for (const said of [LINE, WORKING.changed, WORKING.learned]) {
      expect(call.text).toContain(said as string);
    }
    expect(call.text).toContain("Werft · 진행 중");
  });

  describe.each([
    ["done", "idle:3", `마침 · ${UPDATED}`],
    ["done and closed", "closed:3", `마침 · ${UPDATED}`],
    ["failed or cut off", "idle:3:cut", `멈춤 · ${UPDATED}`],
    [
      "done, and what it left on was stopped",
      "idle:3:left_on",
      `마침 · 켜 둔 배경 명령은 멈췄습니다. · ${UPDATED}`,
    ],
    [
      "stopped",
      `stopped:2:${NOW}~4`,
      `${at(NOW, "05:05")}에 멈췄어요 · 이어서 하려면 에이전트를 멘션하세요`,
    ],
    [
      "at a call a person denied",
      `denied:2:${NOW}~4`,
      `요청을 거절했어요 · ${at(NOW, "05:05")} · 이어서 하려면 에이전트를 멘션하세요`,
    ],
    ["cancelled", "closed:2:cancelled", `취소함 · ${at(NOW, "05:05")}`],
    [
      "closed by the server",
      "closed:2:abandoned",
      `닫힘 · ${at(NOW, "05:05")}`,
    ],
  ])("ended, %s", (_name, state, said) => {
    const ended = (note: ProgressNoteText) =>
      only(row({ note, state, since: NOW }), { ts: "150.1" });

    test("keeps the steps done, what changed and what was found, nothing moving and no button", async () => {
      const call = await ended(WORKING);
      expect(call.blocks).toEqual([
        // Finished, it does not count what its note never said was done.
        plan(said.startsWith("마침") ? "끝난 단계" : "4단계 중 2개 끝냄", DONE),
        section(`*바꾼 것*\n${WORKING.changed}`),
        section(`*알아낸 것*\n${WORKING.learned}`),
        divider,
        line(`Werft · ${said}`),
      ]);
      expect(call.text).not.toContain(WORKING.now as string);
    });

    test("with nothing else in the note, Werft's line is all there is", async () => {
      const doing = "고치는 중";
      for (const note of [
        { now: doing },
        { plan: doing },
        { steps: [{ title: doing, state: "done" as const }] },
        { steps: STEPS.slice(2) },
      ]) {
        const call = await ended({ ...EMPTY, ...note });
        expect(call.blocks).toEqual([line(`Werft · ${said}`)]);
        expect(call.text).not.toContain(doing);
      }
    });
  });

  test.each([
    ["goes on after a wait", "waiting:2:pr_checks", "running:2"],
    ["goes on after an answer", "needs_input:2:question", "running:2"],
    ["starts again in the same thread once done", "idle:2", "running:3"],
    ["starts again once stopped", `stopped:2:${NOW}~4`, "queued:3"],
  ])("work that %s shows what it does now again", async (_name, from, to) => {
    await only(row({ note: WORKING, state: from, since: NOW }));
    const { blocks, text } = await only(row({ note: WORKING, state: to }), {
      ts: "150.1",
    });
    expect(blocks?.[0]).toEqual(AT_WORK);
    expect(text).toContain(WORKING.now as string);
  });

  test.each(["ko", "en", "ja"] as const)(
    "%s: work that runs on behind its turn is at work, and can be stopped",
    (locale) => {
      const body = slackProgressBody({
        row: row({ note: WORKING, state: "background:2:3^1~4" }),
        locale,
        nowSeconds: NOW,
      });
      expect(body.foot?.text).toStartWith(
        `${SESSION_STATE_WORDS[locale].running} · ${SLACK_WERFT_LINE[locale].background} · `,
      );
      expect(body.progress?.stop).toBeDefined();
      expect(
        JSON.stringify(slackOutboxPresentation({ kind: "progress", body })),
      ).toContain('"in_progress"');
    },
  );

  test("while it waits, the current step stands grey over the steps done, and nothing moves", async () => {
    for (const state of [
      "waiting:2:pr_checks",
      "needs_input:2:question",
      "paused",
      "recovery",
    ]) {
      const { blocks } = await only(row({ note: WORKING, state }));
      expect(blocks?.slice(0, 2)).toEqual([
        line(LINE),
        plan("끝난 단계 2개", DONE),
      ]);
      const first = { ...EMPTY, steps: STEPS.slice(2) };
      const begun = await only(row({ note: first, state }));
      expect(begun.blocks?.slice(0, 2)).toEqual([
        line("2단계 중 1번째 · 스테이징에서 결제해 보기"),
        divider,
      ]);
    }
  });

  test.each([
    [
      "ko",
      "2단계 중 1번째 · Fix",
      "끝난 단계 1개",
      "2단계를 모두 끝냄",
      "끝난 단계",
      "2단계 중 1개 끝냄",
    ],
    [
      "ja",
      "手順 2件中 1件目 · Fix",
      "終わった手順 1件",
      "手順 2件をすべて終えました",
      "終わった手順",
      "手順 2件中 1件を終えました",
    ],
    [
      "en",
      "Step 1 of 2 · Fix",
      "Steps done: 1",
      "All 2 steps done",
      "Steps done",
      "1 of 2 steps done",
    ],
  ] as const)(
    "%s counts the steps in its own words",
    (locale, at, past, all, finished, some) => {
      const titles = (state: string, ...states: ProgressStep["state"][]) => {
        const steps = states.map((state) => ({ title: "Fix", state }));
        const { blocks } = slackOutboxPresentation({
          kind: "progress",
          body: slackProgressBody({
            row: row({ note: { ...EMPTY, steps }, state }),
            locale,
            nowSeconds: NOW,
          }),
        }) as { blocks: { type: string; title?: string }[] };
        return blocks.flatMap(({ title }) => title ?? []);
      };
      // All left: the first is the one it is at.
      expect(titles("running:1", "left", "left")).toEqual([at]);
      expect(titles("needs_input:1:question", "done", "now")).toEqual([past]);
      expect(titles("background:1:0", "done", "done")).toEqual(
        locale === "en" ? ["Steps done: 2"] : [past.replace("1", "2")],
      );
      expect(titles("idle:1", "done", "done")).toEqual([all]);
      expect(titles("idle:1", "done", "now")).toEqual([finished]);
      for (const broken of ["idle:1:cut", `stopped:1:${NOW}`]) {
        expect(titles(broken, "done", "now")).toEqual([some]);
      }
    },
  );

  test("blocked: what keeps it from going on, marked so", async () => {
    const note = { ...WORKING, blockedOn: "스테이징 연결" };
    const { blocks } = await only(row({ note }));
    expect(blocks?.[0]).toEqual(
      plan(LINE, [
        ...DONE,
        { task_id: "s2", title: WORKING.now, status: "error" },
      ]),
    );
    const alone = { ...note, steps: STEPS.slice(2, 3) };
    expect((await only(row({ note: alone }))).blocks?.[0]).toEqual(
      card(WORKING.now as string, "error"),
    );
    expect(blocks).toContainEqual(
      line(`Werft · 스테이징 연결 막힘 · ${UPDATED}`),
    );
  });

  test("a [now] with a link reads as text, where a status card could not show it", async () => {
    const note = {
      ...EMPTY,
      now: "[PR #512](https://github.com/hanbit/payments/pull/512)에 올렸어요",
    };
    const { blocks } = await only(row({ note }));
    expect(JSON.stringify(blocks)).not.toContain("task_card");
    expect(JSON.stringify(blocks?.[0])).toContain("/hanbit/payments/pull/512");
  });

  test("a long note: what it does now whole, each part behind it cut to one line, all of it in the text", async () => {
    const now = "확인하는 중\n".repeat(80).trim();
    const changed = `첫 줄\n- 둘째 줄\n${"바".repeat(500)}`;
    const learned = "나".repeat(100);
    const call = await only(row({ note: { ...EMPTY, now, changed, learned } }));
    expect(call.blocks?.slice(0, 3)).toEqual([
      open(now),
      section(`*바꾼 것*\n첫 줄 • 둘째 줄 ${"바".repeat(89)}…`),
      section(`*알아낸 것*\n${learned}`),
    ]);
    for (const said of [now, "바".repeat(500), learned]) {
      expect(call.text).toContain(said);
    }
  });
});

describe("words cut to one line", () => {
  test.each([
    ["as they are when they fit", "a b", 3, "a b"],
    ["at a character, an escape counting as one", "a&lt;bc", 3, "a&lt;b…"],
    ["not inside a pair", "👍👍👍", 2, "👍👍…"],
    [
      "a link by its label",
      "<https://a.example/very/long|PR> ok",
      5,
      "<https://a.example/very/long|PR> ok",
    ],
    [
      "before a link that does not fit",
      "ab <https://a.example/x|PR 512>",
      5,
      "ab…",
    ],
    ["before a bare URL", "ab https://a.example/x", 9, "ab…"],
    ["code closed again", "a `bcdef` g", 5, "a `bc…`"],
    ["a block of code as code in the line", "```\na\nb\n```", 20, "` a b `"],
    ["bold closed again", "a *bcdef* g", 5, "a *bc…*"],
    ["italics closed again, before Korean too", "a _나다라_ 마", 4, "a _나…_"],
    ["a strike closed again", "~abcdef~", 3, "~ab…~"],
    ["marks inside one another, the inner first", "*a _bcd_ e*", 5, "*a _b…_*"],
    ["code before the bold around it", "*a `bcd` e*", 5, "*a `b…`*"],
    ["nothing for bold that ended", "*ab* cdef", 6, "*ab* c…"],
    ["nothing for a mark no reader sees as one", "2 * 3_a b*c", 8, "2 * 3_a…"],
    ["nothing for a mark inside code", "`a *bcd* e`", 6, "`a *bc…`"],
  ])("%s", (_, text, max, shown) => {
    expect(slackOneLine(text, max)).toBe(shown);
  });
});

describe("Werft's line of it", () => {
  test.each([
    ["queued:1", "곧 시작", true],
    ["capacity_wait:e1:0", "서버의 빈 곳을 기다리는 중", true],
    ["start_late:1", "시작이 늦어지는 중", true],
    ["history_fetch:2", "저장소에서 이력을 다시 받는 중", true],
    ["provider_wait:2", "모델 회사 한도로 잠시 기다리는 중", true],
    ["reconnecting:2", `연결이 끊겨 다시 시도하는 중 · ${UPDATED}`, true],
    ["fresh:2", `새 문맥에서 다시 하는 중 · ${UPDATED}`, true],
    ["needs_input:2:question", `답 기다림 · ${UPDATED}`, true],
    ["needs_input:2:permission~1", `승인 대기 · ${UPDATED}`, true],
    ["waiting:2:pr_checks", `PR 검사 기다림 · ${UPDATED}`, true],
    ["waiting:2:pr_review", `검토 기다림 · ${UPDATED}`, true],
    ["waiting:2:pr_merged", `PR 병합 기다림 · ${UPDATED}`, true],
    ["pausing:2", `멈추는 중 · ${UPDATED}`, false],
    ["paused", "일시 정지됨", false],
    ["recovery", "이어 갈지 결정 기다림", false],
    ["source_deleted", `원래 글이 지워져 멈춤 · ${at(NOW, "05:05")}`, false],
    ["idle:2", `마침 · ${UPDATED}`, false],
    ["closed:2:cancelled", `취소함 · ${at(NOW, "05:05")}`, false],
    // Closed by the server, why is said on the web alone.
    ["closed:2:abandoned", `닫힘 · ${at(NOW, "05:05")}`, false],
  ])("%s says %s", async (state, said, stoppable) => {
    // With no note of the agent's, the line is all there is.
    expect((await only(row({ state }))).blocks).toEqual([
      line(`Werft · ${said}`),
      ...(stoppable ? [stop] : []),
    ]);
    // Work that may move has the button beside the stop, and never without it.
    expect((await only(row({ state, movable: true }))).blocks).toEqual([
      line(`Werft · ${said}`),
      ...(stoppable ? [{ ...stop, elements: [...stop.elements, move] }] : []),
    ]);
  });

  test("a session that left its thread ends its message as any closed one's with no note", () => {
    const drawn = (body: SurfaceOutboxClaim["body"]) =>
      slackOutboxPresentation({ kind: "progress", body });
    // The row the detach writes.
    const left = drawn({
      text: "닫힘",
      locale: "ko",
      foot: { text: `닫힘 · ${at(NOW, "05:05")}` },
      progress: { stage: "ended", note: null },
    });
    expect(left).toEqual(
      drawn(
        slackProgressBody({
          row: row({ state: "closed:0:abandoned", note: null }),
          locale: "ko",
          nowSeconds: NOW,
        }),
      ),
    );
    expect(JSON.stringify(left)).not.toContain("button");
  });

  test("a person's pause and a decision to make open on the web", async () => {
    const linkUrl = "https://console.example/sessions/s1";
    expect(
      (await lineOf(row({ state: "paused" }), { linkUrl })).elements,
    ).toEqual(
      line(`Werft · 일시 정지됨 · <${linkUrl}|웹에서 다시 시작>`).elements,
    );
    expect(
      (await lineOf(row({ state: "recovery" }), { linkUrl })).elements,
    ).toEqual(
      line(`Werft · 이어 갈지 결정 기다림 · <${linkUrl}|웹에서 정하기>`)
        .elements,
    );
  });

  test("a name is told in a direct message, and in a channel kept apart for members alone", () => {
    const due = {
      state: "needs_input:2:question:U0KIM",
      personName: "Kim <Dohyun>",
    };
    const body = (channelId: string) =>
      slackProgressBody({
        row: row({ ...due, channelId }),
        locale: "ko",
        nowSeconds: NOW,
      });
    const named = `Kim &lt;Dohyun&gt; 님 답 기다림 · ${UPDATED}`;
    expect(body("D0KIM").foot).toEqual({ text: named });
    const { foot, ...rest } = body("C0PAY");
    expect(foot).toEqual({
      text: `답 기다림 · ${UPDATED}`,
      for_members: named,
    });
    expect(JSON.stringify(rest)).not.toContain("Dohyun");
  });

  test.each([
    [
      "ko",
      `Kim 님이 ${at(NOW, "05:05")}에 멈췄어요`,
      "Kim 님이 요청을 거절했어요",
      "이어서 하려면 에이전트를 멘션하세요",
    ],
    [
      "en",
      `Stopped by Kim at ${at(NOW, "05:05")}`,
      "Kim denied the request",
      "Mention the agent to go on",
    ],
    [
      "ja",
      `Kim さんが ${at(NOW, "05:05")} に停止しました`,
      "Kim さんがリクエストを拒否しました",
      "続けるにはエージェントをメンションしてください",
    ],
  ] as const)(
    "a stop and a denial read apart, and only a channel's thread is told to mention the agent (%s)",
    (locale, stopped, denied, hint) => {
      const told = (state: string, place: Partial<SurfaceProgressDue>) => {
        const { foot } = slackProgressBody({
          row: row({ state, since: NOW, personName: "Kim", ...place }),
          locale,
          nowSeconds: NOW,
        });
        return foot?.for_members ?? foot?.text;
      };
      for (const [state, said] of [
        [`stopped:2:${NOW}`, stopped],
        [`denied:2:${NOW}`, `${denied} · ${at(NOW, "05:05")}`],
      ] as const) {
        expect(told(state, {})).toBe(`${said} · ${hint}`);
        expect(told(state, { channelId: "D0KIM" })).toBe(said);
        expect(told(state, { threadTs: SLACK_CHANNEL_THREAD_TS })).toBe(said);
      }
    },
  );

  test("a deleted source's words go nowhere: the store gives no note, and none is drawn", async () => {
    const call = await only(row({ state: "source_deleted", note: null }));
    expect(call.blocks).toHaveLength(1);
    expect(call.text).toStartWith("원래 글이 지워져 멈춤");
  });

  test("says an AI wrote it, and who asked unless their own post opened the thread", async () => {
    const label = { requestedBy: "https://name.example" };
    expect(await lineOf(row(), { label })).toEqual({
      type: "context",
      elements: [
        {
          type: "plain_text",
          text: "AI 에이전트 · Werft · https://name.example 님 요청",
          emoji: false,
        },
        {
          type: "mrkdwn",
          text: `· 진행 중 · ${at(STARTED, "04:52")} 시작`,
          verbatim: true,
        },
      ],
    } as never);
    expect(
      await lineOf(row(), { label: { ...label, askedAbove: true } }),
    ).toEqual(
      line(
        `AI 에이전트 · Werft · 진행 중 · ${at(STARTED, "04:52")} 시작`,
      ) as never,
    );
  });

  test("the agent's words mention nobody and no group, wherever they stand", async () => {
    const title = "<!here> 확인하는 중";
    const note: ProgressNoteText = {
      steps: [
        { title, state: "done" },
        { title, state: "now" },
      ],
      plan: null,
      now: title,
      changed: "<!channel> @here",
      learned: "<@U0OTHER>",
      blockedOn: "<!everyone>",
    };
    for (const state of ["running:1", "needs_input:1:question", "idle:1"]) {
      const { text, blocks } = await only(row({ note, state }));
      // A plan's titles are plain text, which mentions nobody.
      const read = (blocks ?? []).filter(({ type }) => type !== "plan");
      const all = JSON.stringify([text, read]);
      expect(all).not.toMatch(/<!(here|channel|everyone)/);
      expect(all).not.toContain("<@U0OTHER>");
    }
  });

  test("[보안] nor do they lead to another channel, whichever of them it is in", async () => {
    const link =
      "https://acme.slack.com/archives/C0ELSEWHERE/p1700000000000100";
    const said: Partial<ProgressNoteText>[] = [
      {
        steps: [
          { title: `본 것 ${link}`, state: "done" },
          { title: `보는 중 ${link}`, state: "now" },
          { title: `볼 것 ${link}`, state: "left" },
        ],
      },
      { plan: link, now: null },
      { now: `보는 중 ${link}` },
      { changed: `<${link}|여기>` },
      { learned: `[글](${link})` },
      { blockedOn: link },
    ];
    for (const part of said) {
      for (const state of ["running:1", "needs_input:1:question"]) {
        const note = { ...EMPTY, now: "보는 중", ...part };
        const call = await only(row({ note, state }));
        expect(JSON.stringify([call.text, call.blocks])).not.toContain(
          "C0ELSEWHERE",
        );
      }
    }
  });

  test("an unknown state is a mistake, not a line", () => {
    expect(() =>
      slackProgressBody({
        row: row({ state: "napping:1" }),
        locale: "en",
        nowSeconds: NOW,
      }),
    ).toThrow("Unknown progress state");
  });

  test("every word is there in each language with the same values", () => {
    // `{to}` is the particle Korean alone puts after an answer.
    const holes = (text: string) =>
      (text.replace("{to}", "").match(/\{\w+\}/g) ?? []).sort();
    for (const locale of ["ja", "en"] as const) {
      for (const [word, text] of Object.entries(SLACK_WERFT_LINE[locale])) {
        const ko =
          SLACK_WERFT_LINE.ko[word as keyof typeof SLACK_WERFT_LINE.ko];
        expect([word, holes(text)]).toEqual([word, holes(ko)]);
      }
    }
  });
});

describe("a workspace that refuses a block", () => {
  const hasCard = (blocks: unknown[] | undefined) =>
    JSON.stringify(blocks ?? []).includes('"plan"');

  test.each([null, "150.1"])(
    "the status card gives way to text, [Stop] stays (edit of %p)",
    async (ts) => {
      const calls = await sent(row({ note: WORKING }), { ts, refuse: hasCard });
      expect(calls).toHaveLength(2);
      expect(calls[1]?.blocks).toEqual([
        open(LINE),
        section(`*바꾼 것*\n${WORKING.changed}`),
        section(`*알아낸 것*\n${WORKING.learned}`),
        divider,
        line(`Werft · 진행 중 · ${UPDATED}`),
        stop,
      ]);
    },
  );

  test("refused whole, it goes as its text, an earlier update's blocks taken off", async () => {
    const calls = await sent(row({ note: WORKING }), {
      ts: "150.1",
      refuse: (blocks) => (blocks?.length ?? 0) > 0,
    });
    expect(calls).toHaveLength(3);
    expect(calls[2]?.blocks).toEqual([]);
    expect(calls[2]?.text).toContain(WORKING.now as string);
  });
});
