import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { RECEIPT_OPERATION_VALUES } from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

import type { Locale } from "../../messages/index.ts";
import {
  receiptOperationEn,
  receiptOperationJa,
} from "../../messages/receipt-operations.ts";
import { WerftProvider } from "../../provider.tsx";

const { render } = await setupDom();
const { ReceiptLink } = await import("./receipt-link.tsx");
const { ReceiptSummary, RECEIPT_OPERATION_LABEL } = await import(
  "./receipt-summary.tsx"
);

const TIMES = {
  created_at: "2026-09-21T02:15:00.000Z",
  updated_at: "2026-09-21T02:15:42.000Z",
};

// [locale, link, link id, operation, fields, created, updated]
const WORDS = [
  [
    "ko",
    "접수 내역",
    ", 접수 번호 ",
    "메시지 전송",
    ["세션", "턴", "요청"],
    "접수",
    "갱신",
  ],
  [
    "en",
    "Receipt",
    ", receipt ID ",
    "Send message",
    ["Session", "Turn", "Request"],
    "Received",
    "Updated",
  ],
  [
    "ja",
    "受付履歴",
    "、受付番号 ",
    "メッセージ送信",
    ["セッション", "ターン", "リクエスト"],
    "受付",
    "更新",
  ],
] as const;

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

describe("operation 이름은 세 언어 모두 contracts의 목록과 같다", () => {
  const expected = [...RECEIPT_OPERATION_VALUES].sort();
  for (const [locale, names] of [
    ["ko", RECEIPT_OPERATION_LABEL],
    ["en", receiptOperationEn],
    ["ja", receiptOperationJa],
  ] as const) {
    test(`${locale}: 키 집합이 같고 빈 문구가 없다`, () => {
      expect(Object.keys(names).sort()).toEqual(expected);
      for (const text of Object.values(names)) {
        expect(text.trim()).not.toBe("");
      }
    });
  }
});

describe("owner 시절 접수 이름도 화면에는 admin으로 나온다", () => {
  test("ko/en/ja 문구", () => {
    expect(RECEIPT_OPERATION_LABEL.recover_owner).toBe("admin 복구");
    expect(RECEIPT_OPERATION_LABEL.bootstrap_owner).toBe("첫 admin 생성");
    expect(receiptOperationEn.recover_owner).toBe("Recover admin");
    expect(receiptOperationEn.bootstrap_owner).toBe("Create first admin");
    expect(receiptOperationJa.recover_owner).toBe("admin の復旧");
    expect(receiptOperationJa.bootstrap_owner).toBe("最初の admin の作成");
  });
});

describe("접수 문구는 화면 언어로 나온다", () => {
  for (const [
    locale,
    link,
    linkId,
    operation,
    fields,
    created,
    updated,
  ] of WORDS) {
    test(`${locale}: ReceiptLink`, () => {
      const { container } = inLocale(
        locale,
        <ReceiptLink receiptId="rcpt_1" status="accepted" href="/r/rcpt_1" />,
      );
      expect(
        container.querySelector(".werft-receipt-link__text")?.textContent,
      ).toBe(link);
      expect(
        container.querySelector(".werft-visually-hidden")?.textContent,
      ).toBe(linkId);
    });

    test(`${locale}: ReceiptSummary의 operation과 필드 이름`, () => {
      const { container } = inLocale(
        locale,
        <ReceiptSummary
          operation="append_message"
          status="accepted"
          target={{ session_id: "s1", turn_id: "t1", request_id: "r1" }}
          timestamps={TIMES}
        />,
      );
      expect(
        container.querySelector(".werft-receipt__operation")?.textContent,
      ).toBe(operation);
      expect(
        [...container.querySelectorAll("dt")].map((n) => n.textContent),
      ).toEqual([...fields]);
      expect(
        container.querySelector(".werft-receipt__times")?.textContent,
      ).toContain(`${created} `);
      expect(
        container.querySelector(".werft-receipt__times")?.textContent,
      ).toContain(` · ${updated} `);
    });
  }

  test("사용자·대상 필드 이름도 en·ja에 한국어가 없다", () => {
    for (const locale of ["en", "ja"] as const) {
      for (const target of [
        { user_id: "u1" },
        { resource: { kind: "agent", id: "a1" } },
      ] as const) {
        const { container, unmount } = inLocale(
          locale,
          <ReceiptSummary
            operation="create_agent"
            status="succeeded"
            target={target as never}
            timestamps={TIMES}
          />,
        );
        expect(container.textContent).not.toMatch(/[가-힣]/);
        unmount();
      }
    }
  });

  test("지원하지 않는 locale은 한국어로 나온다", () => {
    const { container } = inLocale(
      "fr" as Locale,
      <ReceiptSummary
        operation="append_message"
        status="accepted"
        target={{ session_id: "s1", turn_id: null, request_id: null }}
        timestamps={TIMES}
      />,
    );
    expect(
      container.querySelector(".werft-receipt__operation")?.textContent,
    ).toBe("메시지 전송");
    expect(container.querySelector("dt")?.textContent).toBe("세션");
  });
});
