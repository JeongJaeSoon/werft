import { expect, test } from "bun:test";
import { addressRequestsCancelledText } from "./address-requests-cancelled-notice.ts";

test("the person who asked reads in each language that the team changed and which addresses were cancelled", () => {
  const two = ["api.example.com:443", "db.example.com:5432"];
  expect(addressRequestsCancelledText("ko", "review", two)).toBe(
    "에이전트 review의 담당 팀이 바뀌어 주소 허용 요청을 취소했습니다: api.example.com:443, db.example.com:5432",
  );
  expect(addressRequestsCancelledText("en", "review", two)).toBe(
    "The responsible team of agent review changed, so your request to allow these addresses was cancelled: api.example.com:443, db.example.com:5432",
  );
  expect(addressRequestsCancelledText("ja", "review", two)).toBe(
    "エージェント review の担当チームが変わったため、アドレスの許可申請を取り消しました: api.example.com:443, db.example.com:5432",
  );
});

test("a long list is named in part and the rest counted", () => {
  const twelve = Array.from({ length: 12 }, (_, n) => `h${n}.example.com:443`);
  const text = addressRequestsCancelledText("en", "review", twelve);
  expect(text).toContain("h9.example.com:443 and 2 more");
  expect(text).not.toContain("h10.example.com");
});
