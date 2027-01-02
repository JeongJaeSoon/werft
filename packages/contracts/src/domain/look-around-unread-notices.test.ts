import { expect, test } from "bun:test";
import { lookAroundUnreadNotice } from "./look-around-unread-notices.ts";

const LOCALES = ["ko", "en", "ja"] as const;
const issues = { kind: "issues", name: "acme/app" } as const;
const code = { kind: "code", name: "acme/web" } as const;

test("members are told which and why, and everyone else only that there are some", () => {
  for (const locale of LOCALES) {
    const said = (places: (typeof issues | typeof code)[], routine?: string) =>
      lookAroundUnreadNotice(
        locale,
        {
          unread: places.map((place) => ({ ...place, reason: "refused" })),
          readable: places,
        },
        routine,
      );
    for (const routine of [undefined, "아침 점검"]) {
      const one = said([issues], routine);
      expect(one.text).not.toMatch(/acme|GitHub/);
      expect(one.text.includes("아침 점검")).toBe(routine !== undefined);
      expect(one.forMembers).toContain("acme/app");
      expect(one.forMembers).toContain("GitHub");
      // How many there are is not told either.
      expect(said([issues, code, issues], routine).text).toBe(one.text);
    }
  }
});

test("channels read as one sentence, one with no name to give as a Slack channel", () => {
  const { forMembers } = lookAroundUnreadNotice(
    "ko",
    {
      unread: [
        { kind: "channel", name: "#dev", reason: "channel_off" },
        { kind: "channel", name: "", reason: "not_in_channel" },
      ],
      readable: [{ kind: "channel", name: "" }],
    },
    "아침",
  );
  expect(forMembers).toBe(
    "'아침' 둘러보기가 보지 못한 곳이 있습니다: Slack 채널 #dev(이 채널에서 에이전트가 꺼져 있음), Slack 채널 하나(에이전트가 채널에 들어가 있지 않음). '아침' 둘러보기가 이제 볼 수 있습니다: Slack 채널 하나.",
  );
});
