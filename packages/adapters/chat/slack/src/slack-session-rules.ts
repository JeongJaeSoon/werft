import { koreanParticle, type UserLocale } from "@werft-ai/contracts";
import {
  SLACK_SUMMARY_MESSAGES,
  summarizeToolRequest,
} from "./slack-prompt-summary.ts";

export type SlackSessionRule = { toolName: string; ruleContent?: string };

/** What a rule stops asking about; `{named}` is the tool, in the card's words. */
const RULE_COPY: Readonly<
  Record<
    UserLocale,
    {
      startingWith: (start: string) => string;
      command: (command: string) => string;
      only: (named: string, within: string) => string;
      named: (verb: string) => string;
    }
  >
> = {
  ko: {
    startingWith: (start) =>
      `${start}${koreanParticle(start, "으로", "로")} 시작하는 명령`,
    command: (command) => `${command} 명령`,
    only: (named, within) => `${named}(${within})`,
    named: (verb) => verb,
  },
  ja: {
    startingWith: (start) => `${start} で始まるコマンド`,
    command: (command) => `${command} コマンド`,
    only: (named, within) => `${named}(${within})`,
    named: (verb) => verb,
  },
  en: {
    startingWith: (start) => `commands that start with ${start}`,
    command: (command) => `the command ${command}`,
    only: (named, within) => `${named} (${within})`,
    named: (verb) => `"${verb}"`,
  },
};

// The engine's two ways to write "this and anything after it".
const PREFIX = /^(.*?)(?::\*| \*)$/s;

/**
 * The offered rules as a person reads them, for the card and its confirm
 * dialog: which commands, or which tool, are not asked about again.
 */
export function sessionRulesText(
  rules: readonly SlackSessionRule[],
  locale: UserLocale,
): string {
  const copy = RULE_COPY[locale];
  return rules
    .map(({ toolName, ruleContent }) => {
      const { verb } = summarizeToolRequest(toolName, {}, {}, locale);
      const named = copy.named(verb);
      if (ruleContent === undefined) return named;
      if (verb !== SLACK_SUMMARY_MESSAGES[locale].runCommand) {
        return copy.only(named, ruleContent.replace(/^domain:/, ""));
      }
      const start = PREFIX.exec(ruleContent)?.[1];
      // A `*` left in what comes before is the engine's too, so the rule is
      // shown whole.
      return start !== undefined && start !== "" && !start.includes("*")
        ? copy.startingWith(start)
        : copy.command(ruleContent);
    })
    .join(", ");
}

const NOT_ASKED: Readonly<Record<UserLocale, (rules: string) => string>> = {
  ko: (rules) =>
    `'이 세션 동안 허용'을 누르면 이 세션 동안 ${rules}${koreanParticle(rules, "은", "는")} 다시 묻지 않아요`,
  ja: (rules) =>
    `「このセッション中は許可」を押すと、このセッション中は ${rules}を再び確認しません`,
  en: (rules) =>
    `With "Allow for session", you are not asked again in this session about ${rules}`,
};

/** Beside the session button: what it gives up. */
export const sessionRulesNotAsked = (rules: string, locale: UserLocale) =>
  NOT_ASKED[locale](rules);
