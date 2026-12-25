import { checkpointsEn, checkpointsJa, checkpointsKo } from "./checkpoints.ts";
import { flowEn, flowJa, flowKo } from "./flow.ts";
import { formsEn, formsJa, formsKo } from "./forms.ts";
import {
  githubFailureKey,
  githubFailuresEn,
  githubFailuresJa,
  githubFailuresKo,
} from "./github-failures.ts";
import { receiptEn, receiptJa, receiptKo } from "./receipt.ts";
import {
  sessionForksEn,
  sessionForksJa,
  sessionForksKo,
} from "./session-forks.ts";
import {
  sessionRecordEn,
  sessionRecordJa,
  sessionRecordKo,
} from "./session-record.ts";
import {
  sessionStoppedEn,
  sessionStoppedJa,
  sessionStoppedKo,
} from "./session-stopped.ts";
import { sessionsEn, sessionsJa, sessionsKo } from "./sessions.ts";
import { statusEn, statusJa, statusKo } from "./status.ts";

export {
  flowEn,
  flowJa,
  flowKo,
  formsEn,
  formsJa,
  formsKo,
  githubFailureKey,
  githubFailuresEn,
  githubFailuresJa,
  githubFailuresKo,
  receiptEn,
  receiptJa,
  receiptKo,
  sessionsEn,
  sessionsJa,
  sessionsKo,
  statusEn,
  statusJa,
  statusKo,
};

export const LOCALES = ["ko", "ja", "en"] as const;
export type Locale = (typeof LOCALES)[number];

export type ModuleMessageKey =
  | keyof typeof sessionsKo
  | keyof typeof checkpointsKo
  | keyof typeof sessionForksKo
  | keyof typeof sessionRecordKo
  | keyof typeof sessionStoppedKo
  | keyof typeof flowKo
  | keyof typeof formsKo
  | keyof typeof githubFailuresKo
  | keyof typeof receiptKo
  | keyof typeof statusKo;
export type ModuleMessages = Readonly<Record<ModuleMessageKey, string>>;

export const defaultMessages: Readonly<Record<Locale, ModuleMessages>> = {
  ko: {
    ...sessionsKo,
    ...checkpointsKo,
    ...sessionForksKo,
    ...sessionRecordKo,
    ...sessionStoppedKo,
    ...flowKo,
    ...formsKo,
    ...githubFailuresKo,
    ...receiptKo,
    ...statusKo,
  },
  ja: {
    ...sessionsJa,
    ...checkpointsJa,
    ...sessionForksJa,
    ...sessionRecordJa,
    ...sessionStoppedJa,
    ...flowJa,
    ...formsJa,
    ...githubFailuresJa,
    ...receiptJa,
    ...statusJa,
  },
  en: {
    ...sessionsEn,
    ...checkpointsEn,
    ...sessionForksEn,
    ...sessionRecordEn,
    ...sessionStoppedEn,
    ...flowEn,
    ...formsEn,
    ...githubFailuresEn,
    ...receiptEn,
    ...statusEn,
  },
};
