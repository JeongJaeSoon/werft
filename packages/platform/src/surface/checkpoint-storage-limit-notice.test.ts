import { expect, test } from "bun:test";
import {
  checkpointStorageLimitNoticeText,
  storageLimitLabel,
} from "./checkpoint-storage-limit-notice.ts";

const MB = 1024 ** 2;
const GB = 1024 ** 3;

test.each([
  [undefined, "저장본이 10GB를"],
  [{ kind: "transcript", allowed: 512 * MB }, "저장본이 10GB를"],
  [{ kind: "workspace", value: 12 * GB, allowed: 11 * GB }, "저장본이 11GB를"],
  [{ kind: "bundle", allowed: 256 * MB }, "커밋 묶음이 256MB를"],
  [
    { kind: "untracked_files", value: 12_000, allowed: 10_000 },
    "추적하지 않는 파일이 10,000개를",
  ],
  [{ kind: "file", value: 600 * MB, allowed: 512 * MB }, "512MB를 넘는 파일"],
  [
    { kind: "tracked_changes", allowed: 512 * MB },
    "지난 저장 뒤 바뀐 파일이 512MB를",
  ],
] as const)("names what went over and by what limit: %o", (refusal, said) => {
  const text = checkpointStorageLimitNoticeText("ko", 10 * GB, refusal);
  expect(text).toStartWith(said);
  // Too many files are freed by leaving them out, not by deleting large ones.
  expect(text.includes(".gitignore")).toBe(refusal?.kind === "untracked_files");
});

test.each([
  [10 * GB, "10GB"],
  [1.5 * GB, "1.5GB"],
  [512 * MB, "512MB"],
])("%d bytes reads as %s", (bytes, label) => {
  expect(storageLimitLabel(bytes)).toBe(label);
});
