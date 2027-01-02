import { describe, expect, test } from "bun:test";
import { RECEIPT_OPERATION_VALUES } from "@werft-ai/contracts";
import {
  receiptOperationEn,
  receiptOperationJa,
} from "../../messages/receipt-operations.ts";
import { RECEIPT_OPERATION_LABEL } from "./receipt-labels.ts";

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

describe("전에 쓰던 접수 이름도 화면에는 오너로 나온다", () => {
  test("ko/en/ja 문구", () => {
    expect(RECEIPT_OPERATION_LABEL.recover_owner).toBe("admin 복구");
    expect(RECEIPT_OPERATION_LABEL.bootstrap_owner).toBe("첫 오너 생성");
    expect(receiptOperationEn.recover_owner).toBe("Recover owner");
    expect(receiptOperationEn.bootstrap_owner).toBe("Create first owner");
    expect(receiptOperationJa.recover_owner).toBe("オーナーの復旧");
    expect(receiptOperationJa.bootstrap_owner).toBe("最初のオーナーの作成");
  });
});
