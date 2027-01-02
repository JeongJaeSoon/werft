import { describe, expect, test } from "bun:test";
import {
  ROUTINE_CARD_ACT_VALUES,
  type RoutineLocalTime,
  routineRunReason,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackBlockActionsPayload,
  slackRoutineCardValueSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceRoutineCard } from "@werft-ai/platform";
import type { PressHost } from "./slack-press-host.ts";
import {
  createRoutineCardPress,
  type RoutineCardPressed,
  slackRoutineCardBlocks,
} from "./slack-routine-card.ts";

const at = (time: string) => ({
  kind: "daily" as const,
  time: time as RoutineLocalTime,
});
const words = {
  name: "Morning notes",
  instructions: "Read the channel and say what waits for an answer.",
  schedule: at("09:00"),
  time_zone: "Asia/Seoul",
};
const card = (over: Partial<SurfaceRoutineCard> = {}): SurfaceRoutineCard => ({
  id: crypto.randomUUID(),
  act: "change",
  version: 3,
  before: words,
  after: { ...words, schedule: at("10:00") },
  channel_id: null,
  in_thread: false,
  ...over,
});

type Text = { text: string };
type Block = {
  type: string;
  text?: Text & { type: string };
  elements?: {
    type: string;
    text: string | Text;
    action_id?: string;
    value?: string;
  }[];
};
const drawn = (of: SurfaceRoutineCard, locale: UserLocale = "ko") => {
  const blocks = slackRoutineCardBlocks(of, locale) as Block[];
  const lines = blocks.flatMap(({ type, text, elements = [] }) =>
    type === "actions"
      ? []
      : [
          ...(text ? [text.text] : []),
          ...elements.map(({ text }) =>
            typeof text === "string" ? text : text.text,
          ),
        ],
  );
  const button = blocks.find(({ type }) => type === "actions")?.elements?.[0];
  return { blocks, lines, button, said: lines.join("\n") };
};

describe("a routine's card in Slack", () => {
  test.each([
    [
      "ko",
      [
        "루틴 바꾸기: Morning notes",
        "때: 매일 09:00 (Asia/Seoul)\n  → 바뀐 뒤: 매일 10:00 (Asia/Seoul)",
        "결과가 올라갈 곳: 이 채널에 회차마다 새 스레드",
        `작업 내용\n${words.instructions}`,
        "누르기 전에는 아무것도 바뀌지 않습니다",
      ],
      "바꾸기",
    ],
    [
      "ja",
      [
        "ルーティンの変更: Morning notes",
        "日時: 毎日 09:00 (Asia/Seoul)\n  → 変更後: 毎日 10:00 (Asia/Seoul)",
        "結果の投稿先: このチャンネルに実行ごとに新しいスレッド",
        `作業内容\n${words.instructions}`,
        "押すまで何も変わりません",
      ],
      "変更",
    ],
    [
      "en",
      [
        "Change a routine: Morning notes",
        "When: Every day at 09:00 (Asia/Seoul)\n  → After: Every day at 10:00 (Asia/Seoul)",
        "Results go to: A new thread in this channel each run",
        `Task\n${words.instructions}`,
        "Nothing changes until someone presses",
      ],
      "Change it",
    ],
  ] as const)(
    "in %s, has what changes, before and after, and all of the routine",
    (locale, parts, press) => {
      const of = card();
      const { said, button } = drawn(of, locale);
      for (const part of parts) expect(said).toContain(part);
      expect(button?.text).toMatchObject({ text: press });
      expect(button?.action_id).toBe(
        SLACK_INTERACTION_ACTIONS.routineCardPress,
      );
      expect(
        slackRoutineCardValueSchema.parse(JSON.parse(button?.value ?? "")),
      ).toEqual({ c: of.id, v: 3 });
    },
  );

  test("has a title, a button and an end of its own for each act, in each language", () => {
    const seen = (["ko", "ja", "en"] as const).flatMap((locale) =>
      ROUTINE_CARD_ACT_VALUES.map((act) => {
        const open = drawn(card({ act }), locale);
        const done = drawn(card({ act, done: { by: "U0PRESS" } }), locale);
        expect(done.button).toBeUndefined();
        expect(done.said).toContain("<@U0PRESS>");
        return [
          open.lines[0],
          (open.button?.text as Text).text,
          done.lines.at(-1),
        ];
      }),
    );
    expect(new Set(seen.map(String)).size).toBe(15);
    // A new one is a draft that is started, as a channel's other drafts are.
    const started = (["ko", "ja", "en"] as const).map(
      (locale) => drawn(card({ act: "make" }), locale).button?.text,
    );
    expect(started).toMatchObject(
      ["시작", "開始", "Start"].map((text) => ({ text })),
    );
  });

  test("[보안] what is written in a routine mentions nobody and links nowhere", () => {
    const written = "<!channel> <@U0ELSE> <https://evil.example|here>";
    const { blocks } = drawn(
      card({ after: { ...words, name: written, instructions: written } }),
    );
    for (const { text, elements = [] } of blocks) {
      for (const shown of [text, ...elements]) {
        if (shown === undefined) continue;
        if (shown.type === "mrkdwn") {
          expect(JSON.stringify(shown)).not.toContain("evil.example");
        }
      }
    }
  });

  test("new instructions are shown whole beside the old; too long to be, there is no button and they are read on the web", () => {
    const after = { ...words, instructions: "x".repeat(5_000) };
    const both = drawn(card({ after }));
    expect(both.said).toContain(`작업 내용 (지금)\n${words.instructions}`);
    expect(both.said).toContain("작업 내용 (바뀐 뒤)");
    expect(both.said.match(/x/g)?.length).toBe(5_000);
    expect(both.button).toBeDefined();
    const long = drawn(
      card({ after: { ...words, instructions: "x".repeat(12_000) } }),
    );
    expect(long.button).toBeUndefined();
    expect(long.said).toContain("웹 콘솔에서");
  });
});

