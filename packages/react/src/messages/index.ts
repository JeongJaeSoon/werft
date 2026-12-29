import { callsEn, callsJa, callsKo } from "./calls.ts";
import { checkpointsEn, checkpointsJa, checkpointsKo } from "./checkpoints.ts";
import { flowEn, flowJa, flowKo } from "./flow.ts";
import { formsEn, formsJa, formsKo } from "./forms.ts";
import {
  githubFailuresEn,
  githubFailuresJa,
  githubFailuresKo,
} from "./github-failures.ts";
import { inputFolderEn, inputFolderJa, inputFolderKo } from "./input-folder.ts";
import { receiptEn, receiptJa, receiptKo } from "./receipt.ts";
import { requestsEn, requestsJa, requestsKo } from "./requests.ts";
import {
  sessionCarryEn,
  sessionCarryJa,
  sessionCarryKo,
} from "./session-carry.ts";
import {
  sessionFilesEn,
  sessionFilesJa,
  sessionFilesKo,
} from "./session-files.ts";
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
  sessionNoticesEn,
  sessionNoticesJa,
  sessionNoticesKo,
} from "./session-notices.ts";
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
import { talkEn, talkJa, talkKo } from "./talk.ts";

export {
  flowEn,
  flowJa,
  flowKo,
  formsEn,
  formsJa,
  formsKo,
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
  | keyof typeof callsKo
  | keyof typeof checkpointsKo
  | keyof typeof inputFolderKo
  | keyof typeof sessionCarryKo
  | keyof typeof sessionFilesKo
  | keyof typeof sessionForksKo
  | keyof typeof sessionHandoffsKo
  | keyof typeof sessionNoticesKo
  | keyof typeof sessionRecordKo
  | keyof typeof sessionRestartsKo
  | keyof typeof sessionStoppedKo
  | keyof typeof flowKo
  | keyof typeof formsKo
  | keyof typeof githubFailuresKo
  | keyof typeof receiptKo
  | keyof typeof requestsKo
  | keyof typeof statusKo
  | keyof typeof talkKo;
export type ModuleMessages = Readonly<Record<ModuleMessageKey, string>>;

export const defaultMessages: Readonly<Record<Locale, ModuleMessages>> = {
  ko: {
    ...sessionsKo,
    ...callsKo,
    ...checkpointsKo,
    ...inputFolderKo,
    ...sessionCarryKo,
    ...sessionFilesKo,
    ...sessionForksKo,
    ...sessionHandoffsKo,
    ...sessionNoticesKo,
    ...sessionRecordKo,
    ...sessionRestartsKo,
    ...sessionStoppedKo,
    ...flowKo,
    ...formsKo,
    ...githubFailuresKo,
    ...receiptKo,
    ...requestsKo,
    ...statusKo,
    ...talkKo,
  },
  ja: {
    ...sessionsJa,
    ...callsJa,
    ...checkpointsJa,
    ...inputFolderJa,
    ...sessionCarryJa,
    ...sessionFilesJa,
    ...sessionForksJa,
    ...sessionHandoffsJa,
    ...sessionNoticesJa,
    ...sessionRecordJa,
    ...sessionRestartsJa,
    ...sessionStoppedJa,
    ...flowJa,
    ...formsJa,
    ...githubFailuresJa,
    ...receiptJa,
    ...requestsJa,
    ...statusJa,
    ...talkJa,
  },
  en: {
    ...sessionsEn,
    ...callsEn,
    ...checkpointsEn,
    ...inputFolderEn,
    ...sessionCarryEn,
    ...sessionFilesEn,
    ...sessionForksEn,
    ...sessionHandoffsEn,
    ...sessionNoticesEn,
    ...sessionRecordEn,
    ...sessionRestartsEn,
    ...sessionStoppedEn,
    ...flowEn,
    ...formsEn,
    ...githubFailuresEn,
    ...receiptEn,
    ...requestsEn,
    ...statusEn,
    ...talkEn,
  },
};
