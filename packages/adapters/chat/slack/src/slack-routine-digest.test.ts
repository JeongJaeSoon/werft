import { describe, expect, test } from "bun:test";
import { slackMessageUrl, type UserLocale } from "@werft-ai/contracts";
import {
  type RoutineDigestPlace,
  type RoutineDigestRun,
  type RoutineDigestStore,
  routineDigestOf,
  type SurfaceOutboxEntry,
} from "@werft-ai/platform";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import {
  createSlackRoutineDigests,
  slackPlainWords,
  slackRoutineDigest,
} from "./slack-routine-digest.ts";

const NOW = new Date("2026-12-28T09:00:00+09:00");
const WINDOW = { start: new Date("2026-12-27T20:00:00+09:00"), end: NOW };
const CONSOLE = "https://werft.example";
const TS = "1766854800.000100";

const place = (over: Partial<RoutineDigestPlace> = {}): RoutineDigestPlace => ({
  workspaceId: "ws-1",
  agentId: "agent-1",
  slackAppId: "app-1",
  installationId: "install-1",
  teamId: "T1",
  channelId: "C0ROOM",
  locale: "ko",
  ...over,
});

const run = (over: Partial<RoutineDigestRun> = {}): RoutineDigestRun => {
  const scheduledAt = over.scheduledAt ?? new Date("2026-12-28T06:00:00+09:00");
  return {
    runId: crypto.randomUUID(),
    routineId: crypto.randomUUID(),
    name: "의존성 점검",
    kind: "task",
    schedule: { kind: "daily", time: "06:00" } as RoutineDigestRun["schedule"],
    scheduledAt,
    state: "ended",
    reason: null,
    pausedReason: null,
    startedAt: scheduledAt,
    endedAt: new Date(scheduledAt.getTime() + 5 * 60_000),
    post: { ts: TS },
    tokens: 80_000,
    costUsd: 0.12,
    answer: "올릴 패키지가 없습니다. 자세한 내용은 아래에 있습니다.",
    refused: false,
    continued: false,
    pullRequests: [],
    proposals: 0,
    ...over,
  };
};

function drawn(
  runs: RoutineDigestRun[],
  locale: UserLocale = "ko",
  names: ReadonlyMap<string, string> = new Map(),
) {
  const digest = routineDigestOf(runs, NOW);
  if (digest === null) throw new Error("no digest");
  return slackRoutineDigest({
    digest,
    window: WINDOW,
    timeZone: "Asia/Seoul",
    place: place({ locale }),
    names,
    consoleOrigin: CONSOLE,
  });
}

type Block = {
  type: string;
  text?: { text: string };
  elements?: { text: string }[];
  caption?: string;
  rows?: unknown[][];
};
/** The letters a cell shows. */
const words = (cell: unknown): string => {
  const { text, elements } = cell as { text?: string; elements?: unknown[] };
  return text ?? (elements ?? []).map(words).join("");
};
/** The message as its lines, a table as its rows. */
const lines = ({ blocks }: { blocks: unknown[] }) =>
  (blocks as Block[]).flatMap((block): (string | string[])[] =>
    block.rows
      ? [block.caption ?? "", ...block.rows.map((row) => row.map(words))]
      : [
          block.text?.text ??
            (block.elements ?? []).map(({ text }) => text).join(" | "),
        ],
  );
const link = slackMessageUrl("C0ROOM", TS);

const night = () => [
  run({
    name: "스테이징 정리",
    schedule: { kind: "weekly", days: [1], time: "06:00" as never },
    answer: "볼륨을 찾았습니다.\n실행하지 않은 작업: 볼륨 3개 삭제",
    refused: true,
    tokens: 210_000,
    costUsd: 0.34,
  }),
  run({
    name: "주간 비용 보고",
    state: "skipped",
    reason: "budget_zero",
    post: null,
    tokens: null,
    costUsd: null,
    answer: null,
    routineId: "routine-cost",
  }),
  run({
    name: "통합 시험",
    state: "open",
    scheduledAt: new Date("2026-12-28T06:50:00+09:00"),
    endedAt: null,
    tokens: 670_000,
    costUsd: null,
    answer: null,
  }),
  run(),
  run({
    name: "고치기",
    pullRequests: [{ number: 31, url: "https://github.com/acme/app/pull/31" }],
    tokens: 180_000,
    costUsd: 0.27,
    answer: "하나 고쳤습니다.",
  }),
];

