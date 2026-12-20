import { expect, test } from "bun:test";
import {
  checkpointStashNoticeText,
  checkpointUnrestoredNoticeText,
  unrestoredPathsList,
} from "./checkpoint-unrestored-notice.ts";

test("names the paths and how many more were left out, in each language", () => {
  const unrestored = { paths: ["dist/", "node_modules/"], count: 5 };
  expect(checkpointUnrestoredNoticeText("ko", unrestored)).toBe(
    "작업 공간을 체크포인트에서 되살리면서 .gitignore로 빠진 경로는 되살리지 않았어요. 필요하면 다시 만들어야 해요: `dist/`, `node_modules/` 외 3개. 에이전트에게도 같은 내용을 알렸어요.",
  );
  expect(checkpointUnrestoredNoticeText("ja", unrestored)).toContain(
    "`dist/`, `node_modules/` ほか 3 件",
  );
  expect(checkpointUnrestoredNoticeText("en", unrestored)).toContain(
    "`dist/`, `node_modules/` and 3 more",
  );
  expect(checkpointUnrestoredNoticeText(null, unrestored)).toBe(
    checkpointUnrestoredNoticeText("en", unrestored),
  );
});

test("with no name to show, says only how many files, in each language", () => {
  const none = { paths: [], count: 2 };
  expect(checkpointUnrestoredNoticeText("ko", none)).toBe(
    "작업 공간을 체크포인트에서 되살리면서 .gitignore로 빠진 경로는 되살리지 않았어요. 필요하면 다시 만들어야 해요: 보일 수 없는 이름의 파일 2개. 에이전트에게도 같은 내용을 알렸어요.",
  );
  expect(checkpointUnrestoredNoticeText("ja", none)).toBe(
    "チェックポイントから作業スペースを戻す際、.gitignore で除外されたパスは戻していません。必要なら作り直してください: 表示できない名前のファイル 2 件。エージェントにも同じ内容を伝えました。",
  );
  expect(checkpointUnrestoredNoticeText("en", none)).toBe(
    "The workspace was brought back from its checkpoint without the paths .gitignore leaves out. Make them again if they are needed: 2 files with a name that cannot be shown. The agent was told the same.",
  );
  expect(
    checkpointUnrestoredNoticeText("en", { paths: [], count: 1 }),
  ).toContain(": 1 file with a name that cannot be shown.");
});

test("tells the stash entries left out with each reason that applies, in each language", () => {
  const left = { ignored: 1, overLimit: 0, skipped: 2 };
  expect(checkpointStashNoticeText("ko", left)).toBe(
    "싣지 못한 stash가 3개 있어서 되살리지 못했어요: .gitignore로 빠지는 파일이 든 stash 1개, git이 받지 않은 stash 2개. 필요하면 다시 만들어야 해요. 에이전트에게도 같은 내용을 알렸어요.",
  );
  expect(checkpointStashNoticeText("ja", left)).toBe(
    "戻せなかった stash が 3 件あります: .gitignore で除外されるファイルを含むもの 1 件、git が受け付けなかったもの 2 件。必要なら作り直してください。エージェントにも同じ内容を伝えました。",
  );
  expect(checkpointStashNoticeText("en", left)).toBe(
    "3 stash entries could not be brought back: 1 with files .gitignore leaves out, 2 refused by git. Make them again if they are needed. The agent was told the same.",
  );
  expect(checkpointStashNoticeText(null, left)).toBe(
    checkpointStashNoticeText("en", left),
  );
});

test("names the size limit as a reason of its own, and one entry in the singular", () => {
  expect(
    checkpointStashNoticeText("en", { ignored: 0, overLimit: 1, skipped: 0 }),
  ).toBe(
    "1 stash entry could not be brought back: 1 left out to keep the checkpoint under its size limit. Make them again if they are needed. The agent was told the same.",
  );
  expect(
    checkpointStashNoticeText("ko", { ignored: 0, overLimit: 4, skipped: 0 }),
  ).toContain("체크포인트 크기 한도를 넘어서 뺀 stash 4개");
});

test("says nothing of more when every path is named", () => {
  expect(unrestoredPathsList("ko", { paths: [".env"], count: 1 })).toBe(
    "`.env`",
  );
});
