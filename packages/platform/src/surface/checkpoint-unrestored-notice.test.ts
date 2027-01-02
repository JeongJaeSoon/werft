import { expect, test } from "bun:test";
import {
  notRestoredText,
  unrestoredPathsList,
  workspaceReplacedNoticeText,
} from "./checkpoint-unrestored-notice.ts";

test("says what a merge onto a replaced base left, only the counts there are", () => {
  const none = {
    conflicts: 0,
    kept: 0,
    staged: 0,
    commits: 0,
    branches: 0,
    stashes: 0,
  };
  expect(workspaceReplacedNoticeText("en", none)).not.toMatch(/\d/);
  const left = workspaceReplacedNoticeText("en", {
    conflicts: 1,
    kept: 2,
    staged: 3,
    commits: 4,
    branches: 5,
    stashes: 6,
    // For the session's page, not the thread.
    lost: { branches: ["hotfix"], count: 7 },
  });
  expect(left.match(/\d/g)).toEqual(["1", "2", "3", "4", "5", "6"]);
  expect(left).not.toContain("hotfix");
  expect(workspaceReplacedNoticeText("en", { ...none, staged: 7 })).toMatch(
    /`\.staged` \(7\)/,
  );
});

test("names the paths and how many more were left out, or only how many where no name may be shown", () => {
  const list = (paths: string[], count: number) =>
    unrestoredPathsList("ko", { paths, count });
  expect(list(["dist/", "node_modules/"], 5)).toBe(
    "`dist/`, `node_modules/` 외 3개",
  );
  expect(list([".env"], 1)).toBe("`.env`");
  expect(list([], 2)).toBe("보일 수 없는 이름의 파일 2개");
});

test("tells the stash entries left out with each reason that applies", () => {
  const stashes = { ignored: 1, overLimit: 0, skipped: 2 };
  expect(notRestoredText("ko", { stashes })).toContain(
    ": .gitignore로 빠지는 파일이 든 것 1개, git이 받지 않은 것 2개.",
  );
  expect(
    notRestoredText("ko", { paths: { paths: ["dist/"], count: 1 }, stashes }),
  ).toBe(
    "되살리지 못한 파일과 stash가 있습니다: `dist/` / stash: .gitignore로 빠지는 파일이 든 것 1개, git이 받지 않은 것 2개. 필요하면 다시 만들어 주세요.",
  );
});
