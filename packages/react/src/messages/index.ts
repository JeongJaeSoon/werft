import { flowEn, flowJa, flowKo } from "./flow.ts";
import { formsEn, formsJa, formsKo } from "./forms.ts";
import { sessionsEn, sessionsJa, sessionsKo } from "./sessions.ts";
import { statusEn, statusJa, statusKo } from "./status.ts";

export {
  flowEn,
  flowJa,
  flowKo,
  formsEn,
  formsJa,
  formsKo,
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
  | keyof typeof flowKo
  | keyof typeof formsKo
  | keyof typeof statusKo;
export type ModuleMessages = Readonly<Record<ModuleMessageKey, string>>;

export const defaultMessages: Readonly<Record<Locale, ModuleMessages>> = {
  ko: { ...sessionsKo, ...flowKo, ...formsKo, ...statusKo },
  ja: { ...sessionsJa, ...flowJa, ...formsJa, ...statusJa },
  en: { ...sessionsEn, ...flowEn, ...formsEn, ...statusEn },
};
