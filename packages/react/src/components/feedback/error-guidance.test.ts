import { describe, expect, test } from "bun:test";
import { API_ERROR_CODE_VALUES } from "@werft-ai/contracts";
import {
  ERROR_GUIDANCE,
  ERROR_GUIDANCE_BY_LOCALE,
  guidanceFor,
} from "./error-guidance.ts";

const HANGUL = /[\u3131-\u318e\uac00-\ud7a3]/;

describe("오류 문구", () => {
  test("contracts의 모든 error code에 할 일이 있다", () => {
    expect(Object.keys(ERROR_GUIDANCE).sort()).toEqual(
      [...API_ERROR_CODE_VALUES].sort(),
    );
  });

  test("세 언어 모두 모든 error code에 할 일이 있고 en·ja에는 한국어가 없다", () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      const guidance = ERROR_GUIDANCE_BY_LOCALE[locale];
      expect(Object.keys(guidance).sort()).toEqual(
        [...API_ERROR_CODE_VALUES].sort(),
      );
      for (const code of API_ERROR_CODE_VALUES) {
        expect(guidance[code].trim().length).toBeGreaterThan(0);
        if (locale !== "ko") expect(guidance[code]).not.toMatch(HANGUL);
      }
    }
    expect(ERROR_GUIDANCE_BY_LOCALE.ko).toBe(ERROR_GUIDANCE);
  });

  test("저장 한도는 오너에게 설정 이름을 대며 부탁하라고 한다", () => {
    expect(guidanceFor("STORAGE_LIMIT_EXCEEDED", "ko")).toContain(
      "오너에게 ‘받은 메시지 보관 용량’을 늘려",
    );
    expect(guidanceFor("STORAGE_LIMIT_EXCEEDED", "en")).toContain(
      "ask an owner to raise “Space for received messages”",
    );
    expect(guidanceFor("STORAGE_LIMIT_EXCEEDED", "ja")).toContain(
      "オーナーに「受け取ったメッセージの保存容量」を増やすよう",
    );
  });

  test("모르는 locale은 오류 화면을 깨지 않고 한국어로 말한다", () => {
    expect(guidanceFor("NOT_FOUND", "zh" as never)).toBe(
      ERROR_GUIDANCE.NOT_FOUND,
    );
    expect(guidanceFor("NOT_FOUND", 0 as never)).toBe(ERROR_GUIDANCE.NOT_FOUND);
  });

  test("모르는 코드는 그 언어의 일반 안내로 말한다", () => {
    for (const locale of ["en", "ja"] as const) {
      const fallback = guidanceFor("SOMETHING_NEW", locale);
      expect(fallback).toBe(guidanceFor("__proto__", locale));
      expect(fallback).not.toMatch(HANGUL);
    }
    expect(guidanceFor("SOMETHING_NEW", "en")).toBe(
      "Something went wrong — try again shortly.",
    );
  });

  test("모르는 코드도 영문 원문 대신 할 일로 말한다", () => {
    expect(guidanceFor("SOMETHING_NEW")).toBe(
      "처리하지 못했습니다 — 잠시 뒤 다시 시도하세요.",
    );
    expect(guidanceFor(undefined)).toBeUndefined();
  });

  test("Object.prototype의 이름을 코드로 받아도 문자열만 돌려준다", () => {
    // A plain lookup hands these back as objects, and React throws on render.
    for (const code of [
      "__proto__",
      "constructor",
      "toString",
      "hasOwnProperty",
    ]) {
      expect(guidanceFor(code)).toBe(
        "처리하지 못했습니다 — 잠시 뒤 다시 시도하세요.",
      );
    }
  });

  test.each([
    [
      "ko",
      "워크스페이스 설정 > 연결 > Slack",
      "워크스페이스 설정 > 연결 > GitHub",
      ["Slack 연결 설정", "GitHub 연결 설정", "연동 >"],
    ],
    [
      "en",
      "Workspace settings > Connections > Slack",
      "Workspace settings > Connections > GitHub",
      ["Slack connection", "GitHub connection", "ntegrations"],
    ],
    [
      "ja",
      "ワークスペース設定 > 接続 > Slack",
      "ワークスペース設定 > 接続 > GitHub",
      ["Slack 接続", "GitHub 接続", "連携 >"],
    ],
  ] as const)(
    "%s 안내는 메뉴 경로를 쓰고 옛 메뉴 이름은 없다",
    (locale, slack, github, old) => {
      const texts = [
        guidanceFor("SLACK_LINK_NOT_CONFIGURED", locale),
        guidanceFor("GITHUB_LINK_NOT_CONFIGURED", locale),
      ];
      expect(texts[0]?.includes(slack)).toBe(true);
      expect(texts[1]?.includes(github)).toBe(true);
      for (const label of old) {
        expect(texts.some((text) => text?.includes(label))).toBe(false);
      }
    },
  );

  test("menu paths in guidance use '>' in every locale", () => {
    // The console catalog and the public docs write "앱 연동 > GitHub"; a "›" in
    // one of these reads as a different menu. apps/web's i18n guard cannot
    // see this table.
    const withChevron = Object.entries(ERROR_GUIDANCE_BY_LOCALE).flatMap(
      ([locale, table]) =>
        Object.entries(table)
          .filter(([, text]) => text.includes("›"))
          .map(([code]) => `${locale}:${code}`),
    );
    expect(withChevron).toEqual([]);
  });
});
