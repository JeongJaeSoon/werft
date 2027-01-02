import { describe, expect, test } from "bun:test";
import { LINK_MESSAGES } from "./linked-accounts.ts";

describe("LINK_MESSAGES", () => {
  test("menu paths use '>' like the console catalog and the docs", () => {
    // The console shows these server messages as they are, so a "›" here reads
    // as a different menu than the one the sidebar names.
    const texts = Object.entries(LINK_MESSAGES).map(([key, message]) => [
      key,
      typeof message === "function" ? message("workspace") : message,
    ]);
    // A guard that sees no messages would pass for the wrong reason.
    expect(texts.length).toBeGreaterThan(5);
    const withChevron = texts
      .filter(([, text]) => text?.includes("›"))
      .map(([key]) => key);
    expect(withChevron).toEqual([]);
  });

  test("people who cannot link are sent to a workspace owner", () => {
    expect(LINK_MESSAGES.signInRequired).toBe(
      "웹에 로그인한 뒤 다시 열어 주세요. 계정이 없으면 오너에게 초대를 요청하세요.",
    );
    expect(LINK_MESSAGES.notInstalled).toBe(
      "이 워크스페이스에는 아직 Slack이 설치되지 않았습니다. 오너에게 문의하세요.",
    );
    expect(LINK_MESSAGES.taken).toBe(
      "이 Slack 계정은 다른 사용자에게 연결돼 있습니다. 오너에게 문의하세요.",
    );
    expect(LINK_MESSAGES.githubTaken).toBe(
      "이 GitHub 계정은 다른 사용자에게 연결돼 있습니다. 오너에게 문의하세요.",
    );
    expect(LINK_MESSAGES.githubUnset).toBe(
      "오너가 워크스페이스 설정 > 연결 > GitHub에서 사용자 연결을 켜야 GitHub 계정을 연결할 수 있습니다.",
    );
  });
});