describe("slackRoutineDigest", () => {
  test("what to check, the results, the costs from the dearest, the total and the hours, in that order", () => {
    const { text, blocks } = drawn(night());
    expect(text).toBe("밤사이 루틴 5개 중 2개 확인 필요");
    expect(lines({ blocks })).toEqual([
      "루틴 · 밤사이 모음",
      "밤사이 루틴 5개 중 2개 확인 필요",
      `🙋 *<${link}|스테이징 정리>* · 승인 필요\n볼륨 3개 삭제`,
      "매주 · 5분",
      `⚠️ *<${CONSOLE}/agents/agent-1/routines/routine-cost|주간 비용 보고>* · 건너뜀\n에이전트에 월 예산이 없어 건너뛰었습니다`,
      "매일 · 오전 6:00",
      "결과",
      ["루틴", "결과", "주기", "시간"],
      ["통합 시험", "실행 중", "매일", "2시간 10분"],
      ["고치기", "PR #31 하나 고쳤습니다.", "매일", "5분"],
      ["의존성 점검", "올릴 패키지가 없습니다.", "매일", "5분"],
      "비용",
      ["루틴", "토큰", "달러"],
      ["스테이징 정리", "21만", "$0.34"],
      ["고치기", "18만", "$0.27"],
      ["의존성 점검", "8만", "$0.12"],
      ["통합 시험", "67만", "금액 미상"],
      "총 114만 토큰, $0.73 + 금액 미상 1건",
      `어제 오후 8:00 ~ 오늘 오전 9:00 | <${CONSOLE}/agents/agent-1?tab=routines|실행 기록>`,
    ]);
    // It is read, not acted on: no button in it.
    expect(JSON.stringify(blocks)).not.toContain('"actions"');
    // An amount not known is letters, so that it sorts as no number.
    expect(JSON.stringify(blocks)).toContain(
      '{"type":"raw_text","text":"금액 미상"}',
    );
  });

  test("in the channel's language, an agent's own words as they are", () => {
    expect(lines(drawn(night(), "en"))).toContainEqual([
      "고치기",
      "PR #31 하나 고쳤습니다.",
      "Daily",
      "5 min",
    ]);
  });

  test("a night with nothing to check says so in its title: all done, or some at work", () => {
    expect(drawn([run(), run()]).text).toBe("밤사이 루틴 2개 모두 완료");
    expect(drawn([run(), run({ state: "open", endedAt: null })]).text).toBe(
      "밤사이 루틴 2개 중 1개 실행 중",
    );
  });

  test("a routine that ran often says how often; one with proposals links to them", () => {
    const often = { routineId: "often", name: "지표" };
    const all = lines(
      drawn([
        run(often),
        run({ ...often, state: "failed", reason: "failed", post: null }),
        run({
          ...often,
          scheduledAt: new Date("2026-12-28T07:00:00+09:00"),
          answer: "이상이 없습니다.",
        }),
        run({ name: "둘러보기", kind: "look_around", answer: null }),
        run({
          name: "찾은 것",
          kind: "look_around",
          answer: null,
          proposals: 2,
        }),
      ]),
    );
    expect(all).toContainEqual([
      "지표",
      "이상이 없습니다. (1번은 실행하지 못함)",
      "매일",
      "3회, 15분",
    ]);
    expect(all).toContainEqual([
      "찾은 것",
      "제안 보기 제안 2건을 올렸습니다.",
      "매일",
      "5분",
    ]);
    expect(all).toContainEqual([
      "둘러보기",
      "찾은 것이 없습니다.",
      "매일",
      "5분",
    ]);
  });

  test("no one is called: a person mentioned is their Werft name, or a word for someone", () => {
    const names = new Map([["U1", "Kim"]]);
    const { blocks } = drawn(
      [
        run({ answer: "<@U1>, <@U2|lee>, <!here> 확인했습니다." }),
        run({
          answer: "끝\n실행하지 않은 작업: <@U1> 초대, <!channel> 알림",
          refused: true,
        }),
      ],
      "ko",
      names,
    );
    const all = JSON.stringify(blocks);
    expect(all).not.toMatch(/<@|<!|&lt;@/);
    expect(all).toContain("@Kim, @멤버, @here 확인했습니다.");
    expect(all).toContain("@Kim 초대, @channel 알림");
    expect(
      slackPlainWords("<https://a.example|문서>, <#C1|dev>", names, "x"),
    ).toBe("문서, #dev");
  });

  test("a routine's name and its undone work are letters, never markup", () => {
    const { blocks } = drawn([
      run({
        name: "<!here> & co",
        answer: "Not done: a < b & c",
        refused: true,
      }),
    ]);
    expect(lines({ blocks })[2]).toBe(
      `🙋 *<${link}|&lt;!here&gt; &amp; co>* · 승인 필요\na &lt; b &amp; c`,
    );
  });

  test("more routines than a message takes: finished ones leave the tables, said and still in the total", () => {
    const many = [
      run({ state: "open", endedAt: null, name: "돌고 있음", answer: null }),
      ...Array.from({ length: 160 }, (_, i) =>
        run({ name: `루틴 ${i}`, answer: "가".repeat(400), costUsd: 1 }),
      ),
    ];
    const { blocks } = drawn(many);
    const tables = (blocks as Block[]).filter(({ rows }) => rows);
    expect(blocks.length).toBeLessThanOrEqual(50);
    for (const { rows = [] } of tables) {
      expect(rows.length).toBeLessThanOrEqual(100);
    }
    const shown = tables
      .flatMap(({ rows = [] }) => rows.flat())
      .map(words)
      .join("");
    expect(shown.length).toBeLessThanOrEqual(20_000);
    expect(shown).toContain("돌고 있음");
    const kept = (tables[0]?.rows?.length ?? 0) - 2;
    expect(kept).toBeGreaterThan(20);
    const said = lines({ blocks }).filter((line) => typeof line === "string");
    expect(said).toContain(
      `완료된 루틴 ${160 - kept}개는 표에 넣지 않았습니다. 합계에는 들어 있습니다.`,
    );
    expect(said.find((line) => line.startsWith("총 "))).toEndWith("$160.12");
  });

  test("more to check than a message takes are counted", () => {
    const { blocks } = drawn(
      Array.from({ length: 20 }, () =>
        run({ state: "failed", reason: "failed", answer: null }),
      ),
    );
    expect(blocks.length).toBeLessThanOrEqual(50);
    expect(lines({ blocks })).toContain(
      "확인할 루틴이 5개 더 있습니다. 실행 기록에서 볼 수 있습니다.",
    );
  });
});

