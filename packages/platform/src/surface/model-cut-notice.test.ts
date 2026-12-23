import { expect, test } from "bun:test";
import { modelCutNoticeText } from "./model-cut-notice.ts";

test("a connection that is gone sends the reader to the agent's settings, in every language", () => {
  const told = (locale: "ko" | "en" | "ja") =>
    modelCutNoticeText(locale, "claude-opus-5-5", "connection_removed");
  expect(told("ko")).toContain(
    "에이전트 설정에서 다른 연결을 골라 저장한 뒤 새 세션을 시작해 주세요",
  );
  expect(told("en")).toContain(
    "choose another one in the agent's settings, save, and start a new session",
  );
  expect(told("ja")).toContain(
    "エージェントの設定で別の接続を選んで保存してから、新しいセッションを始めてください",
  );
});
