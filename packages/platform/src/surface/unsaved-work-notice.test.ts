import { expect, test } from "bun:test";
import { slackDateTime, UNSAVED_LEFT_FOR } from "@werft-ai/contracts";
import {
  notSavedNoticeText,
  savesFailingNoticeText,
  unsavedWorkNoticeText,
} from "./unsaved-work-notice.ts";

const SAVED_AT = new Date("2026-12-27T03:00:00.000Z");

const COPY = {
  ko: {
    limit: "세션 규칙",
    replaced: "서버를 교체하느라",
    startsOver: "새로 시작",
    lastWork: "마지막에 한 일은",
  },
  ja: {
    limit: "セッションルール",
    replaced: "サーバーを入れ替える",
    startsOver: "新しく始めます",
    lastWork: "最後に行った作業は",
  },
  en: {
    limit: "Session rules",
    replaced: "server was being replaced",
    startsOver: "new start",
    lastWork: "the last of it could not be saved",
  },
} as const;

test.each(["ko", "ja", "en"] as const)(
  "in %s, a push to GitHub is advised only where one can keep the work",
  (locale) => {
    for (const text of [notSavedNoticeText, savesFailingNoticeText]) {
      expect(text(locale, true)).toContain("GitHub");
      expect(text(locale, false)).not.toContain("GitHub");
    }
  },
);

test.each(["ko", "ja", "en"] as const)(
  "in %s, each way a worker leaves names its reason and where the work goes on",
  (locale) => {
    const words = COPY[locale];
    for (const leftFor of UNSAVED_LEFT_FOR) {
      for (const savedAt of [SAVED_AT, null]) {
        const text = unsavedWorkNoticeText(locale, savedAt, leftFor, true);
        expect(
          unsavedWorkNoticeText(locale, savedAt, leftFor, false),
        ).not.toContain("GitHub");
        expect(text.includes(words.limit)).toBe(leftFor === "session_limit");
        expect(text.includes(words.replaced)).toBe(
          leftFor === "worker_replaced",
        );
        expect(text.includes(slackDateTime(SAVED_AT))).toBe(savedAt !== null);
        expect(text.includes(words.startsOver)).toBe(savedAt === null);
        // With nothing saved, it would read as if what came before was.
        expect(text.includes(words.lastWork)).toBe(
          savedAt !== null && leftFor !== "saves_failing",
        );
        expect(text).toContain("GitHub");
        expect(text).not.toContain("  ");
      }
    }
  },
);