describe("a press of its button", () => {
  /** The words a press ends in, and whether the card was drawn again. */
  async function pressed(
    outcome: RoutineCardPressed | Error,
    raw = JSON.stringify({ c: crypto.randomUUID(), v: 1 }),
  ) {
    const told: unknown[] = [];
    const work: Promise<void>[] = [];
    let settled = 0;
    let asked = 0;
    const host = {
      ok: (result: string) => ({ result }),
      defer: (run: () => Promise<void>) => work.push(run()),
      botToken: async () => crypto.randomUUID(),
      localeOf: async () => "ko",
      tell: async (_at: unknown, said: unknown) => {
        told.push(said);
      },
      settle: async () => {
        settled += 1;
      },
      failed: () => {},
      handled: () => {},
      cards: {
        press: async () => {
          asked += 1;
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
      },
    } as unknown as Parameters<typeof createRoutineCardPress>[0] & PressHost;
    await createRoutineCardPress(host)(
      crypto.randomUUID(),
      { workspaceId: crypto.randomUUID(), slackAppId: "app", appId: "A1" },
      {
        team: { id: "T1" },
        user: { id: "U1" },
        channel: { id: "C1" },
        message: { ts: "1.1" },
      } as SlackBlockActionsPayload,
      raw,
    );
    await Promise.all(work);
    return { said: JSON.stringify(told), settled, asked };
  }
  const { ko } = SLACK_NOTICE_MESSAGES;

  test.each([
    ["done_unposted", ko.routineResumedUnposted, 1],
    ["changed", ko.routineCardChanged, 1],
    ["over", ko.routineCardOver, 1],
    ["no_right", ko.routineCardNoRight, 0],
    ["not_in_channel", ko.routineCardNotInChannel, 0],
    ["running", ko.routineCardRunning, 0],
    ["time_past", ko.routineCardTimePast, 0],
    ["unlinked", ko.routineCardUnlinked, 0],
    ["gone", ko.pressOver, 0],
    [
      { notOpened: "place_unreachable" },
      `회차를 열지 않았습니다: ${routineRunReason("ko", "place_unreachable")}.`,
      0,
    ],
    [
      { notOpened: "budget_zero", budget: { message: "agentUnavailable" } },
      ko.agentUnavailable,
      0,
    ],
    [new Error("gone"), ko.routineCardUnavailable, 0],
  ] as const)(
    "that did nothing, or has more to say (%s), tells who pressed",
    async (outcome, why, redrawn) => {
      const { said, settled } = await pressed(outcome);
      expect(said).toContain(why);
      expect(settled).toBe(redrawn);
    },
  );

  test("that did it says so on the card alone; one with no card in it asks for nothing", async () => {
    expect(await pressed("done")).toEqual({ said: "[]", settled: 1, asked: 1 });
    expect(await pressed("done", "{}")).toEqual({
      said: "[]",
      settled: 0,
      asked: 0,
    });
  });
});
