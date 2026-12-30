import type { UserLocale } from "../access-control/auth.ts";

/** What pressing a routine's card does. */
export const ROUTINE_CARD_ACT_VALUES = [
  "make",
  "change",
  "stop",
  "run_now",
  "resume",
] as const;
export type RoutineCardAct = (typeof ROUTINE_CARD_ACT_VALUES)[number];

/**
 * What came of a press. `done`: it did what the card said. `changed`: the
 * routine, or the card, was changed since it was shown, so nothing was done
 * and the card shows how it is now. `over`: the card was pressed before.
 */
export const ROUTINE_CARD_PRESS_VALUES = ["done", "changed", "over"] as const;
export type RoutineCardPress = (typeof ROUTINE_CARD_PRESS_VALUES)[number];

const TITLES: Readonly<
  Record<UserLocale, Readonly<Record<RoutineCardAct, string>>>
> = {
  ko: {
    make: "루틴 만들기",
    change: "루틴 바꾸기",
    stop: "루틴 멈추기",
    run_now: "루틴 지금 한 번 돌리기",
    resume: "루틴 다시 켜기",
  },
  ja: {
    make: "ルーティンの作成",
    change: "ルーティンの変更",
    stop: "ルーティンの停止",
    run_now: "ルーティンを今すぐ1回実行",
    resume: "ルーティンの再開",
  },
  en: {
    make: "Make a routine",
    change: "Change a routine",
    stop: "Pause a routine",
    run_now: "Run a routine once now",
    resume: "Turn a routine back on",
  },
};

/** The card in one line: what a Slack notification says of it. */
export const routineCardTitle = (
  locale: UserLocale,
  act: RoutineCardAct,
  name: string,
) => `${TITLES[locale][act]}: ${name}`;
