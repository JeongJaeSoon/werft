import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type { TurnContext, TurnSummary } from "@werft-ai/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WerftProvider } from "../provider.tsx";
import {
  contextGauge,
  formatSpan,
  formatTokenCount,
  SessionContextMeter,
  TurnFigures,
  timingParts,
} from "./turn-figures.tsx";

function render(node: ReactNode, locale: "ko" | "en" | "ja" = "ko") {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={{} as ApiClient}
        locale={locale}
        renderLink={({ children }) => <a href="/">{children}</a>}
      >
        {node}
      </WerftProvider>
    </QueryClientProvider>,
  ).replace(/<!-- -->/g, "");
}

// What the pinned engine reports for claude-sonnet-5 from a session's second
// turn on: a 1M model window, and a smaller window of its own where it
// summarizes. A first turn can report a larger max, so its gauge reads lower.
const SONNET_5: TurnContext = {
  tokens: 340_000,
  window: 1_000_000,
  model: "claude-sonnet-5",
  compacted_from_tokens: null,
  compaction: { threshold_tokens: 367_000, max_tokens: 400_000 },
};

const turn = (fields: Partial<TurnSummary>): TurnSummary => ({
  turn_id: "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b02",
  session_id: "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01",
  status: "completed",
  message: "go",
  channel: "web",
  created_by: null,
  requester: null,
  routine: null,
  slack_permalink: null,
  slack_channel: null,
  source_deleted_at: null,
  terminal_reason: null,
  prepended_turn_id: null,
  checkpoint_revision: null,
  context: null,
  timing: null,
  created_at: "2026-12-03T01:00:00.000Z",
  started_at: "2026-12-03T01:00:01.000Z",
  ended_at: "2026-12-03T01:02:14.000Z",
  ...fields,
});

describe("the session's context against where the engine summarizes", () => {
  test("a claude-sonnet-5 turn at 340,000 warns, against the engine's 400k window and not the model's 1M", () => {
    expect(contextGauge(SONNET_5)).toEqual({
      tokens: 340_000,
      max: 400_000,
      percent: 85,
      warn: true,
    });
    // Measured against the model's window it would not.
    expect(contextGauge({ ...SONNET_5, compaction: null }).warn).toBe(false);

    const html = render(
      <SessionContextMeter turns={[turn({ context: SONNET_5 })]} />,
    );
    expect(html).toContain("85% · 340k/400k");
    expect(html).toContain("곧 앞부분을 요약합니다.");
    expect(html).toContain('aria-valuemax="400000"');
  });

  test("the warning comes at 90% of the threshold, and at 85% of the window without one", () => {
    const below = { ...SONNET_5, tokens: 330_299 };
    expect(contextGauge(below).warn).toBe(false);
    expect(contextGauge({ ...below, tokens: 330_300 }).warn).toBe(true);
    const noThreshold = {
      ...SONNET_5,
      compaction: { threshold_tokens: null, max_tokens: 400_000 },
    };
    expect(contextGauge({ ...noThreshold, tokens: 339_999 }).warn).toBe(false);
    expect(contextGauge({ ...noThreshold, tokens: 340_000 }).warn).toBe(true);
  });

  test("a turn that made no call of its own shows the context as unknown, never as 0", () => {
    const failed = turn({
      status: "failed",
      terminal_reason: "api_error",
      context: null,
      timing: {
        queued_ms: 210,
        startup_ms: 1502,
        model_ms: 2090,
        tool_ms: 0,
        approval_wait_ms: 0,
        finishing_ms: 234,
        total_ms: 4036,
      },
    });
    const head = render(
      <SessionContextMeter turns={[turn({ context: SONNET_5 }), failed]} />,
    );
    expect(head).toContain("컨텍스트: 알 수 없음");
    expect(head).not.toContain("%");
    expect(head).not.toContain('role="meter"');
    expect(render(<TurnFigures turn={failed} />)).toContain("토큰 알 수 없음");
  });

  test("nothing before a turn has ended", () => {
    const running = turn({ ended_at: null, status: "running" });
    expect(render(<SessionContextMeter turns={[running]} />)).toBe("");
    expect(render(<SessionContextMeter turns={undefined} />)).toBe("");
  });
});

// The six parts in their order, with the total a server sends for them: no
// part counted below zero takes from it.
const timingOf = ([
  queued_ms = 0,
  startup_ms = 0,
  model_ms = 0,
  tool_ms = 0,
  approval_wait_ms = 0,
  finishing_ms = 0,
]: readonly number[]) => {
  const parts = {
    queued_ms,
    startup_ms,
    model_ms,
    tool_ms,
    approval_wait_ms,
    finishing_ms,
  };
  const total_ms = Object.values(parts).reduce(
    (sum, ms) => sum + Math.max(0, ms),
    0,
  );
  return { ...parts, total_ms };
};

