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
  turnAfterSaveText,
  turnWaitsForSaveText,
  unsavedWorkNoticeText,
} from "./unsaved-work-notice.ts";

const SAVED_AT = new Date("2026-12-27T03:00:00.000Z");

const COPY = {
  ko: {
    limit: "세션 규칙",
    model: "연결의 사용할 모델에서 빠져",
    replaced: "서버를 교체하느라",
    stopped: "서버가 내려가면서",
    startsOver: "새로 시작",
    lastWork: "마지막에 한 일은",
  },
  ja: {
    limit: "セッションルール",
    model: "接続の「使用するモデル」から外れた",
    replaced: "サーバーを入れ替える",
    stopped: "サーバーの停止にともない",
    startsOver: "新しく始めます",
    lastWork: "最後に行った作業は",
  },
  en: {
    limit: "Session rules",
    model: "taken off its model connection",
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
  submodule_remote_silent: "owner",
  submodule_remote_barred: "restart",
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
  contents_missing: "agent",
  repository_unreachable: "owner",
  storage: "operator",
  unknown: "operator",
} as const satisfies Record<
  SaveBlockKind,
  "agent" | "owner" | "operator" | "restart"
>;
const RESTART = "`!restart`";

test.each([
  [
    "ko",
    {
      agent: "말해 주세요",
      owner: "오너",
      operator: "운영하는 분",
      restart: RESTART,
    },
  ],
  [
    "ja",
    {
      agent: "伝えてください",
      owner: "オーナー",
      operator: "運用担当者",
      restart: RESTART,
    },
  ],
  [
    "en",
    {
      agent: "ask me",
      owner: "owner",
      operator: "people who run",
      restart: RESTART,
    },
  ],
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
        saveBlockSaid(locale, { kind, path: null }).why +
          todo.replace(RESTART, ""),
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

/** What may still be saved with nobody doing anything about it. */
const BY_ITSELF: readonly SaveBlockKind[] = [
  "submodule_remote_silent",
  "changing",
  "program_running",
  "git_limit",
  "repository_unreachable",
  "storage",
  "unknown",
];

test.each([
  [
    "ko",
    ["저장되면 바로 시작", "기다려도 저장되지 않으니"],
    { lost: "사라질 수 있고", kept: "파일은 그대로 남아요" },
    ["말해 주세요", "오너"],
  ],
  [
    "ja",
    ["保存でき次第", "待っても保存されない"],
    { lost: "失われる可能性", kept: "ファイルはそのまま残ります" },
    ["伝えてください", "オーナー"],
  ],
  [
    "en",
    ["as soon as it is", "Waiting won't get it saved"],
    { lost: "may then be lost", kept: "files in the workspace stay" },
    ["ask me", "owner"],
  ],
] as const)(
  "in %s, a turn that waits says why, whether waiting helps, what becomes of the files on starting over, and asks for nothing the agent would have to do",
  (locale, [helps, doesNot], leaves, asks) => {
    for (const kind of SAVE_BLOCK_KINDS) {
      for (const files of ["kept", "lost"] as const) {
        const block = { kind, path: "vendor/lib" };
        const text = turnWaitsForSaveText(locale, block, files);
        expect([kind, text.includes(helps), text.includes(doesNot)]).toEqual([
          kind,
          BY_ITSELF.includes(kind),
          !BY_ITSELF.includes(kind),
        ]);
        const { why, todo } = saveBlockSaid(locale, block);
        expect(text).toContain(why);
        expect(text).not.toContain(todo);
        expect(text).toContain("`!restart`");
        expect(text.includes(leaves.lost)).toBe(files === "lost");
        expect(text.includes(leaves.kept)).toBe(files === "kept");
        for (const ask of asks) expect(text.toLowerCase()).not.toContain(ask);
        expect(text).not.toContain("  ");
      }
    }
  },
);

test.each([
  ["ko", "저장한 뒤 시작"],
  ["ja", "保存してから始めます"],
  ["en", "once the work before it is saved"],
] as const)(
  "in %s, a turn that waits says it starts after the save, and names no one's rights",
  (locale, after) => {
    const said = [
      turnAfterSaveText(locale),
      ...SAVE_BLOCK_KINDS.map((kind) =>
        turnWaitsForSaveText(locale, { kind, path: null }, "kept"),
      ),
    ];
    expect(said[0]).toContain(after);
    for (const text of said) {
      expect(text).not.toMatch(
        /권한|접근|権限|アクセス|permission|access|allowed/i,
      );
    }
  },
);

test.each([
  ["ko", "계속 다시 저장해"],
  ["ja", "引き続き試します"],
  ["en", "I'll keep trying"],
] as const)(
  "in %s, no one is told the save is tried again where the worker does not",
  (locale, again) => {
    expect(
      SAVE_BLOCK_KINDS.filter(
        (kind) =>
          !savesFailingNoticeText(locale, false, { kind, path: null }).includes(
            again,
          ),
      ),
    ).toEqual(["too_large"]);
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
        expect(text.includes(words.model)).toBe(leftFor === "model_removed");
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
