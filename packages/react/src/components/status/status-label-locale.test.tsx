import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

import type { Locale } from "../../messages/index.ts";
import { WerftProvider } from "../../provider.tsx";
import type { StatusAxis } from "./vocabulary.ts";

const { render } = await setupDom();
const { StatusLabel } = await import("./status-label.tsx");
const { ReceiptLink } = await import("../receipt/receipt-link.tsx");

// [axis, state, ko, en, ja]: what a call without `label` shows.
const LABELS: readonly (readonly [
  StatusAxis,
  string,
  string,
  string,
  string,
])[] = [
  ["session", "queued", "대기 중", "Queued", "待機中"],
  ["session", "running", "진행 중", "In progress", "進行中"],
  ["session", "needs_input", "답변 대기", "Waiting for an answer", "回答待ち"],
  ["session", "idle", "쉬는 중", "Idle", "入力待ち"],
  ["session", "failed", "실패", "Failed", "失敗"],
  ["session", "stopped", "멈춤", "Stopped", "停止"],
  ["session", "needs_approval", "승인 대기", "Awaiting approval", "承認待ち"],
  [
    "session",
    "cut_off",
    "하던 일이 끊김",
    "Cut off mid-work",
    "作業が途中で中断",
  ],
  ["session", "finished", "마침", "Done", "完了"],
  ["admission", "active", "열림", "Open", "受付中"],
  ["admission", "pausing", "일시 정지 중", "Pausing", "一時停止中"],
  ["admission", "paused", "일시 정지됨", "Paused", "一時停止済み"],
  ["admission", "resuming", "복원 중", "Resuming", "再開中"],
  ["admission", "stopping", "종료 중", "Ending", "終了中"],
  ["admission", "stopped", "종료됨", "Ended", "終了済み"],
  ["admission", "recovery_required", "복구 필요", "Needs recovery", "要復旧"],
  ["admission", "closing", "보관 중", "Archiving", "アーカイブ中"],
  ["admission", "closed", "보관됨", "Archived", "アーカイブ済み"],
  ["turn", "queued", "대기 중", "Queued", "待機中"],
  ["turn", "running", "작업 중", "Working", "作業中"],
  ["turn", "needs_input", "답변 대기", "Waiting for an answer", "回答待ち"],
  ["turn", "completed", "완료", "Completed", "完了"],
  ["turn", "failed", "실패", "Failed", "失敗"],
  ["turn", "interrupted", "중단됨", "Interrupted", "中断"],
  ["turn", "cancelled", "취소됨", "Cancelled", "キャンセル済み"],
  ["turn", "outcome_unknown", "결과 미확정", "Outcome unknown", "結果未確定"],
  ["receipt", "accepted", "접수됨", "Accepted", "受付済み"],
  ["receipt", "succeeded", "확정됨", "Confirmed", "確定済み"],
  ["receipt", "failed", "실패", "Failed", "失敗"],
  ["receipt", "unknown", "결과 미확정", "Outcome unknown", "結果未確定"],
  ["execution", "pending", "준비 중", "Preparing", "準備中"],
  ["execution", "running", "실행 중", "Running", "実行中"],
  ["execution", "suspended", "멈춤", "Suspended", "停止"],
  ["execution", "terminating", "정리 중", "Shutting down", "終了処理中"],
  ["execution", "terminated", "정리됨", "Shut down", "終了処理済み"],
  ["execution", "unknown", "상태 미확인", "State unknown", "状態不明"],
];

// [axis, ko, en, ja]: the axis name a screen reader hears first.
const AXIS_NAMES: readonly (readonly [StatusAxis, string, string, string])[] = [
  ["session", "작업", "Work", "作業"],
  ["admission", "세션", "Session", "セッション"],
  ["turn", "턴", "Turn", "ターン"],
  ["receipt", "접수", "Receipt", "受付"],
  ["execution", "실행", "Execution", "実行"],
];

function inLocale(locale: Locale, node: ReactNode) {
  return render(
    <WerftProvider
      client={{} as ApiClient}
      locale={locale}
      renderLink={({ children }) => <>{children}</>}
    >
      {node}
    </WerftProvider>,
  );
}

