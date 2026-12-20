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
  sessionFrameEn,
  sessionFrameJa,
  sessionFrameKo,
} from "./session-frame.ts";
import {
  sessionRecordEn,
  sessionRecordJa,
  sessionRecordKo,
} from "./session-record.ts";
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
  | keyof typeof sessionFrameKo
  | keyof typeof sessionRecordKo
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
    ...sessionFrameKo,
    ...sessionRecordKo,
    ...flowKo,
    ...formsKo,
    ...receiptKo,
    ...statusKo,
  },
  ja: {
    ...sessionsJa,
    ...checkpointsJa,
    ...sessionForksJa,
    ...sessionFrameJa,
    ...sessionRecordJa,
    ...flowJa,
    ...formsJa,
    ...receiptJa,
    ...statusJa,
  },
  en: {
    ...sessionsEn,
    ...checkpointsEn,
    ...sessionForksEn,
    ...sessionFrameEn,
    ...sessionRecordEn,
    ...flowEn,
    ...formsEn,
    ...receiptEn,
    ...statusEn,
  },
};
