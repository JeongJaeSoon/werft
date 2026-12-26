import { expect, test } from "bun:test";
import { lookAroundUnreadNotice } from "./look-around-unread-notices.ts";

const issues = { kind: "issues", name: "acme/app" } as const;

test("members are told why, and everyone else only where", () => {
  const { text, forMembers } = lookAroundUnreadNotice(
    "ko",
    {
      unread: [
        { ...issues, reason: "refused" },
        { kind: "past_tasks", name: "", reason: "not_yet" },
      ],
      readable: [],
    },
    "아침 점검",
  );
  expect(text).toBe(
    "'아침 점검' 둘러보기가 보지 못한 곳이 있어요: acme/app의 이슈와 PR, 지난 작업의 기록",
  );
  expect(forMembers).toBe(
    "'아침 점검' 둘러보기가 보지 못한 곳이 있어요: acme/app의 이슈와 PR(GitHub이 읽기를 거절했어요), 지난 작업의 기록(아직 볼 수 없어요)",
  );
});

test("under a run's proposals it does not name the routine, and says both kinds of news", () => {
  expect(
    lookAroundUnreadNotice("en", {
      unread: [{ ...issues, reason: "failed" }],
      readable: [{ kind: "code", name: "acme/web" }],
    }).forMembers,
  ).toBe(
    "Not looked at this time: issues and pull requests of acme/app (reading it failed) · It can now look at: the code of acme/web",
  );
});
