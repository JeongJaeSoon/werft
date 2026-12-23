import { expect, test } from "bun:test";
import {
  checkpointUnrestoredNoticeText,
  seatStopNoticeText,
  unrestoredPathsList,
} from "./checkpoint-unrestored-notice.ts";

test("says background work stopped in each language, English where none is set", () => {
  expect(seatStopNoticeText("ko")).toBe("배경 작업을 멈췄어요.");
  expect(seatStopNoticeText("ja")).toBe("バックグラウンド作業を停止しました。");
  expect(seatStopNoticeText(null)).toBe(seatStopNoticeText("en"));
});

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

test("says nothing of more when every path is named", () => {
  expect(unrestoredPathsList("ko", { paths: [".env"], count: 1 })).toBe(
    "`.env`",
  );
});
