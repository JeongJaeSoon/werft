import { describe, expect, test } from "bun:test";
import {
  SLACK_NOTICE_LOCALE_VALUES,
  SLACK_NOTICE_VERSIONS,
  type SlackNoticeVersionEntry,
  slackNoticeVersionSchema,
  slackNoticeWindow,
} from "./slack-notice.ts";

const TEXT = {
  body: ["notice"],
  policyLink: { label: "policy", href: "https://docs.example.test/data" },
};
const entry = (
  version: number,
  requiresReapproval: boolean,
): SlackNoticeVersionEntry => ({
  version: slackNoticeVersionSchema.parse(version),
  text: { ko: TEXT, ja: TEXT },
  requiresReapproval,
});

describe("slackNoticeWindow", () => {
  test("no versions is no notice", () => {
    expect(slackNoticeWindow([])).toBeNull();
  });

  test("the first version is counted whatever its flag", () => {
    expect(slackNoticeWindow([entry(1, false)])).toEqual({
      current: 1,
      oldestCounted: 1,
    } as never);
  });

  test("a rewording keeps the older approvals; a re-approval version cuts them", () => {
    expect(slackNoticeWindow([entry(1, true), entry(2, false)])).toEqual({
      current: 2,
      oldestCounted: 1,
    } as never);
    expect(
      slackNoticeWindow([entry(1, true), entry(2, false), entry(3, true)]),
    ).toEqual({ current: 3, oldestCounted: 3 } as never);
    expect(
      slackNoticeWindow([
        entry(1, true),
        entry(3, true),
        entry(4, false),
        entry(5, false),
      ]),
    ).toEqual({ current: 5, oldestCounted: 3 } as never);
  });

  test("versions out of order are refused", () => {
    expect(() => slackNoticeWindow([entry(2, true), entry(2, false)])).toThrow(
      "increase",
    );
    expect(() => slackNoticeWindow([entry(3, true), entry(1, true)])).toThrow(
      "increase",
    );
  });

  test("the published list is in order", () => {
    expect(() => slackNoticeWindow(SLACK_NOTICE_VERSIONS)).not.toThrow();
  });
});

describe("SLACK_NOTICE_VERSIONS", () => {
  test("version 1 says Slack messages train no model and links the data page in its language", () => {
    const [first] = SLACK_NOTICE_VERSIONS;
    expect(first?.version).toBe(slackNoticeVersionSchema.parse(1));
    expect(first?.requiresReapproval).toBe(true);
    expect(first?.text.ko.body[0]).toBe(
      "Werft는 Slack에서 읽은 글로 어떤 AI 모델도 학습시키지 않아요.",
    );
    expect(first?.text.ja.body[0]).toBe(
      "Werft は、Slack で読んだメッセージでどの AI モデルも学習させません。",
    );
    for (const locale of SLACK_NOTICE_LOCALE_VALUES) {
      const text = first?.text[locale];
      expect(text?.body).toHaveLength(3);
      expect(text?.policyLink.href).toBe(
        `https://jeongjaesoon.github.io/werft/${locale}/integrations/slack-data/`,
      );
      expect(text?.policyLink.label).toMatch(/1/);
    }
  });

  test("every published version has its words in Korean and Japanese, with an https policy link", () => {
    for (const published of SLACK_NOTICE_VERSIONS) {
      for (const locale of SLACK_NOTICE_LOCALE_VALUES) {
        const text = published.text[locale];
        expect(text.body.length).toBeGreaterThan(0);
        for (const paragraph of text.body) {
          expect(typeof paragraph).toBe("string");
          expect(paragraph).not.toBe("");
        }
        expect(Object.keys(text.policyLink).sort()).toEqual(["href", "label"]);
        expect(typeof text.policyLink.label).toBe("string");
        expect(text.policyLink.label).not.toBe("");
        expect(new URL(text.policyLink.href).protocol).toBe("https:");
      }
    }
  });
});
