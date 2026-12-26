import { describe, expect, test } from "bun:test";

import {
  type CallConnection,
  cacheShare,
  connectionLine,
  failedOf,
  pastedAs,
  shortModel,
  successRate,
} from "./figures.ts";
import { intervalWords, shortNumber, whenWords } from "./format.ts";
import {
  measuredRuns,
  mergeThin,
  type Point,
  placeMarks,
  scaleTop,
  smoothPath,
} from "./graph-shape.ts";
import { MODEL_CALLS_MESSAGES } from "./messages.ts";
import { chipsOf, NO_PICKS, QUICK_RESULTS, quickOf, toggled } from "./picks.ts";

const connection = (
  connection_id: string,
  state: CallConnection["state"],
  figures: Partial<CallConnection> = {},
): CallConnection => ({
  connection_id,
  state,
  call_count: 10,
  failed_count: 0,
  first_response_p50_ms: 900,
  last_failed_at: null,
  succeeded_since: 0,
  ...figures,
});
const names = (connections: readonly CallConnection[]) =>
  connections.map(({ connection_id }) => connection_id);

describe("호출의 수", () => {
  test("사람이 멈춘 호출과 끝을 모르는 호출은 실패도 아니고 비율의 분모도 아니다", () => {
    const results = {
      succeeded: 6,
      busy: 1,
      refused: 1,
      model_error: 1,
      interrupted: 1,
      stopped: 50,
      unknown: 50,
    };
    expect(failedOf(results)).toBe(4);
    expect(successRate(results)).toBe(0.6);
    expect(successRate({ stopped: 3, unknown: 2 })).toBeNull();
    expect(successRate({})).toBeNull();
  });

  test("캐시 비율은 답의 토큰을 빼고 세고, 입력이 없으면 비율도 없다", () => {
    const tokens = { input: 20, output: 500, cache_creation: 20 };
    expect(cacheShare({ ...tokens, cache_read: 60 })).toBe(0.6);
    expect(
      cacheShare({ input: 0, output: 9, cache_creation: 0, cache_read: 0 }),
    ).toBeNull();
  });

  test("모델 이름은 클라우드가 붙인 앞부분과 회사 이름을 뺀다", () => {
    expect(shortModel("claude-haiku-5-5")).toBe("haiku-5-5");
    expect(shortModel("apac.anthropic.claude-haiku-5-5")).toBe("haiku-5-5");
    expect(shortModel("gpt-5.6-luna")).toBe("gpt-5.6-luna");
  });
});

describe("연결 상태 한 줄", () => {
  test("셋까지는 모두 이름을 쓰고, 나쁜 것이 먼저다", () => {
    const { named, problems, fine } = connectionLine([
      connection("정상", "ok"),
      connection("지연", "slow"),
      connection("붐빔", "busy"),
    ]);
    expect(names(named)).toEqual(["붐빔", "지연", "정상"]);
    expect([problems, fine]).toEqual([[], []]);
  });

  test("넷부터는 상태마다 가장 나쁜 것을 먼저 쓰고, 문제와 정상은 따로 접는다", () => {
    const { named, problems, fine } = connectionLine([
      connection("조용", "idle", { call_count: 0 }),
      connection("정상", "ok"),
      connection("붐빔 둘째", "busy", { failed_count: 3 }),
      connection("붐볐음", "recovered"),
      connection("붐빔 첫째", "busy", { failed_count: 9 }),
      connection("느림", "slow", { first_response_p50_ms: 3_000 }),
      connection("더 느림", "slow", { first_response_p50_ms: 8_000 }),
      connection("오류", "failing", { failed_count: 1 }),
    ]);
    expect(names(named)).toEqual(["붐빔 첫째", "오류", "더 느림"]);
    expect(names(problems)).toEqual(["붐빔 둘째", "느림", "붐볐음"]);
    expect(names(fine)).toEqual(["정상", "조용"]);
  });

  test("넷 가운데 문제가 하나면 그것만 이름을 쓴다", () => {
    const { named, problems, fine } = connectionLine([
      connection("가", "ok"),
      connection("나", "ok"),
      connection("다", "ok"),
      connection("라", "recovered"),
    ]);
    expect(names(named)).toEqual(["라"]);
    expect(problems).toEqual([]);
    expect(fine).toHaveLength(3);
  });
});

describe("붙여 넣은 글", () => {
  test("추적 ID는 모양만으로 가르고, 번호와 말도 나눈다", () => {
    const hex = "0af7651916cd43dd8448eb211c80319c";
    for (const trace of [hex, `00-${hex}-b7ad6b7169203331-01`]) {
      expect(pastedAs(trace)).toBe("trace");
    }
    const uuid = crypto.randomUUID();
    for (const number of [uuid, uuid.toUpperCase(), `att_${uuid}`, "req_01x"]) {
      expect(pastedAs(number)).toBe("number");
    }
    for (const short of [uuid.slice(0, 8), "00000000", "20261225"]) {
      expect(pastedAs(short)).toBe("short");
    }
    for (const words of ["", "haiku", "결제", uuid.slice(0, 7)]) {
      expect(pastedAs(words)).toBe("words");
    }
  });
});

