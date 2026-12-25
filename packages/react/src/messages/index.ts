import { checkpointsEn, checkpointsJa, checkpointsKo } from "./checkpoints.ts";
import { flowEn, flowJa, flowKo } from "./flow.ts";
import { formsEn, formsJa, formsKo } from "./forms.ts";
import { receiptEn, receiptJa, receiptKo } from "./receipt.ts";
import {
  sessionForksEn,
  sessionForksJa,
  sessionForksKo,
} from "./session-forks.ts";
import {
  sessionHandoffsEn,
  sessionHandoffsJa,
  sessionHandoffsKo,
} from "./session-handoffs.ts";
import {
  sessionRecordEn,
  sessionRecordJa,
  sessionRecordKo,
} from "./session-record.ts";
import {
  sessionRestartsEn,
  sessionRestartsJa,
  sessionRestartsKo,
} from "./session-restarts.ts";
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
  | keyof typeof sessionHandoffsKo
  | keyof typeof sessionRecordKo
  | keyof typeof sessionRestartsKo
  | keyof typeof sessionStoppedKo
  | keyof typeof flowKo
  | keyof typeof formsKo
  | keyof typeof receiptKo
  | keyof typeof statusKo;
export type ModuleMessages = Readonly<Record<ModuleMessageKey, string>>;

export const defaultMessages: Readonly<Record<Locale, ModuleMessages>> = {
  ko: {
    ...sessionsKo,
    ...checkpointsKo,
    ...sessionForksKo,
    ...sessionHandoffsKo,
    ...sessionRecordKo,
    ...sessionRestartsKo,
    ...sessionStoppedKo,
    ...flowKo,
    ...formsKo,
    ...receiptKo,
    ...statusKo,
  },
  ja: {
    ...sessionsJa,
    ...checkpointsJa,
    ...sessionForksJa,
    ...sessionHandoffsJa,
    ...sessionRecordJa,
    ...sessionRestartsJa,
    ...sessionStoppedJa,
    ...flowJa,
    ...formsJa,
    ...receiptJa,
    ...statusJa,
  },
  en: {
    ...sessionsEn,
    ...checkpointsEn,
    ...sessionForksEn,
    ...sessionHandoffsEn,
    ...sessionRecordEn,
    ...sessionRestartsEn,
    ...sessionStoppedEn,
    ...flowEn,
    ...formsEn,
    ...receiptEn,
    ...statusEn,
  },
};
