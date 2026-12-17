import { expect, test } from "bun:test";
import {
  checkpointStorageLimitNoticeText,
  checkpointTranscriptFullNoticeText,
  checkpointTranscriptNearFullNoticeText,
  storageLimitLabel,
} from "./checkpoint-storage-limit-notice.ts";

test("a transcript past 80% says how far it went and how to move on, in each language", () => {
  const value = Math.floor(512 * 1024 ** 2 * 0.8);
  const allowed = 512 * 1024 ** 2;
  expect(checkpointTranscriptNearFullNoticeText("ko", value, allowed)).toBe(
    "대화 기록이 409.6MB로, 담을 수 있는 512MB의 80%를 넘었어요. 그 크기에 닿으면 이 세션은 더 이어갈 수 없어요. 지금 일을 마무리하고 새 세션으로 옮기거나, 웹 세션 화면의 '새 문맥으로 계속'으로 이어 가 주세요.",
  );
  expect(checkpointTranscriptNearFullNoticeText("ja", value, allowed)).toBe(
    "会話の記録が 409.6MB になり、入る 512MB の 80% を超えました。その大きさに達すると、このセッションはこれ以上続けられません。いまの作業を仕上げて新しいセッションに移るか、Web のセッション画面の「新しい文脈で続ける」で続けてください。",
  );
  expect(checkpointTranscriptNearFullNoticeText("en", value, allowed)).toBe(
    "The conversation's transcript comes to 409.6MB, past 80% of the 512MB it may hold. Once it reaches that size this session cannot go on. Wrap up the work in hand and move to a new session, or carry on with “Continue with a fresh context” on the session's web page.",
  );
  expect(checkpointTranscriptNearFullNoticeText(null, value, allowed)).toBe(
    checkpointTranscriptNearFullNoticeText("en", value, allowed),
  );
  for (const locale of ["ko", "ja", "en"] as const) {
    expect(
      checkpointTranscriptNearFullNoticeText(locale, value, allowed),
    ).not.toMatch(
      /\b(cap|caps|limit|limits|quota|full)\b|상한|한도|다 차면|上限|いっぱい/i,
    );
  }
});

test("names the limit as a person reads it, in each language", () => {
  const limit = 10 * 1024 ** 3;
  expect(checkpointStorageLimitNoticeText("ko", limit)).toBe(
    "저장본이 상한(전체 10GB, 커밋 256MB)을 넘어 이 작업은 자리를 계속 쓰고 있어요. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀려요. 큰 파일을 커밋했다면 그 커밋도 되돌려야 해요.",
  );
  expect(checkpointStorageLimitNoticeText("ja", limit)).toContain(
    "全体 10GB、コミット 256MB",
  );
  expect(checkpointStorageLimitNoticeText("en", limit)).toContain(
    "10GB in all, 256MB for commits",
  );
  // Committing is no way out: a commit is held to the bundle limit.
  for (const locale of ["ko", "ja", "en"] as const) {
    expect(checkpointStorageLimitNoticeText(locale, limit)).not.toMatch(
      /커밋하거나|コミットするか|Commit or/,
    );
  }
  expect(checkpointStorageLimitNoticeText(null, limit)).toBe(
    checkpointStorageLimitNoticeText("en", limit),
  );
});

const MB = 1024 ** 2;
const GB = 1024 ** 3;

