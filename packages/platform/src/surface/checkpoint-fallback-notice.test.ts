import { expect, test } from "bun:test";
import { DEFAULT_USER_LOCALE, USER_LOCALE_VALUES } from "@werft-ai/contracts";
import { checkpointFallbackNoticeText } from "./checkpoint-fallback-notice.ts";

test("the thread hears, in every language, the agent's name and that the session goes on", () => {
  for (const locale of USER_LOCALE_VALUES) {
    expect(checkpointFallbackNoticeText(locale, "helper")).toContain("helper");
  }
  expect(checkpointFallbackNoticeText(null, "helper")).toBe(
    checkpointFallbackNoticeText(DEFAULT_USER_LOCALE, "helper"),
  );
});

// Slack notices speak 해요체; tests/korean-copy.test.ts (합니다체) covers
// the console's screens, not the thread.
test("the Korean notice is in 해요체", () => {
  const text = checkpointFallbackNoticeText("ko", "helper");
  for (const sentence of text.split(/(?<=\.)\s+/)) {
    expect(sentence).toMatch(/요\.$/);
  }
  expect(text).not.toMatch(/(니다|십시오)/);
});

test("the Korean notice calls a checkpoint what the console calls it", () => {
  const text = checkpointFallbackNoticeText("ko", "helper");
  expect(text).toContain("마지막 체크포인트");
  expect(text).toContain("그 전 체크포인트");
  expect(text).not.toContain("checkpoint");
});

test("the Japanese notice calls a checkpoint what the console calls it", () => {
  const text = checkpointFallbackNoticeText("ja", "helper");
  expect(text).toContain("最後のチェックポイント");
  expect(text).toContain("その前のチェックポイント");
  expect(text).not.toContain("checkpoint");
});
