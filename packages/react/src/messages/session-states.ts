import {
  SESSION_STATE_REASON_WORDS,
  SESSION_STATE_WORDS,
  type SessionState,
  type SessionStateReason,
} from "@werft-ai/contracts/session-state";

type Locale = keyof typeof SESSION_STATE_WORDS;
type StateMessages = Record<
  `sessions.status.${SessionState}` | `sessions.reason.${SessionStateReason}`,
  string
>;

/** The words Slack uses too, under the keys the screens read them by. */
const statesIn = (locale: Locale) =>
  Object.fromEntries([
    ...Object.entries(SESSION_STATE_WORDS[locale]).map(([state, word]) => [
      `sessions.status.${state}`,
      word,
    ]),
    ...Object.entries(SESSION_STATE_REASON_WORDS[locale]).map(
      ([reason, word]) => [`sessions.reason.${reason}`, word],
    ),
  ]) as StateMessages;

export const sessionStatesKo = statesIn("ko");
export const sessionStatesEn = statesIn("en");
export const sessionStatesJa = statesIn("ja");
