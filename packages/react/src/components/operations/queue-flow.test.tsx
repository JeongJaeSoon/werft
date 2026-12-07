import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom, setViewport } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../../provider.tsx");
const { QueueFlow } = await import("./queue-flow.tsx");
const { SlotUse } = await import("./slot-use.tsx");

function withPlatform(node: ReactNode, locale: "ko" | "en" | "ja" = "ko") {
  return render(
    <WerftProvider
      client={{} as ApiClient}
      locale={locale}
      renderLink={({ children, className }) => (
        <a href="/" className={className}>
          {children}
        </a>
      )}
    >
      {node}
    </WerftProvider>,
  );
}

const card = (view: ReturnType<typeof render>, label: string) =>
  view.getByText(label).closest("[data-slot='stat-card']");
const withoutIds = (html: string) => html.replace(/_r_\w+_/g, "id");

describe("QueueFlow", () => {
  test("끝난 턴 수와 대기 p95를 제 칸에 보인다", () => {
    const view = withPlatform(
      <QueueFlow flow={{ ended_turns: 42, claim_wait_p95_ms: 8200 }} />,
    );
    expect(card(view, "끝난 턴")?.textContent).toContain("42");
    expect(card(view, "대기 시간 p95")?.textContent).toContain("8.2초");
    expect(card(view, "대기 시간 p95")?.textContent).not.toContain("42");
    expect(view.queryByText("잴 수 없음")).toBeNull();
    expect(view.getByRole("status").textContent).toBe("");
  });

  test("1분이 넘는 p95는 분으로 읽는다", () => {
    const view = withPlatform(
      <QueueFlow flow={{ ended_turns: 3, claim_wait_p95_ms: 125_000 }} />,
    );
    expect(card(view, "대기 시간 p95")?.textContent).toContain("2분");
  });

  test("잰 턴이 없으면 0이 아니라 잴 수 없음이다", () => {
    const view = withPlatform(
      <QueueFlow flow={{ ended_turns: null, claim_wait_p95_ms: null }} />,
    );
    expect(view.getAllByText("잴 수 없음")).toHaveLength(2);
    expect(view.getAllByText("최근 1시간에 실행된 턴이 없습니다")).toHaveLength(
      2,
    );
    expect(view.container.textContent).not.toMatch(/\b0\b/);
  });

  test("처음 읽는 동안 칸은 자리를 지키고 상태 알림은 하나다", () => {
    const view = withPlatform(<QueueFlow flow={undefined} />);
    expect(view.getByText("끝난 턴")).toBeTruthy();
    expect(view.getByText("대기 시간 p95")).toBeTruthy();
    expect(view.getAllByRole("status").map((s) => s.textContent)).toEqual([
      "실행 대기열을 읽는 중",
    ]);
    expect(view.container.querySelector("[aria-busy='true']")).not.toBeNull();
  });

  test("읽지 못하면 칸 대신 error를 보인다", () => {
    const view = withPlatform(
      <QueueFlow flow={undefined} error={<p>읽지 못했습니다</p>} />,
    );
    expect(view.getByText("읽지 못했습니다")).toBeTruthy();
    expect(view.queryByText("끝난 턴")).toBeNull();
    expect(view.getByText("실행 대기열 · 최근 1시간")).toBeTruthy();
  });

  test("en·ja 문구", () => {
    const en = withPlatform(
      <QueueFlow flow={{ ended_turns: null, claim_wait_p95_ms: 900 }} />,
      "en",
    );
    expect(en.getByText("Execution queue · last hour")).toBeTruthy();
    expect(en.getByText("Not measurable")).toBeTruthy();
    expect(card(en, "Wait time p95")?.textContent).toContain("0.9");
    en.unmount();
    const ja = withPlatform(
      <QueueFlow flow={{ ended_turns: 5, claim_wait_p95_ms: null }} />,
      "ja",
    );
    expect(ja.getByText("実行キュー · 直近1時間")).toBeTruthy();
    expect(ja.getByText("測定できません")).toBeTruthy();
  });

  test("360px에서도 같은 마크업이다(칸은 CSS grid가 한 줄로 쌓는다)", () => {
    const flow = { ended_turns: 42, claim_wait_p95_ms: 8200 };
    setViewport({ width: 360, height: 800 });
    const narrow = withPlatform(<QueueFlow flow={flow} />);
    const html = withoutIds(narrow.container.innerHTML);
    expect(html).toContain("minmax(min(100%,14rem),1fr)");
    narrow.unmount();
    setViewport({ width: 1280, height: 800 });
    const wide = withPlatform(<QueueFlow flow={flow} />);
    expect(withoutIds(wide.container.innerHTML)).toBe(html);
    wide.unmount();
  });
});

describe("SlotUse", () => {
  test("실행 중/한도와 기다리는 세션 수를 보인다", () => {
    const view = withPlatform(
      <SlotUse
        slots={{ used: 3, limit: 8, line: { waiting: 5, afterSlotReturn: 1 } }}
      />,
    );
    expect(view.getByRole("meter").getAttribute("aria-valuenow")).toBe("3");
    expect(view.getByRole("meter").getAttribute("aria-valuemax")).toBe("8");
    expect(view.container.textContent).toContain("3 / 8 사용");
    expect(view.container.textContent).toContain(
      "슬롯을 기다리는 세션 5 · 그중 슬롯을 넘겨주고 다시 기다리는 세션 1",
    );
  });

  test("옛 서버라 줄 수가 없으면 그 줄만 빠지고, 읽는 동안 meter가 없다", () => {
    const old = withPlatform(<SlotUse slots={{ used: 2, limit: 4 }} />);
    expect(old.getByRole("meter")).toBeTruthy();
    expect(old.container.textContent).not.toContain("슬롯을 기다리는 세션");
    old.unmount();
    const loading = withPlatform(<SlotUse slots={null} />);
    expect(loading.queryByRole("meter")).toBeNull();
    expect(loading.getByText("동시 실행 슬롯 · 설치 전체")).toBeTruthy();
  });
});
