import { expect, test } from "bun:test";
import { LINE_HOLD_MS } from "../apps/egress-proxy/src/provider-line-hold.ts";
import { SLACK_NOTICE_MESSAGES } from "../packages/contracts/src/domain/slack-notices.ts";

const MINUTES = {
  ko: (n: number) => `${n}분까지`,
  en: (n: number) => `up to ${n} minutes`,
  ja: (n: number) => `${n} 分まで`,
};

test.each([
  ["ko", "usage-and-limits.mdx"],
  ["en", "usage-and-limits.en.mdx"],
  ["ja", "usage-and-limits.ja.mdx"],
] as const)(
  "the %s page on an agent's monthly budget quotes what a call held off by other work is told, and says how long one waits",
  async (locale, page) => {
    const text = await Bun.file(`apps/docs/content/docs/${page}`).text();
    expect(text).toContain(SLACK_NOTICE_MESSAGES[locale].budgetHeld);
    const waits = MINUTES[locale];
    expect(text).toContain(waits(LINE_HOLD_MS.first / 60_000));
    expect(text).toContain(waits(LINE_HOLD_MS.second / 60_000));
    expect(LINE_HOLD_MS.conversation).toBe(LINE_HOLD_MS.second);
    expect(text).toContain("attention.budget_held");
  },
);
