import { expect, test } from "bun:test";
import {
  checkpointStorageLimitNoticeText,
  storageLimitLabel,
} from "./checkpoint-storage-limit-notice.ts";

test("names the limit as a person reads it, in each language", () => {
  const limit = 10 * 1024 ** 3;
  expect(checkpointStorageLimitNoticeText("ko", limit)).toBe(
    "저장본이 상한(전체 10GB, 커밋 256MB)을 넘어 이 작업은 자리를 계속 쓰고 있어요. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀려요. 큰 파일을 커밋했다면 그 커밋도 되돌려야 해요.",
  );
  expect(checkpointStorageLimitNoticeText("ja", limit)).toContain(
    "全体 10GB、コミット 256MB",
  );
  expect(checkpointStorageLimitNoticeText("en", limit)).toContain(
    "10GB in all, 256MB for commits",
  );
  // Committing is no way out: a commit is held to the bundle limit.
  for (const locale of ["ko", "ja", "en"] as const) {
    expect(checkpointStorageLimitNoticeText(locale, limit)).not.toMatch(
      /커밋하거나|コミットするか|Commit or/,
    );
  }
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
