import { expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES, type UserLocale } from "@werft-ai/contracts";
import { CONSOLE_NAMES } from "@werft-ai/contracts/console-menu";
import {
  settingRowsEn,
  settingRowsJa,
  settingRowsKo,
} from "../apps/web/src/i18n/setting-rows.ts";

// A Slack notice that names a setting to raise names it as the Session rules
// screen labels it, in each language, quoted as that language quotes.
const SCREEN: Record<UserLocale, Record<string, string>> = {
  ko: settingRowsKo,
  en: settingRowsEn,
  ja: settingRowsJa,
};
const quoted: Record<UserLocale, (label: string) => string> = {
  ko: (label) => `'${label}'`,
  en: (label) => `“${label}”`,
  ja: (label) => `「${label}」`,
};
const NAMED = {
  sessionLimitSpend: [
    "setting.session_cost_limit_usd.name",
    "setting.session_token_limit.name",
  ],
} as const;
// No setting lets a metered call through to a model of unknown price, so
// these notices point to no limit to raise.
const NAMES_NO_LIMIT = [
  "unknownPriceTokens",
  "budgetAccountUserAndUnknownPrice",
  "budgetAccountTeamAndUnknownPrice",
  "budgetAccountAgentAndUnknownPrice",
  "sessionLimitUnknownPrice",
] as const;

// The Slack notice's word for whoever changes Session rules.
const OWNER: Record<UserLocale, string> = {
  ko: "오너",
  en: "owner",
  ja: "オーナー",
};

for (const locale of ["ko", "en", "ja"] as const) {
  test(`the settings a notice names are the screen's labels (${locale})`, () => {
    const screen = SCREEN[locale];
    const title = CONSOLE_NAMES.limits[locale];
    for (const [message, keys] of Object.entries(NAMED)) {
      const text = SLACK_NOTICE_MESSAGES[locale][message as keyof typeof NAMED];
      expect(text).toContain(locale === "ja" ? quoted.ja(title) : title);
      expect(text.toLowerCase()).toContain(OWNER[locale].toLowerCase());
      for (const key of keys) {
        const label = screen[key];
        if (label === undefined) throw new Error(`no label ${key}`);
        expect(text).toContain(quoted[locale](label));
      }
    }
  });

  test(`a notice about a model of unknown price names no limit (${locale})`, () => {
    const title = CONSOLE_NAMES.limits[locale];
    for (const message of NAMES_NO_LIMIT) {
      expect(SLACK_NOTICE_MESSAGES[locale][message]).not.toContain(title);
    }
  });
}
