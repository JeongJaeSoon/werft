import { expect, test } from "bun:test";
import {
  checkpointStorageLimitNoticeText,
  storageLimitLabel,
} from "./checkpoint-storage-limit-notice.ts";

test("names the limit as a person reads it, in each language", () => {
  const limit = 10 * 1024 ** 3;
  expect(checkpointStorageLimitNoticeText("ko", limit)).toBe(
    "저장본이 10GB를 넘어 이 작업은 자리를 계속 쓰고 있어요. 큰 파일을 커밋하거나 지우면 풀려요.",
  );
  expect(checkpointStorageLimitNoticeText("ja", limit)).toContain("10GB");
  expect(checkpointStorageLimitNoticeText("en", limit)).toContain("over 10GB");
  expect(checkpointStorageLimitNoticeText(null, limit)).toBe(
    checkpointStorageLimitNoticeText("en", limit),
  );
});

test.each([
  [10 * 1024 ** 3, "10GB"],
  [1.5 * 1024 ** 3, "1.5GB"],
  [512 * 1024 ** 2, "512MB"],
  [256 * 1024 ** 2, "256MB"],
])("%d bytes reads as %s", (bytes, label) => {
  expect(storageLimitLabel(bytes)).toBe(label);
});
