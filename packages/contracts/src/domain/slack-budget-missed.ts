import type { UserLocale } from "../access-control/auth.ts";
import {
  normalizeSessionTitle,
  SESSION_TITLE_MAX_GRAPHEMES,
  titleGraphemes,
} from "../api/session.ts";
import type { SlackNoticeMessage, SlackSaid } from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

export type BudgetMissed = {
  /**
   * A reminder a person asked for, one the agent set itself, a routine that
   * runs once, or one that runs again.
   */
  work: "reminder" | "own_reminder" | "once" | "routine";
  /** As people know it; null where the thread may not be told it. */
  name: string | null;
  /**
   * The month's budget is used up, or what is left is too little for one
   * call. `untold`: another organization may read the line, so the budget is
   * not spoken of.
   */
  why: "spent" | "short" | "untold";
  /** Of a routine that runs again: whose others rest in the channel too. */
  agentName?: string;
};

const TELLS = {
  reminder: ["budgetMissedReminder", "missedReminder"],
  own_reminder: ["budgetMissedOwnReminder", "missedReminder"],
  once: ["routineBudgetShortOnce", "missedRoutineOnce"],
  routine: ["routineBudgetShort", "missedRoutine"],
} as const satisfies Record<
  BudgetMissed["work"],
  readonly [told: SlackNoticeMessage, untold: SlackNoticeMessage]
>;

const BUDGET: Record<UserLocale, Record<"spent" | "short", string>> = {
  ko: {
    spent: "이번 달 에이전트 예산을 다 써서",
    short: "이번 달 에이전트 예산이 모자라서",
  },
  en: {
    spent: "This agent has used all of this month's budget",
    short: "This agent doesn't have enough budget left this month",
  },
  ja: {
    spent: "このエージェントは今月の予算を使い切ったため",
    short: "このエージェントは今月の予算が足りないため",
  },
};

const QUOTED: Record<UserLocale, (name: string) => string> = {
  ko: (name) => `‘${name}’ `,
  en: (name) => ` "${name}"`,
  ja: (name) => `「${name}」`,
};

/** In one line, cut where a title is. */
function shown(name: string | null): string | null {
  const line = normalizeSessionTitle(name ?? "");
  if (line === "") return null;
  const parts = titleGraphemes(line);
  return parts.length <= SESSION_TITLE_MAX_GRAPHEMES
    ? line
    : `${parts.slice(0, SESSION_TITLE_MAX_GRAPHEMES - 1).join("")}…`;
}

/**
 * What is said of work no one was waiting beside, as the agent's budget kept
 * it from being done. The names go in as given, in one pass, so neither is
 * read as a placeholder; the renderer escapes them.
 */
export function budgetMissedSaid(
  locale: UserLocale,
  { work, name, why, agentName }: BudgetMissed,
): SlackSaid {
  const [told, untold] = TELLS[work];
  const tells = why === "untold" ? untold : told;
  const line = shown(name);
  const given: Record<string, string> = {
    budget: why === "untold" ? "" : BUDGET[locale][why],
    name: line === null ? "" : QUOTED[locale](line),
    agent: agentName ?? "",
  };
  return {
    tells,
    text: SLACK_NOTICE_MESSAGES[locale][tells].replace(
      /\{(budget|name|agent)\}/g,
      (_, key: string) => given[key] ?? "",
    ),
  };
}