describe("그래프의 모양", () => {
  test("눈금의 끝은 네 칸으로 떨어지고, 수는 정수 칸이다", () => {
    expect([0, 3, 58, 81, 1_133].map((n) => scaleTop(n, true))).toEqual([
      4, 4, 80, 100, 2_000,
    ]);
    expect([0, 0.3, 1.8, 5.5].map((n) => scaleTop(n, false))).toEqual([
      0.4, 0.4, 2, 8,
    ]);
  });

  test("이은 선은 두 점 사이에서 그 두 값 밖으로 나가지 않는다", () => {
    const points: Point[] = [0, 9, 10, 1, 1, 7].map((y, x) => [x * 10, y]);
    const curves = smoothPath(points).slice(1).split("C").slice(1);
    for (const [index, curve] of curves.entries()) {
      const [, y1, , y2, , y] = curve.split(",").map(Number) as number[];
      const from = points[index]?.[1] ?? 0;
      const to = points[index + 1]?.[1] ?? 0;
      expect(y).toBe(to);
      for (const control of [y1, y2]) {
        expect(control).toBeGreaterThanOrEqual(Math.min(from, to) - 0.01);
        expect(control).toBeLessThanOrEqual(Math.max(from, to) + 0.01);
      }
    }
    expect(curves).toHaveLength(5);
    expect(smoothPath([])).toBe("");
  });

  test("값이 없는 자리에서 선이 끊긴다", () => {
    const runs = measuredRuns([null, 1, 2, null, null, 0, null]);
    expect(runs.map((run) => run.map(({ index }) => index))).toEqual([
      [1, 2],
      [5],
    ]);
  });

  test("가르기에 너무 얇은 실패들은 가장 많은 것의 색 하나로 합친다", () => {
    const failures = [
      { value: 2, color: "a" },
      { value: 3, color: "b" },
      { value: 0, color: "c" },
    ];
    expect(mergeThin(failures, 0.9)).toEqual([{ value: 5, color: "b" }]);
    expect(mergeThin(failures, 1)).toEqual(failures.slice(0, 2));
  });

  test("겹칠 이름은 두지 않고, 오른쪽 끝을 넘는 이름은 안으로 민다", () => {
    expect(
      placeMarks(
        [
          { from: 380, to: 390, width: 100 },
          { from: 300, to: 310, width: 100 },
          { from: 0, to: 10, width: 100 },
        ],
        400,
      ),
    ).toEqual([290, null, 0]);
  });
});

describe("때와 수의 글", () => {
  const now = Date.parse("2026-12-16T14:16:00Z");
  const at = (time: string) => Date.parse(`2026-${time}Z`);

  test("오늘은 시각만, 다른 날은 날짜와 함께 UTC로 쓴다", () => {
    expect(whenWords(at("12-16T09:05:00"), now, "ko")).toBe("09:05");
    expect(whenWords(at("12-15T23:59:00"), now, "ko")).toBe("12월 15일 23:59");
    expect(whenWords(at("12-15T23:59:00"), now, "en")).toBe("Dec 15 23:59");
    expect(whenWords(at("12-15T23:59:00"), now, "ja")).toBe("12月15日 23:59");
  });

  test("구간은 온 날이면 날짜로, 아니면 시각으로 쓰고 지금을 넘지 않는다", () => {
    const words = (from: string, to: string) =>
      intervalWords(at(from), at(to), now, "ko");
    expect(words("12-10T00:00:00", "12-13T00:00:00")).toBe(
      "12월 10일–12월 12일",
    );
    expect(words("12-16T00:00:00", "12-17T00:00:00")).toBe("12월 16일");
    expect(words("12-16T09:00:00", "12-16T11:00:00")).toBe("09:00–11:00");
    expect(words("12-16T14:00:00", "12-16T15:00:00")).toBe("14:00–14:16");
    expect(words("12-15T23:00:00", "12-16T00:00:00")).toBe(
      "12월 15일 23:00–24:00",
    );
  });

  test("큰 수는 단위가 넘어갈 때 1000K로 쓰지 않는다", () => {
    expect(
      [999, 1_000, 999_499, 999_500, 999_500_000].map(shortNumber),
    ).toEqual(["999", "1K", "999K", "1M", "1B"]);
  });
});

describe("고른 것", () => {
  const m = MODEL_CALLS_MESSAGES.ko;

  test("실패 단추는 네 실패를 함께 고르고, 하나를 빼면 단추가 풀린다", () => {
    const failed = { ...NO_PICKS, result: QUICK_RESULTS.failed };
    expect(quickOf(failed.result)).toBe("failed");
    expect(quickOf(toggled(failed, "result", "busy").result)).toBeNull();
    expect(quickOf([])).toBe("all");
  });

  test("고른 것마다 이름과, 그것만 뺀 나머지를 준다", () => {
    const picks = {
      ...NO_PICKS,
      result: ["busy"] as const,
      connection: ["사내"],
      slow: true,
      text: "결제",
      range: { from: 0, to: 1 },
      place: { kind: "conversation", id: "c" } as const,
    };
    const chips = chipsOf(picks, undefined, "릴리스", () => "14:00–15:00", m);
    expect(chips.map(({ label }) => label)).toEqual([
      "14:00–15:00",
      "채널 #릴리스",
      "모델이 붐빔",
      "사내",
      "10초 넘게 걸림",
      "“결제”",
    ]);
    expect(chips.map(({ without }) => without)).toEqual([
      { ...picks, range: undefined },
      { ...picks, place: undefined },
      { ...picks, result: [] },
      { ...picks, connection: [] },
      { ...picks, slow: false },
      { ...picks, text: "" },
    ]);
  });
});
