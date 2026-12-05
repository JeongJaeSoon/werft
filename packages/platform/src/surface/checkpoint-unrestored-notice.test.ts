import { expect, test } from "bun:test";
import {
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

test("says nothing of more when every path is named", () => {
  expect(unrestoredPathsList("ko", { paths: [".env"], count: 1 })).toBe(
    "`.env`",
  );
});
