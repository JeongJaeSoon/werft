import { describe, expect, test } from "bun:test";
import {
  CALLER_LIMIT_DIMENSION_VALUES,
  presentTurnEvent,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";

import {
  githubFailuresEn,
  githubFailuresJa,
  githubFailuresKo,
} from "./github-failures.ts";
import {
  sessionFilesEn,
  sessionFilesJa,
  sessionFilesKo,
} from "./session-files.ts";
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

  // English words the field in other terms ("Why deny?"), so only Korean and
  // Japanese share the button's word with it.
  for (const { name, catalog } of [
    { name: "ko", catalog: sessionsKo },
    { name: "ja", catalog: sessionsJa },
  ]) {
    test(`${name}: 거부 이유 칸의 라벨도 버튼과 같은 낱말로 시작한다`, () => {
      const word = catalog["session.answer.deny"];
      expect(catalog["session.answer.denyReason"].startsWith(word)).toBe(true);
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

describe("보일 이름이 없는 경로 알림", () => {
  test("세 언어 모두 이름 목록 없이 파일 수만 말한다", () => {
    expect(sessionsKo["session.event.workspacePathsNotRestoredUnnamed"]).toBe(
      "저장 지점에서 작업 공간을 되살리면서 .gitignore로 빠진 경로는 되살리지 않았습니다. 필요하면 다시 만들어야 합니다: 보일 수 없는 이름의 파일 {count}개",
    );
    expect(sessionsEn["session.event.workspacePathsNotRestoredUnnamed"]).toBe(
      "The workspace was restored from its checkpoint without the paths .gitignore leaves out. Make them again if they are needed: {count} files with a name that cannot be shown",
    );
    expect(sessionsJa["session.event.workspacePathsNotRestoredUnnamed"]).toBe(
      "保存ポイントから作業スペースを戻す際、.gitignore で除外されたパスは戻していません。必要なら作り直してください: 表示できない名前のファイル {count} 件",
    );
  });

  // The web catalog has no plural syntax: the key is chosen by the count.
  test("en: says 1 file and 2 files, as the screen renders it", () => {
    const render = (count: number) => {
      const part = presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "workspace_paths_not_restored",
          restored_revision: 2,
          paths: [],
          count,
        },
      }).summary[0];
      if (part === undefined || !("key" in part)) throw new Error("no message");
      return sessionsEn[part.key as keyof typeof sessionsEn].replace(
        /\{(\w+)\}/g,
        (whole, name: string) => String(part.params?.[name] ?? whole),
      );
    };
    expect(render(1)).toBe(
      "The workspace was restored from its checkpoint without the paths .gitignore leaves out. Make them again if they are needed: 1 file with a name that cannot be shown",
    );
    expect(render(2)).toBe(
      "The workspace was restored from its checkpoint without the paths .gitignore leaves out. Make them again if they are needed: 2 files with a name that cannot be shown",
    );
  });
});

// The settings screen's badge and the usage screen's section use the same
// words (apps/web/src/i18n/settings.ts), so a session's line reads as the
// same mark.
describe("어드민이 0원으로 바꾼 호출의 표시", () => {
  const MARK = {
    ko: "어드민이 0원으로 바꿈: ",
    en: "Set to no cost by an admin: ",
    ja: "管理者が0円に変更: ",
  } as const;
  for (const { name, catalog } of CATALOGS) {
    test(`${name}: 세션 사용량의 줄은 같은 표시로 시작하고 모델·호출·토큰을 모두 싣는다`, () => {
      const line = catalog["session.usage.adminZeroed"];
      expect(line.startsWith(MARK[name])).toBe(true);
      for (const part of ["{models}", "{count}", "{tokens}"]) {
        expect(line).toContain(part);
      }
    });
  }
});

test("전용 VM 없이 띄운 세션의 줄은 세 언어로 표준으로 띄웠다고 말한다", () => {
  expect(
    CATALOGS.map(({ catalog }) => catalog["session.event.isolationLowered"]),
  ).toEqual([
    "전용 VM을 쓸 수 없어 표준으로 띄웠습니다.",
    "A dedicated VM was not available, so this session started at Standard.",
    "専用VMを使えないため、標準で起動しました。",
  ]);
});

describe("권한 요청 카드의 단추 글", () => {
  test("허용·거절을 세 언어가 시안의 낱말로 쓴다", () => {
    expect([
      sessionsKo["session.answer.allow"],
      sessionsKo["session.answer.deny"],
    ]).toEqual(["허용", "거절"]);
    expect([
      sessionsEn["session.answer.allow"],
      sessionsEn["session.answer.deny"],
    ]).toEqual(["Allow", "Deny"]);
    expect([
      sessionsJa["session.answer.allow"],
      sessionsJa["session.answer.deny"],
    ]).toEqual(["許可", "拒否"]);
  });

  test("입력 보기 토글 글은 시안의 낱말을 세 언어로 쓴다", () => {
    expect([
      sessionsKo["session.answer.input"],
      sessionsEn["session.answer.input"],
      sessionsJa["session.answer.input"],
    ]).toEqual(["입력 보기", "Show input", "入力を表示"]);
  });
});

test("비밀 값으로 보여 막은 push와 파일은 자리표시를 어떻게 적는지 세 언어로 말한다", () => {
  for (const words of [
    githubFailuresKo["session.githubFailure.secret_found"],
    githubFailuresEn["session.githubFailure.secret_found"],
    githubFailuresJa["session.githubFailure.secret_found"],
    sessionFilesKo["session.unsentFile.secret"],
    sessionFilesEn["session.unsentFile.secret"],
    sessionFilesJa["session.unsentFile.secret"],
  ]) {
    expect(words).toContain("<your-token>");
  }
});
