import { expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "@werft-ai/contracts";
import { everyNotice } from "@werft-ai/contracts/notice-samples";
import type { Notice, NoticeFacts } from "@werft-ai/contracts/notices";
import {
  type SlackNoticeAbout,
  slackPersonNotice,
} from "./slack-person-notice.ts";

const CONSOLE = "https://werft.example.invalid";
const ABOUT: SlackNoticeAbout = {
  locale: "ko",
  workspaceName: "Acme",
  accounts: {},
  consoleOrigin: CONSOLE,
};
const BOOKED = {
  talk: { id: "43f1a80e", agent: { agent: "a1", name: "배포 지기" } },
  hidden: "h1",
  by: { user: "u1", name: "박하린" },
  reason: "requested",
  at: "2026-12-25T00:00:00.000Z",
  state: "booked",
} as const satisfies NoticeFacts<"conversation_deletion">;
const booked = (facts: Partial<typeof BOOKED> | object = {}): Notice => ({
  kind: "conversation_deletion",
  facts: { ...BOOKED, ...facts },
});

const bold = { style: { bold: true } };
const section = (...elements: unknown[]) => ({
  type: "rich_text_section",
  elements,
});
const gap = section({ type: "text", text: "\n" });

test("the title, its lines and its link, a blank line between them, over where it is from", () => {
  const { blocks } = slackPersonNotice(booked(), {
    ...ABOUT,
    accounts: { u1: "U0HARIN" },
  });
  expect(blocks).toEqual([
    {
      type: "rich_text",
      elements: [
        section(
          { type: "user", user_id: "U0HARIN", ...bold },
          { type: "text", text: " 님이 대화 삭제를 예약했습니다", ...bold },
        ),
        gap,
        section(
          { type: "text", text: "이유  ", ...bold },
          { type: "text", text: "당사자나 고객이 삭제를 요청함" },
        ),
        section(
          { type: "text", text: "삭제 예정  ", ...bold },
          {
            type: "date",
            timestamp: 1798156800,
            format: "{date_short_pretty} {time}",
            fallback: BOOKED.at,
          },
          { type: "text", text: " (그전까지 취소 가능)" },
        ),
        section(
          { type: "text", text: "에이전트  ", ...bold },
          { type: "text", text: "배포 지기" },
        ),
        gap,
        section({
          type: "link",
          url: `${CONSOLE}/sessions/hidden/h1`,
          text: "숨긴 대화 열기",
        }),
      ],
    },
    {
      type: "context",
      elements: [
        {
          type: "plain_text",
          emoji: false,
          text: "Acme · werft.example.invalid · 세션 ID 43f1a80e",
        },
      ],
    },
  ]);
});

test("whoever has no Slack account here, or can no longer sign in, goes by name", () => {
  const nameless = slackPersonNotice(booked(), ABOUT);
  expect(nameless.text.split("\n")[0]).toBe(
    "박하린 님이 대화 삭제를 예약했습니다",
  );
  const off = slackPersonNotice(
    booked({ state: "deleted", by: { ...BOOKED.by, off: true } }),
    { ...ABOUT, accounts: { u1: "U0HARIN" } },
  );
  expect(JSON.stringify(off)).not.toContain("U0HARIN");
  expect(JSON.stringify(off.blocks)).toContain("박하린 (비활성화됨)");
});

test("without a console it has nothing to open", () => {
  const drawn = JSON.stringify(
    slackPersonNotice(booked(), { ...ABOUT, consoleOrigin: null }),
  );
  expect(drawn).not.toContain('"url"');
  expect(drawn).toContain("Acme · 세션 ID 43f1a80e");
});

test("what somebody typed is shown as typed, never read as Slack markup", () => {
  const name = "<!channel> *a* <@U0ADA> :tada: & `b`";
  const { text, blocks } = slackPersonNotice(
    { kind: "api_key_revoked", facts: { name } },
    { ...ABOUT, locale: "en", workspaceName: "<!here> Labs" },
  );
  const drawn = JSON.stringify(blocks);
  expect(drawn).toContain(JSON.stringify(name).slice(1, -1));
  expect(drawn).not.toContain("mrkdwn");
  expect(drawn).toContain("<!here> Labs");
  expect(drawn).not.toContain('"emoji":true');
  expect(text).not.toMatch(/[<>]/);
  expect(text).toContain("&lt;!channel&gt;");
});

test("a link that is not a web address is left out", () => {
  const finished = (url: string) =>
    JSON.stringify(
      slackPersonNotice(
        {
          kind: "work_finished",
          facts: { agent: { agent: "a1", name: "Ops" }, url },
        },
        ABOUT,
      ).blocks,
    );
  expect(finished("https://acme.slack.com/archives/C0/p1")).toContain(
    '"url":"https://acme.slack.com/archives/C0/p1"',
  );
  expect(finished("javascript:alert(1)")).not.toContain("javascript");
});

test("a last pass reads every word of it", () => {
  const { text, blocks } = slackPersonNotice(booked(), {
    ...ABOUT,
    guard: (said) => said.replaceAll("박하린", "＊").replaceAll("지기", "＊"),
  });
  expect(JSON.stringify({ text, blocks })).not.toMatch(/박하린|지기/);
});

test("every notice fits a message of Slack's, in each language", () => {
  for (const { notice } of everyNotice()) {
    for (const locale of USER_LOCALE_VALUES) {
      const { text, blocks } = slackPersonNotice(notice, { ...ABOUT, locale });
      expect(text.length).toBeLessThan(4_000);
      expect(text.trim()).not.toBe("");
      const [rich] = blocks as { elements: { elements: unknown[] }[] }[];
      for (const { elements } of rich?.elements ?? []) {
        expect(elements.length).toBeGreaterThan(0);
        for (const one of elements as { text?: string }[]) {
          expect(one.text).not.toBe("");
        }
      }
    }
  }
});
