import { expect, test } from "bun:test";
import { lookAroundUnreadNotice } from "./look-around-unread-notices.ts";

const issues = { kind: "issues", name: "acme/app" } as const;

test("members are told which and why, and everyone else only that there are some", () => {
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
    "'아침 점검' 둘러보기가 보지 못한 곳이 있어요. 콘솔의 회차 기록에서 확인할 수 있어요",
  );
  expect(forMembers).toBe(
    "'아침 점검' 둘러보기가 보지 못한 곳이 있어요: acme/app의 이슈와 PR(GitHub이 읽기를 거절했어요), 이 에이전트의 지난 작업(아직 볼 수 없어요)",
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

test("a channel with no name to give is one Slack channel", () => {
  const place = { kind: "channel", name: "" } as const;
  const said = (["ko", "en", "ja"] as const).map(
    (locale) =>
      lookAroundUnreadNotice(locale, {
        unread: [{ ...place, reason: "private_channel" }],
        readable: [],
      }).forMembers,
  );
  expect(said).toEqual([
    "이번에 보지 못한 곳이 있어요: Slack 채널 하나(비공개 채널이거나 에이전트에게 보이지 않아요)",
    "Not looked at this time: a Slack channel (it is private, or the agent cannot see it)",
    "今回確認できなかった場所があります: Slack チャンネル1件（非公開チャンネルか、エージェントから見えないチャンネルです）",
  ]);
});

test("one with a name and one without read as one sentence in every language", () => {
  const said = (["ko", "en", "ja"] as const).map(
    (locale) =>
      lookAroundUnreadNotice(
        locale,
        {
          unread: [
            { kind: "channel", name: "#dev", reason: "channel_off" },
            { kind: "channel", name: "", reason: "not_in_channel" },
          ],
          readable: [{ kind: "channel", name: "" }],
        },
        "아침",
      ).forMembers,
  );
  expect(said).toEqual([
    "'아침' 둘러보기가 보지 못한 곳이 있어요: Slack 채널 #dev(이 채널에서 에이전트가 꺼져 있어요), Slack 채널 하나(에이전트가 채널에 들어가 있지 않아요) · '아침' 둘러보기가 이제 볼 수 있어요: Slack 채널 하나",
    "The '아침' look-around could not look at: Slack channel #dev (the agent is turned off there), a Slack channel (the agent is not in it) · The '아침' look-around can now look at: a Slack channel",
    "見回り「아침」で確認できなかった場所があります: Slack チャンネル #dev（このチャンネルではエージェントがオフです）、Slack チャンネル1件（エージェントがチャンネルに参加していません） · 見回り「아침」で確認できるようになりました: Slack チャンネル1件",
  ]);
});

test.each([
  [
    "ko",
    "'아침' 둘러보기가 보지 못한 곳이 있어요. 콘솔의 회차 기록에서 확인할 수 있어요 · '아침' 둘러보기가 보지 못하던 곳을 이제 볼 수 있어요",
    "이번에 보지 못한 곳이 있어요. 콘솔의 회차 기록에서 확인할 수 있어요 · 보지 못하던 곳을 이제 볼 수 있어요",
  ],
  [
    "en",
    "The '아침' look-around could not look at some places. See its runs in the console · The '아침' look-around can now look at some places it could not before",
    "Some places were not looked at this time. See this run in the console · Some places that could not be looked at before now can be",
  ],
  [
    "ja",
    "見回り「아침」で確認できなかった場所があります。コンソールの実行記録で確認できます · 見回り「아침」で確認できなかった場所が、確認できるようになりました",
    "今回確認できなかった場所があります。コンソールの実行記録で確認できます · 確認できなかった場所が、確認できるようになりました",
  ],
] as const)(
  "what everyone is told is the same for one place and for many: %s",
  (locale, own, under) => {
    const web = { kind: "code", name: "acme/web" } as const;
    for (const places of [[issues], [issues, web, issues]]) {
      const news = {
        unread: places.map((place) => ({
          ...place,
          reason: "refused" as const,
        })),
        readable: places,
      };
      expect([
        lookAroundUnreadNotice(locale, news, "아침").text,
        lookAroundUnreadNotice(locale, news).text,
      ]).toEqual([own, under]);
    }
  },
);
