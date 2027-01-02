import { expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "@werft-ai/contracts";
import { everyNotice } from "@werft-ai/contracts/notice-samples";
import {
  drawListedNotice,
  type ListedNotice,
  type Notice,
  type NoticeFacts,
} from "@werft-ai/contracts/notices";
import { type MemberNotice, noticeOf } from "@werft-ai/platform";
import {
  type SlackNoticeAbout,
  slackPersonNotice,
  slackPersonNoticeRowBlocks,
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
          text: "프라이머리 오너라 알림 · Acme · werft.example.invalid · 세션 ID 43f1a80e",
        },
      ],
    },
  ]);
});

test.each([
  ["agent_admin", "에이전트 관리자라 알림"],
  ["requester", "내 일이라 알림"],
] as const)(
  "a call to answer a request ends in why its reader got it: %s",
  (approver_as, why) => {
    const blocks = slackPersonNoticeRowBlocks(
      {
        text: "",
        locale: "ko",
        approver_as,
        person_notice: {
          to: "u1",
          said: {
            kind: "approval_waiting",
            facts: {
              state: "waiting",
              agent: { agent: "a1", name: "배포 지기" },
              session: { session: "s1" },
              channel: null,
              at: BOOKED.at,
            },
          },
        },
      },
      undefined,
    );
    expect(blocks?.at(-1)).toMatchObject({ elements: [{ text: why }] });
  },
);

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

const WHY_BLOCKED = {
  ko: {
    primary: "프라이머리 오너라서 비활성화하지 않고",
    needed: "이 사람이 없으면 워크스페이스를 관리할 수 없게 되어",
  },
  en: {
    primary: "They are the primary owner, so they were not disabled",
    needed: "The workspace could not be managed without them",
  },
  ja: {
    primary: "プライマリーオーナーのため、無効化はせず",
    needed: "この人がいないとワークスペースを管理できなくなるため",
  },
};
const NOBODY = {
  ...{ provider_id: "p1", provider_name: "Okta", disabled: [], blocked: [] },
  ...{ unmatched: [], held: [], held_off: [], unlinked: [], unlinked_off: [] },
  ...{ primary_owner: [], renamed: [], unnumbered: [], sign_in_changed: [] },
  ...{ stuck: [], invites: 0, agents: [] },
};
const blockedRows = (primary: boolean): MemberNotice[] => [
  {
    kind: "member_access_ended",
    facts: {
      how: "blocked",
      member_name: "Park",
      ...(primary && { primary_owner: true }),
    },
  },
  {
    kind: "company_accounts_off",
    facts: {
      ...NOBODY,
      blocked: ["Park"],
      ...(primary && { blocked_primary_owner: "Park" }),
    },
  },
];

test.each(USER_LOCALE_VALUES)(
  "why an owner is blocked and not disabled is the same in the message and in the console's tab, in %s",
  (locale) => {
    const { primary, needed } = WHY_BLOCKED[locale];
    for (const [asPrimary, why, other] of [
      [true, primary, needed],
      [false, needed, primary],
    ] as const) {
      for (const row of blockedRows(asPrimary)) {
        const notice = noticeOf(row) as ListedNotice;
        const { note } = drawListedNotice(notice, locale);
        expect(note).toContain(why);
        expect(note).not.toContain(other);
        const { text, blocks } = slackPersonNotice(notice, {
          ...ABOUT,
          locale,
        });
        expect(text).toContain(note as string);
        expect(JSON.stringify(blocks)).toContain(JSON.stringify(note));
      }
    }
    // Two of one name: each is told once, as what they are.
    const [, company] = blockedRows(true);
    if (company?.kind !== "company_accounts_off") throw new Error("no row");
    const { note } = drawListedNotice(
      noticeOf({
        kind: company.kind,
        facts: { ...company.facts, blocked: ["Park", "Park"] },
      }) as ListedNotice,
      locale,
    );
    expect(note).toContain(primary);
    expect(note).toContain(needed);
    expect(note?.split("Park")).toHaveLength(3);
  },
);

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
