import { describe, expect, test } from "bun:test";
import {
  CALLER_LIMIT_DIMENSION_VALUES,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";

import { sessionsEn, sessionsJa, sessionsKo } from "./sessions.ts";

const CATALOGS = [
  { name: "ko", catalog: sessionsKo, optional: " (선택)" },
  { name: "en", catalog: sessionsEn, optional: " (optional)" },
  { name: "ja", catalog: sessionsJa, optional: "(任意)" },
] as const;

describe("권한 요청의 거부 문구", () => {
  for (const { name, catalog, optional } of CATALOGS) {
    test(`${name}: 버튼 이름은 버튼의 낱말로 시작한다`, () => {
      expect(catalog["session.answer.denyFor"]).toBe(
        `${catalog["session.answer.deny"]}: {tool} · {session}`,
      );
    });

    test(`${name}: 이유 칸은 적지 않아도 된다고 라벨에 적는다`, () => {
      const label = catalog["session.answer.denyReason"];
      expect(label.endsWith(optional)).toBe(true);
    });
  }

  // English says the form's parts in other words ("Why deny?", "Send
  // denial"), so only Korean and Japanese share the button's word with them.
  for (const { name, catalog } of [
    { name: "ko", catalog: sessionsKo },
    { name: "ja", catalog: sessionsJa },
  ]) {
    test(`${name}: 거부 폼의 라벨과 보내기 버튼도 버튼과 같은 낱말로 시작한다`, () => {
      const word = catalog["session.answer.deny"];
      expect(catalog["session.answer.denyReason"].startsWith(word)).toBe(true);
      expect(catalog["session.answer.denySubmit"].startsWith(word)).toBe(true);
    });
  }
});

// Slack tells the requester the same words; the web bundle takes no
// contracts value, so the two catalogs are held equal here. Korean on the web
// ends in 합니다체 where Slack ends in 해요체 (tests/korean-copy.test.ts).
const inWebVoice = (locale: string, text: string) =>
  locale === "ko" ? text.replace(/없어요$/, "없습니다") : text;

const SLACK_CALLER_LIMITED = {
  repository: "callerLimitedRepository",
  credential: "callerLimitedCredential",
  mcp_server: "callerLimitedMcpServer",
  tool: "callerLimitedTool",
} as const;

describe("호출자 제한에 막힌 턴의 문구", () => {
  for (const { name, catalog } of CATALOGS) {
    test(`${name}: 제한마다 Slack 안내와 같다(ko는 끝말 없어요를 없습니다로 바꿔 비교)`, () => {
      for (const dimension of CALLER_LIMIT_DIMENSION_VALUES) {
        expect(catalog[`session.callerLimited.${dimension}`]).toBe(
          inWebVoice(
            name,
            SLACK_NOTICE_MESSAGES[name][SLACK_CALLER_LIMITED[dimension]],
          ),
        );
      }
    });
  }
});
