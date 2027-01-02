import {
  koreanParticle,
  ruleCovers,
  type UserLocale,
} from "@werft-ai/contracts";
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
    // No particle on a command: which one is right depends on how it is read.
    startingWith: (start) => `앞부분이 ${start}인 명령`,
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
      const covers = ruleCovers(
        {
          tool_name: toolName,
          ...(ruleContent === undefined ? {} : { rule_content: ruleContent }),
        },
        verb === SLACK_SUMMARY_MESSAGES[locale].runCommand,
      );
      switch (covers.kind) {
        case "tool":
          return named;
        case "tool_within":
          return copy.only(named, covers.within);
        case "commands_starting":
          return copy.startingWith(covers.start);
        case "command":
          return copy.command(covers.command);
      }
      return named;
    })
    .join(", ");
}

const NOT_ASKED: Readonly<Record<UserLocale, (rules: string) => string>> = {
  ko: (rules) =>
    `'이 세션 동안 허용'을 누르면 이 세션 동안 ${rules}${koreanParticle(rules, "은", "는")} 다시 묻지 않습니다.`,
  ja: (rules) =>
    `「このセッション中は許可」を押すと、このセッション中は ${rules}を再び確認しません。`,
  en: (rules) =>
    `With "Allow for session", you are not asked again in this session about ${rules}.`,
};

/** Beside the session button: what it gives up. */
export const sessionRulesNotAsked = (rules: string, locale: UserLocale) =>
  NOT_ASKED[locale](rules);