describe("createSlackRoutineDigests", () => {
  function stage(over: {
    runs?: RoutineDigestRun[];
    places?: RoutineDigestPlace[];
    outsiders?: "present" | "absent" | "unknown";
    now?: Date;
    answer?: string;
    membersOnly?: boolean;
  }) {
    const rows: SurfaceOutboxEntry[] = [];
    const seen = { handled: [] as Date[], asked: [] as string[][] };
    let handledAt = new Date(0);
    const store: RoutineDigestStore = {
      on: async () => [
        {
          workspaceId: "ws-1",
          agentId: "agent-1",
          startsAt: "20:00",
          endsAt: "09:00",
          timeZone: "Asia/Seoul",
          handledAt,
        },
      ],
      runsIn: async () =>
        (over.places ?? [place()]).map((at) => ({
          place: at,
          runs: over.runs ?? [run(), run()],
        })),
      namesOf: async (_place, ids) => {
        seen.asked.push([...ids]);
        return new Map([["U1", "Kim"]]);
      },
      handled: async (_agentId, end) => {
        seen.handled.push(end);
        handledAt = end;
      },
      leftUndone: async () =>
        over.answer === undefined
          ? []
          : [
              {
                runId: "run-1",
                place: place(),
                threadTs: TS,
                answer: over.answer,
                membersOnly: over.membersOnly ?? false,
              },
            ],
    };
    const pass = createSlackRoutineDigests({
      store,
      outbox: {
        enqueue: async (entry: SurfaceOutboxEntry) => {
          rows.push(entry);
        },
      } as unknown as Parameters<typeof createSlackRoutineDigests>[0]["outbox"],
      outsidersIn: async () => over.outsiders ?? "absent",
      continueKey: (runId) => `continue:${runId}`,
      digestKey: ({ channelId }, day) => `digest:${channelId}:${day}`,
      consoleOrigin: CONSOLE,
      now: () => over.now ?? NOW,
    });
    return { rows, seen, pass };
  }

  test("one digest a channel at the top of it, for members alone, and none again that day", async () => {
    const places = [place(), place({ channelId: "C0OTHER", locale: "en" })];
    const runs = [run(), run()];
    const { rows, seen, pass } = stage({ places, runs });
    await pass(10);
    await pass(10);
    expect(
      rows.map(({ kind, channelId, threadTs, body, dedupeKey }) => ({
        kind,
        channelId,
        threadTs,
        dedupeKey,
        text: body.text,
        tells: body.tells,
        members_only: body.members_only,
        run_ids: body.run_ids,
      })),
    ).toEqual(
      places.map((at, i) => ({
        kind: "routine_notice",
        channelId: at.channelId,
        threadTs: "",
        dedupeKey: `digest:${at.channelId}:2026-12-28`,
        text: ["밤사이 루틴 2개 모두 완료", "Overnight routines all done: 2"][
          i
        ],
        tells: "routine.digest",
        members_only: true,
        run_ids: runs.map(({ runId }) => runId),
      })) as never,
    );
    expect(seen.handled).toEqual([NOW]);
  });

  test("none where a guest or another organization reads; where that is not known, it is asked again as the row is sent", async () => {
    const guests = stage({ outsiders: "present" });
    await guests.pass(10);
    expect(guests.rows).toEqual([]);
    expect(guests.seen.handled).toEqual([NOW]);
    const untold = stage({ outsiders: "unknown" });
    await untold.pass(10);
    expect(untold.rows.map(({ body }) => body.members_only)).toEqual([true]);
  });

  test("none before its hours end, past noon, or for a night that owes none", async () => {
    for (const over of [
      { now: new Date(NOW.getTime() - 60_000) },
      { now: new Date("2026-12-28T12:01:00+09:00") },
      { runs: [] },
      { runs: [run()] },
    ]) {
      const { rows, pass } = stage(over);
      await pass(10);
      expect(rows).toEqual([]);
    }
  });

  test("work a run left undone goes under its answer once, its words without mentions, with the run to continue", async () => {
    const { rows, seen, pass } = stage({
      runs: [],
      answer: "끝\n실행하지 않은 작업: <@U1> 초대",
    });
    await pass(10);
    expect(seen.asked[0]).toEqual(["U1"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "routine_notice",
      channelId: "C0ROOM",
      threadTs: TS,
      dedupeKey: "continue:run-1",
      body: {
        tells: "routine.not_done",
        text: "루틴이 하지 않은 작업이 있습니다: @Kim 초대. [이어서 시키기]를 누르면 이어서 합니다.",
        locale: "ko",
        continue_run_id: "run-1",
      },
    });
  });

  test("[보안] the line about a run kept from guests is for members alone", async () => {
    for (const membersOnly of [true, false]) {
      const { rows, pass } = stage({
        runs: [],
        answer: "Not done: post it",
        membersOnly,
      });
      await pass(10);
      expect(rows.map(({ body }) => body.members_only ?? false)).toEqual([
        membersOnly,
      ]);
    }
  });

  test("an answer that only speaks of undone work, not in its last line, gets no line", async () => {
    const { rows, pass } = stage({
      runs: [],
      answer: "Not done: nothing.\nAll is well.",
    });
    await pass(10);
    expect(rows).toEqual([]);
  });

  test("the digest and the line are made from an answer as its channel is shown it", async () => {
    const key = fakeSecret("github-pat");
    const said = (what: string) =>
      `<#C0ROOM|dev>, <#C0OTHER|plans> ${what}.\n실행하지 않은 작업: <#C0OTHER|plans>, ${key} ${what}`;
    const { rows, pass } = stage({
      runs: [
        run({ answer: said("확인") }),
        run({ answer: said("올리기"), refused: true }),
      ],
      answer: said("올리기"),
    });
    await pass(10);
    expect(rows.map(({ body }) => body.tells)).toEqual([
      "routine.not_done",
      "routine.digest",
    ]);
    for (const { body } of rows) {
      const all = JSON.stringify(body);
      expect(all).toContain("올리기");
      expect(all).not.toContain("plans");
      expect(all).not.toContain("C0OTHER");
      expect(all.includes(key.slice(-8))).toBe(false);
    }
    expect(JSON.stringify(rows[1]?.body)).toContain("#dev");
  });

  test("an answer that could not be checked is told of nowhere, and its digest goes up with the rest", async () => {
    // Past the size the check takes.
    const unchecked = `첫 문장입니다. ${"a ".repeat(9 * 1024 * 1024)}\n실행하지 않은 작업: 올리기`;
    const { rows, seen, pass } = stage({
      runs: [
        run({ name: "하나", answer: unchecked, refused: true }),
        run({ name: "둘", answer: "다 했습니다." }),
      ],
      answer: unchecked,
    });
    await pass(10);
    expect(rows.map(({ body }) => body.tells)).toEqual(["routine.digest"]);
    const all = JSON.stringify(rows[0]?.body);
    for (const told of ["하나", "둘", "다 했습니다."]) {
      expect(all.includes(told)).toBe(true);
    }
    for (const kept of ["첫 문장", "올리기"]) {
      expect(all.includes(kept)).toBe(false);
    }
    expect(seen.handled).toEqual([NOW]);
  });
});
