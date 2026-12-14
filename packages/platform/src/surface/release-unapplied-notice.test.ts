import { expect, test } from "bun:test";
import { RELEASE_UNAPPLIED_REASONS } from "@werft-ai/contracts";
import { releaseUnappliedNoticeText } from "./release-unapplied-notice.ts";

test("the notice names the agent, says why its settings did not apply, and that the conversation carries on", () => {
  expect(releaseUnappliedNoticeText("ko", "리뷰어", "model_removed")).toBe(
    "에이전트 리뷰어의 설정이 바뀌었지만 이 대화에는 적용하지 못했어요(새 설정의 모델이 연결의 사용할 모델에서 빠졌어요). 앞 설정으로 계속해요.",
  );
  expect(
    releaseUnappliedNoticeText("ja", "Reviewer", "credential_unbound"),
  ).toBe(
    "エージェント Reviewer の設定が変わりましたが、この会話には適用できませんでした(新しい設定が使う認証情報がエージェントに紐づいていません)。前の設定で続けます。",
  );
  // A reader whose language is not known reads English.
  expect(
    releaseUnappliedNoticeText(null, "Reviewer", "connection_missing"),
  ).toBe(
    "The settings of agent Reviewer changed, but could not be applied to this conversation (the model connection of the new settings is disabled or gone). It carries on with the settings it had.",
  );
});

test("every reason has its own words in each language", () => {
  for (const locale of ["ko", "ja", "en"] as const) {
    const texts = RELEASE_UNAPPLIED_REASONS.map((reason) =>
      releaseUnappliedNoticeText(locale, "Reviewer", reason),
    );
    expect(new Set(texts).size).toBe(RELEASE_UNAPPLIED_REASONS.length);
  }
});
