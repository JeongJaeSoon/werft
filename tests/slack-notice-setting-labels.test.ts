import { expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES, type UserLocale } from "@werft-ai/contracts";
import { commonEn, commonJa, commonKo } from "../apps/web/src/i18n/common.ts";
import {
  executionLimitsEn,
  executionLimitsJa,
  executionLimitsKo,
} from "../apps/web/src/i18n/execution-limits.ts";

// A Slack notice that names a setting to raise names it as the Execution
// limits screen labels it, in each language, quoted as that language quotes.
const SCREEN: Record<UserLocale, Record<string, string>> = {
  ko: executionLimitsKo,
  en: executionLimitsEn,
  ja: executionLimitsJa,
};
const quoted: Record<UserLocale, (label: string) => string> = {
  ko: (label) => `'${label}'`,
  en: (label) => `“${label}”`,
  ja: (label) => `「${label}」`,
};
const NAMED = {
  sessionLimitSpend: ["limits.cost.label", "limits.tokens.label"],
} as const;
// No setting lets a metered call through to a model of unknown price, so
// these notices point to no limit to raise.
const NAMES_NO_LIMIT = [
  "unknownPriceTokens",
  "budgetAccountUserAndUnknownPrice",
  "budgetAccountTeamAndUnknownPrice",
  "sessionLimitUnknownPrice",
] as const;

const ROLES: Record<UserLocale, Record<string, string>> = {
  ko: commonKo,
  en: commonEn,
  ja: commonJa,
};

for (const locale of ["ko", "en", "ja"] as const) {
  test(`the settings a notice names are the screen's labels (${locale})`, () => {
    const screen = SCREEN[locale];
    const title = screen["limits.title"];
    if (title === undefined) throw new Error("no screen title");
    for (const [message, keys] of Object.entries(NAMED)) {
      const text = SLACK_NOTICE_MESSAGES[locale][message as keyof typeof NAMED];
      expect(text).toContain(locale === "ja" ? quoted.ja(title) : title);
      // Only the owner may change Execution limits (installation.settings.manage).
      const owner = ROLES[locale]["role.owner"];
      if (owner === undefined) throw new Error("no owner role");
      expect(text.toLowerCase()).toContain(owner.toLowerCase());
      for (const key of keys) {
        const label = screen[key];
        if (label === undefined) throw new Error(`no label ${key}`);
        expect(text).toContain(quoted[locale](label));
      }
    }
  });

  test(`a notice about a model of unknown price names no limit (${locale})`, () => {
    const screen = SCREEN[locale];
    const title = screen["limits.title"];
    if (title === undefined) throw new Error("no screen title");
    for (const message of NAMES_NO_LIMIT) {
      expect(SLACK_NOTICE_MESSAGES[locale][message]).not.toContain(title);
    }
  });
}