const secondsOf = (ms: readonly number[]) =>
  timingParts(timingOf(ms)).parts.map((part) => part.seconds);

function mulberry32(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("one turn's figures", () => {
  test("its size, the summary it made, and its six parts with the total and the longest", () => {
    const html = render(
      <TurnFigures
        turn={turn({
          context: {
            ...SONNET_5,
            tokens: 124_000,
            compacted_from_tokens: 380_000,
          },
          timing: {
            queued_ms: 1_000,
            startup_ms: 2_000,
            model_ms: 30_000,
            tool_ms: 90_000,
            approval_wait_ms: 0,
            finishing_ms: 11_000,
            total_ms: 134_000,
          },
        })}
      />,
    );
    expect(html).toContain("토큰 124k · 앞부분 요약함");
    expect(html).toContain("총 2분 14초 · 가장 긴 단계: 도구 1분 30초");
    // A part that took no time draws no segment, but is still listed.
    expect(html.match(/data-part="/g)).toHaveLength(5);
    expect(html).toContain("승인 대기 0초");
  });

  test("from 10 seconds the parts read in whole seconds that add up to the total read the same way", () => {
    const cases = [
      // Read down one by one, these parts come to 13 of a 14.777 s turn.
      [[188, 13_436, 579, 94, 0, 480], 15],
      [[20_300, 0, 39_300, 0, 0, 0], 60],
      [[0, 0, 400, 0, 3_600_100, 0], 3601],
      // Added up as seconds in floating point, these come to just under x.5.
      [[4235, 4345, 4615, 3138, 2083, 84], 19],
      [[-33, 10_999, 499, 1, -816, 1], 12],
    ] as const;
    for (const [ms, seconds] of cases) {
      const { parts, total } = timingParts(timingOf(ms));
      expect(total.seconds).toBe(seconds);
      expect(parts.reduce((sum, part) => sum + part.seconds, 0)).toBe(seconds);
    }
    expect(formatSpan(3601, "ko")).toBe("1시간 1초");

    const html = render(
      <TurnFigures
        turn={turn({ timing: timingOf([188, 13_436, 579, 94, 0, 480]) })}
      />,
    );
    expect(html).toContain("총 15초 · 가장 긴 단계: 시작 13초");
    for (const part of [
      "대기 1초 미만",
      "시작 13초",
      "모델 1초",
      "도구 1초 미만",
      "승인 대기 0초",
      "마무리 1초",
    ]) {
      expect(html).toContain(part);
    }
  });

  test("of parts that lost the same, the earlier ones take the seconds left", () => {
    expect(secondsOf([10_500, 500])).toEqual([11, 0, 0, 0, 0, 0]);
    expect(secondsOf([10_500, 500, 500, 500, 500, 500])).toEqual([
      11, 1, 1, 0, 0, 0,
    ]);
    // 0.4 s lost by both, which floating-point seconds would tell apart.
    expect(secondsOf([11_400, 400, 200])).toEqual([12, 0, 0, 0, 0, 0]);
  });

  test("under 10 seconds each part reads its own value in tenths", () => {
    expect(secondsOf([500, 500])).toEqual([0.5, 0.5, 0, 0, 0, 0]);
    expect(secondsOf([100, 100, 100, 100, 100])).toEqual([
      0.1, 0.1, 0.1, 0.1, 0.1, 0,
    ]);
    // 1.45 is held as just under it, and still reads up.
    expect(secondsOf([1450])).toEqual([1.5, 0, 0, 0, 0, 0]);

    const html = render(
      <TurnFigures turn={turn({ timing: timingOf([1400, 400, 200]) })} />,
    );
    expect(html).toContain("총 2.0초 · 가장 긴 단계: 대기 1.4초");
    for (const part of [
      "대기 1.4초",
      "시작 0.4초",
      "모델 0.2초",
      "도구 0.0초",
    ]) {
      expect(html).toContain(part);
    }
  });

  test("under 10 seconds, time that rounds to no tenth is not read as none", () => {
    const timing = timingOf([49, 50, -500]);
    for (const [locale, words] of [
      ["ko", ["대기 0.1초 미만", "시작 0.1초", "모델 0.0초", "총 0.1초"]],
      ["en", ["<0.1 s", "0.1 s", "0.0 s"]],
      ["ja", ["0.1秒未満", "0.1秒", "0.0秒"]],
    ] as const) {
      const html = render(
        <TurnFigures turn={turn({ timing })} />,
        locale,
      ).replaceAll("&lt;", "<");
      for (const word of words) expect(html).toContain(word);
    }
  });

  test("a total that would read 10.0 reads in whole seconds", () => {
    const read = (ms: number) =>
      render(<TurnFigures turn={turn({ timing: timingOf([ms]) })} />);
    expect(read(9_949)).toContain("총 9.9초 · 가장 긴 단계: 대기 9.9초");
    for (const ms of [9_950, 9_999, 10_000, 10_049]) {
      expect(read(ms)).toContain("총 10초 · 가장 긴 단계: 대기 10초");
    }
  });

  test("on 12,000 seeded turns from 10 seconds, half ending on a half second, the parts add up to the total and each stays within a second", () => {
    const random = mulberry32(20262663);
    const below = (n: number) => Math.floor(random() * n);
    const value = () =>
      [0, 1, 499, 500, 999, 3_600_000 + below(7_200_000), below(100_000)][
        below(7)
      ] as number;
    const mismatches: number[][] = [];
    for (let i = 0; i < 12_000; i++) {
      const halfSecond = i >= 6_000;
      const ms = Array.from({ length: 6 }, () =>
        !halfSecond && below(8) === 0 ? -below(2_000) : value(),
      );
      if (halfSecond) {
        const rest = ms.slice(0, 5).reduce((sum, part) => sum + part, 0);
        ms[5] = below(60) * 1000 + ((1500 - (rest % 1000)) % 1000);
      }
      // Lifts the turn out of the range read in tenths, on the same fraction.
      ms[2] = Math.max(0, ms[2] as number) + 10_000;
      if (halfSecond) ms[5] = (ms[5] as number) % 60_000;
      const { total_ms } = timingOf(ms);
      if (halfSecond) expect(total_ms % 1000).toBe(500);
      const { parts, total } = timingParts(timingOf(ms));
      const sum = parts.reduce((all, part) => all + part.seconds, 0);
      if (
        total.seconds !== Math.floor((total_ms + 500) / 1000) ||
        sum !== total.seconds ||
        parts.some(
          (part) =>
            Math.abs(part.seconds * 1000 - Math.max(0, part.ms)) >= 1000,
        )
      ) {
        mismatches.push(ms);
      }
    }
    expect(mismatches).toHaveLength(0);
  });

  test("on 12,000 seeded turns under 10 seconds, each part reads its own value rounded to a tenth", () => {
    const random = mulberry32(7340021);
    const below = (n: number) => Math.floor(random() * n);
    const value = () =>
      [0, 1, 49, 50, 500, 1450, below(1_650)][below(7)] as number;
    const mismatches: number[][] = [];
    let checked = 0;
    for (let i = 0; i < 12_000; i++) {
      const ms = Array.from({ length: 6 }, () =>
        below(8) === 0 ? -below(2_000) : value(),
      );
      const { total_ms } = timingOf(ms);
      if (total_ms >= 9_950) continue;
      checked++;
      const { parts, total } = timingParts(timingOf(ms));
      const off = (seconds: number, real: number) =>
        Math.abs(seconds * 1000 - Math.max(0, real)) > 50 + 1e-6 ||
        Math.abs(seconds * 10 - Math.round(seconds * 10)) > 1e-6;
      if (
        off(total.seconds, total_ms) ||
        parts.some((part) => off(part.seconds, part.ms))
      ) {
        mismatches.push(ms);
      }
    }
    expect(checked).toBeGreaterThan(10_000);
    expect(mismatches).toHaveLength(0);
  });

  test("a part counted below zero draws no bar and reads as none", () => {
    const html = render(
      <TurnFigures
        turn={turn({
          timing: {
            queued_ms: 1_000,
            startup_ms: 2_000,
            model_ms: 3_000,
            tool_ms: 0,
            approval_wait_ms: 0,
            finishing_ms: -500,
            total_ms: 6_000,
          },
        })}
      />,
    );
    expect(html.match(/data-part="/g)).toHaveLength(3);
    expect(html).not.toContain('data-part="finishing_ms"');
    expect(html).not.toContain("--part-share:-");
    expect(html).toContain("마무리 0.0초");
    expect(html).toContain("총 6.0초");
  });

  test("a turn from before they were recorded says so", () => {
    expect(render(<TurnFigures turn={turn({})} />)).toContain("기록 없음");
    expect(render(<TurnFigures turn={turn({})} />, "en")).toContain(
      "Not recorded",
    );
  });

  test("token counts read short", () => {
    expect(
      [980, 1_240, 124_000, 999_499, 999_500, 1_000_000, 1_250_000].map(
        formatTokenCount,
      ),
    ).toEqual(["980", "1k", "124k", "999k", "1M", "1M", "1.3M"]);
  });
});
