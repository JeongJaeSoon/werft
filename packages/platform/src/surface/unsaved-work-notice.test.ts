import { expect, test } from "bun:test";
import {
  SAVE_BLOCK_KINDS,
  type SaveBlockKind,
  slackDateTime,
  UNSAVED_LEFT_FOR,
} from "@werft-ai/contracts";
import { saveBlockSaid } from "./save-block-notice.ts";
import {
  notSavedNoticeText,
  saveCauseNoticeText,
  savesFailingNoticeText,
  turnWaitsForSaveText,
  unsavedWorkNoticeText,
} from "./unsaved-work-notice.ts";

const SAVED_AT = new Date("2026-12-27T03:00:00.000Z");

const COPY = {
  ko: {
    limit: "세션 규칙",
    replaced: "서버를 교체하느라",
    stopped: "서버가 내려가면서",
    startsOver: "새로 시작",
    lastWork: "마지막에 한 일은",
  },
  ja: {
    limit: "セッションルール",
    replaced: "サーバーを入れ替える",
    stopped: "サーバーの停止にともない",
    startsOver: "新しく始めます",
    lastWork: "最後に行った作業は",
  },
  en: {
    limit: "Session rules",
    replaced: "server was being replaced",
    stopped: "server shut down",
    startsOver: "new start",
    lastWork: "the last of it could not be saved",
  },
} as const;

test.each(["ko", "ja", "en"] as const)(
  "in %s, a push to GitHub is advised only where one can keep the work",
  (locale) => {
    for (const text of [notSavedNoticeText, savesFailingNoticeText]) {
      expect(text(locale, true, null)).toContain("GitHub");
      expect(text(locale, false, null)).not.toContain("GitHub");
      expect(
        SAVE_BLOCK_KINDS.filter((kind) =>
          text(locale, true, { kind, path: null }).includes("GitHub"),
        ),
      ).toEqual([
        "file_rewritten",
        "file_name",
        "file_type",
        "changing",
        "program_running",
        "storage",
        "unknown",
      ]);
    }
  },
);

/** Who can do something about each cause: what is advised names no one else. */
const WHO = {
  submodule_changed: "agent",
  submodule_unpushed: "agent",
  submodule_remote_silent: "admin",
  submodule_moved: "agent",
  submodule_folder: "agent",
  nested_repository: "agent",
  merge_conflict: "agent",
  git_setup: "agent",
  file_rewritten: "agent",
  file_name: "agent",
  file_type: "agent",
  changing: "agent",
  program_running: "agent",
  too_large: "agent",
  git_limit: "agent",
  storage: "operator",
  unknown: "operator",
} as const satisfies Record<SaveBlockKind, "agent" | "admin" | "operator">;

test.each([
  ["ko", { agent: "말해 주세요", admin: "어드민", operator: "운영하는 분" }],
  ["ja", { agent: "伝えてください", admin: "管理者", operator: "運用担当者" }],
  ["en", { agent: "ask me", admin: "admin", operator: "people who run" }],
] as const)(
  "in %s, each cause says what it is and who can do what about it",
  (locale, words) => {
    const said = SAVE_BLOCK_KINDS.map((kind) => {
      const { why, todo } = saveBlockSaid(locale, { kind, path: "vendor/lib" });
      const advised = Object.entries(words).flatMap(([who, word]) =>
        todo.toLowerCase().includes(word) ? [who] : [],
      );
      expect([kind, advised]).toEqual([kind, [WHO[kind]]]);
      expect(why + todo).not.toMatch(/[{}]/);
      expect(
        saveBlockSaid(locale, { kind, path: null }).why + todo,
      ).not.toMatch(/[{}`]/);
      for (const text of [
        notSavedNoticeText(locale, true, { kind, path: "vendor/lib" }),
        savesFailingNoticeText(locale, true, { kind, path: "vendor/lib" }),
        saveCauseNoticeText(locale, { kind, path: "vendor/lib" }),
      ]) {
        expect(text).toContain(why);
        expect(text).toContain(todo);
        expect(text).not.toContain("  ");
      }
      return why;
    });
    expect(new Set(said).size).toBe(SAVE_BLOCK_KINDS.length);
    for (const index of [0, 1, 2])
      expect(said[index]).toContain("`vendor/lib`");
    // With no cause known, none is made up.
    expect(notSavedNoticeText(locale, true, null)).toBe(
      notSavedNoticeText(locale, true, { kind: "unknown", path: null }),
    );
  },
);

test.each([
  ["ko", "사라질 수 있고", ["말해 주세요", "어드민"]],
  ["ja", "失われる可能性", ["伝えてください", "管理者"]],
  ["en", "may then be lost", ["ask me", "admin"]],
] as const)(
  "in %s, a turn that waits says why, what starting over loses, and asks for nothing the agent would have to do",
  (locale, loses, asks) => {
    for (const kind of SAVE_BLOCK_KINDS) {
      const block = { kind, path: "vendor/lib" };
      const text = turnWaitsForSaveText(locale, block);
      const { why, todo } = saveBlockSaid(locale, block);
      expect(text).toContain(why);
      expect(text).not.toContain(todo);
      expect(text).toContain("`!restart`");
      expect(text).toContain(loses);
      for (const ask of asks) expect(text.toLowerCase()).not.toContain(ask);
      expect(text).not.toContain("  ");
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
        expect(text.includes(words.stopped)).toBe(leftFor === "server_stopped");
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
