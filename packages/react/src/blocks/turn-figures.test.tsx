import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type { TurnContext, TurnSummary } from "@werft-ai/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WerftProvider } from "../provider.tsx";
import {
  contextGauge,
  formatTokenCount,
  SessionContextMeter,
  TurnFigures,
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
  slack_permalink: null,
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