test.each([
  [
    { kind: "workspace", value: 12 * GB, allowed: 10 * GB },
    "작업 폴더 저장본이 12GB로, 저장본 하나에 담을 수 있는 10GB를 넘었어요.",
    "12GB になり、1つの保存データに入る 10GB を超えました",
    "comes to 12GB, over the 10GB one checkpoint may hold",
  ],
  [
    { kind: "workspace", allowed: 10 * GB },
    "작업 폴더 저장본이 저장본 하나에 담을 수 있는 10GB를 넘었어요.",
    "1つの保存データに入る 10GB を超えました",
    "is over the 10GB one checkpoint may hold",
  ],
  [
    { kind: "bundle", allowed: 256 * MB },
    "커밋 기록 묶음이 담을 수 있는 256MB를 넘었어요. 이 값은 설정으로 바꿀 수 없어요.",
    "入る 256MB を超えました。この値は設定では変えられません",
    "over the 256MB it may hold, which no setting raises",
  ],
  [
    { kind: "untracked_files", value: 12_000, allowed: 10_000 },
    "추적하지 않는 파일이 12,000개로, 담을 수 있는 10,000개를 넘었어요.",
    "12,000 個になり、入る 10,000 個を超えました",
    "There are 12,000 untracked files, over the 10,000",
  ],
  [
    { kind: "file", value: 600 * MB, allowed: 512 * MB },
    "파일 하나가 600MB로, 파일 하나에 담을 수 있는 512MB를 넘었어요.",
    "ファイル1つが 600MB になり",
    "One file is 600MB, over the 512MB",
  ],
  [
    { kind: "tracked_changes", allowed: 512 * MB },
    "지난 저장 뒤 바뀐 추적 파일이 모두 합쳐 담을 수 있는 512MB를 넘었어요.",
    "追跡ファイルの合計が、入る 512MB を超えました",
    "more than the 512MB a checkpoint stages",
  ],
] as const)("names what went over: %o", (refusal, ko, ja, en) => {
  const text = (locale: "ko" | "ja" | "en") =>
    checkpointStorageLimitNoticeText(locale, 10 * GB, refusal);
  expect(
    text("ko").startsWith(`${ko} 그래서 이 작업은 자리를 계속 쓰고 있어요.`),
  ).toBe(true);
  expect(text("ja")).toContain(ja);
  expect(text("en")).toContain(en);
  // Too many files are freed by leaving them out, not by deleting large ones.
  const files = refusal.kind === "untracked_files";
  expect(text("ko").includes(".gitignore")).toBe(files);
  expect(text("ja").includes(".gitignore")).toBe(files);
  expect(text("en").includes(".gitignore")).toBe(files);
});

test("a transcript over what it may hold says how far it went and how to carry on, in each language", () => {
  const refusal = {
    kind: "transcript",
    value: 600 * MB,
    allowed: 512 * MB,
  } as const;
  expect(checkpointTranscriptFullNoticeText("ko", refusal)).toBe(
    "대화 기록이 600MB로, 담을 수 있는 512MB를 넘어 이 세션은 더 이어갈 수 없어요. 새 세션을 열거나, 웹 세션 화면의 '새 문맥으로 계속'으로 이어 가 주세요. 이전 대화 문맥은 빠지고 작업 폴더는 남아요.",
  );
  expect(checkpointTranscriptFullNoticeText("ja", refusal)).toContain(
    "会話の記録が 600MB になり、入る 512MB を超えた",
  );
  expect(checkpointTranscriptFullNoticeText("ja", refusal)).toContain(
    "「新しい文脈で続ける」",
  );
  expect(checkpointTranscriptFullNoticeText("en", refusal)).toContain(
    "comes to 600MB, over the 512MB it may hold",
  );
  expect(checkpointTranscriptFullNoticeText("en", refusal)).toContain(
    "“Continue with a fresh context”",
  );
  expect(
    checkpointTranscriptFullNoticeText("ko", {
      kind: "transcript_part",
      value: 20 * MB,
      allowed: 16 * MB,
    }),
  ).toContain(
    "대화 기록의 한 조각이 20MB로, 한 조각에 담을 수 있는 16MB를 넘어",
  );
  // A detail of another release reads as nothing: told without numbers.
  expect(checkpointTranscriptFullNoticeText("ko")).toBe(
    "대화 기록이 담을 수 있는 크기를 넘어 이 세션은 더 이어갈 수 없어요. 새 세션을 열거나, 웹 세션 화면의 '새 문맥으로 계속'으로 이어 가 주세요. 이전 대화 문맥은 빠지고 작업 폴더는 남아요.",
  );
  expect(checkpointTranscriptFullNoticeText(null)).toBe(
    checkpointTranscriptFullNoticeText("en"),
  );
});

test.each([
  [10 * 1024 ** 3, "10GB"],
  [1.5 * 1024 ** 3, "1.5GB"],
  [512 * 1024 ** 2, "512MB"],
  [256 * 1024 ** 2, "256MB"],
])("%d bytes reads as %s", (bytes, label) => {
  expect(storageLimitLabel(bytes)).toBe(label);
});
