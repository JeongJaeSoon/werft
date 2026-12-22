import { expect, test } from "bun:test";
import { isolationLoweredDmText } from "./isolation-lowered-notice.ts";

test("the admin's message says in each language that the dedicated VM was not there and the session started at Standard", () => {
  expect(isolationLoweredDmText("ko", "review")).toContain(
    "전용 VM을 쓸 수 없어 표준으로 띄웠습니다",
  );
  expect(isolationLoweredDmText("en", "review")).toContain(
    "a dedicated VM was not available, so its session started at Standard",
  );
  expect(isolationLoweredDmText("ja", "review")).toContain(
    "専用VMを使えないため、標準で起動しました",
  );
});