describe("label 없이 부른 상태 라벨은 화면 언어로 나온다", () => {
  const shownLabels = (locale: Locale) => {
    const { container } = inLocale(
      locale,
      LABELS.map(([axis, state]) => (
        <StatusLabel
          key={`${axis}.${state}`}
          axis={axis}
          state={state as never}
        />
      )),
    );
    return [...container.querySelectorAll(".werft-status__text")].map(
      (node) => node.textContent,
    );
  };
  const heardAxes = (locale: Locale) => {
    const { container } = inLocale(
      locale,
      AXIS_NAMES.map(([axis]) => (
        <StatusLabel key={axis} axis={axis} state={"x" as never} />
      )),
    );
    return [...container.querySelectorAll(".werft-visually-hidden")].map(
      (node) => node.textContent,
    );
  };

  test("ko: 상태마다 그 언어의 문구", () => {
    expect(shownLabels("ko")).toEqual(LABELS.map((row) => row[2]));
  });
  test("en: 상태마다 그 언어의 문구", () => {
    expect(shownLabels("en")).toEqual(LABELS.map((row) => row[3]));
  });
  test("ja: 상태마다 그 언어의 문구", () => {
    expect(shownLabels("ja")).toEqual(LABELS.map((row) => row[4]));
  });
  test("ko: 숨긴 축 이름도 그 언어", () => {
    expect(heardAxes("ko")).toEqual(AXIS_NAMES.map((row) => `${row[1]}: `));
  });
  test("en: 숨긴 축 이름도 그 언어", () => {
    expect(heardAxes("en")).toEqual(AXIS_NAMES.map((row) => `${row[2]}: `));
  });
  test("ja: 숨긴 축 이름도 그 언어", () => {
    expect(heardAxes("ja")).toEqual(AXIS_NAMES.map((row) => `${row[3]}: `));
  });

  test("갱신 지연 표시도 화면 언어로 나온다", () => {
    const { container } = inLocale(
      "en",
      <StatusLabel axis="turn" state="running" stale={true} />,
    );
    const stale = container.querySelector(".werft-status__stale");
    expect(stale?.textContent).toBe("Out of date");
    expect(stale?.getAttribute("title")).toBe("This is the last value seen");
  });

  test("ReceiptLink의 상태 문구도 화면 언어로 나온다", () => {
    const { container } = inLocale(
      "ja",
      <ReceiptLink receiptId="rcpt_1" status="succeeded" href="/r/rcpt_1" />,
    );
    expect(
      container.querySelector(".werft-receipt-link__status")?.textContent,
    ).toBe("確定済み");
  });

  test("지원하지 않는 locale은 한국어로 나온다(빈 글자 없음)", () => {
    const { container } = inLocale(
      "fr" as Locale,
      <StatusLabel axis="turn" state="running" stale={true} />,
    );
    expect(container.querySelector(".werft-status__text")?.textContent).toBe(
      "작업 중",
    );
    expect(container.querySelector(".werft-visually-hidden")?.textContent).toBe(
      "턴: ",
    );
    expect(container.querySelector(".werft-status__stale")?.textContent).toBe(
      "갱신 지연",
    );
  });

  test("같은 hook을 쓰는 ReceiptLink도 지원하지 않는 locale에서 한국어", () => {
    const { container } = inLocale(
      "fr" as Locale,
      <ReceiptLink receiptId="rcpt_1" status="failed" href="/r/rcpt_1" />,
    );
    expect(
      container.querySelector(".werft-receipt-link__text")?.textContent,
    ).toBe("접수 내역");
    expect(
      container.querySelector(".werft-receipt-link__status")?.textContent,
    ).toBe("실패");
  });

  test("provider 밖에서는 한국어로 나온다", () => {
    const { container } = render(
      <StatusLabel axis="receipt" state="accepted" />,
    );
    expect(container.querySelector(".werft-status__text")?.textContent).toBe(
      "접수됨",
    );
  });
});
