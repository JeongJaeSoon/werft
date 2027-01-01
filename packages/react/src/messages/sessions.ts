import { actionToolsEn, actionToolsJa, actionToolsKo } from "./action-tools.ts";
import {
  backgroundStopsEn,
  backgroundStopsJa,
  backgroundStopsKo,
} from "./background-stops.ts";
import {
  budgetRefusalsEn,
  budgetRefusalsJa,
  budgetRefusalsKo,
} from "./budget-refusals.ts";
import { inputWaitsEn, inputWaitsJa, inputWaitsKo } from "./input-waits.ts";
import {
  lostBranchesEn,
  lostBranchesJa,
  lostBranchesKo,
} from "./lost-branches.ts";
import { remindersEn, remindersJa, remindersKo } from "./reminders.ts";
import {
  repositoryConfigEn,
  repositoryConfigJa,
  repositoryConfigKo,
} from "./repository-config.ts";
import { saveBlockEn, saveBlockJa, saveBlockKo } from "./save-block.ts";
import {
  sessionBlockedEn,
  sessionBlockedJa,
  sessionBlockedKo,
} from "./session-blocked.ts";
import { sessionChatEn, sessionChatJa, sessionChatKo } from "./session-chat.ts";
import {
  sessionComposerEn,
  sessionComposerJa,
  sessionComposerKo,
} from "./session-composer.ts";
import {
  sessionControlEn,
  sessionControlJa,
  sessionControlKo,
} from "./session-control.ts";
import {
  sessionCutTurnsEn,
  sessionCutTurnsJa,
  sessionCutTurnsKo,
} from "./session-cut-turns.ts";
import {
  sessionDetailEn,
  sessionDetailJa,
  sessionDetailKo,
} from "./session-detail.ts";
import {
  sessionEventLinesEn,
  sessionEventLinesJa,
  sessionEventLinesKo,
} from "./session-event-lines.ts";
import {
  sessionEventsEn,
  sessionEventsJa,
  sessionEventsKo,
} from "./session-events.ts";
import {
  sessionFrameEn,
  sessionFrameJa,
  sessionFrameKo,
} from "./session-frame.ts";
import {
  sessionInboxEn,
  sessionInboxJa,
  sessionInboxKo,
} from "./session-inbox.ts";
import {
  sessionLaunchesEn,
  sessionLaunchesJa,
  sessionLaunchesKo,
} from "./session-launches.ts";
import { sessionListEn, sessionListJa, sessionListKo } from "./session-list.ts";
import {
  sessionPendingEn,
  sessionPendingJa,
  sessionPendingKo,
} from "./session-pending.ts";
import {
  sessionRefusalsEn,
  sessionRefusalsJa,
  sessionRefusalsKo,
} from "./session-refusals.ts";
import {
  sessionRestoresEn,
  sessionRestoresJa,
  sessionRestoresKo,
} from "./session-restores.ts";
import {
  sessionRunErrorsEn,
  sessionRunErrorsJa,
  sessionRunErrorsKo,
} from "./session-run-errors.ts";
import {
  sessionSettingsEn,
  sessionSettingsJa,
  sessionSettingsKo,
} from "./session-settings.ts";
import {
  sessionShareEn,
  sessionShareJa,
  sessionShareKo,
} from "./session-share.ts";
import {
  sessionStatesEn,
  sessionStatesJa,
  sessionStatesKo,
} from "./session-states.ts";
import {
  sessionStepsEn,
  sessionStepsJa,
  sessionStepsKo,
} from "./session-steps.ts";
import {
  sessionUsageEn,
  sessionUsageJa,
  sessionUsageKo,
} from "./session-usage.ts";
import { turnOutputEn, turnOutputJa, turnOutputKo } from "./turn-output.ts";
import { unsavedWorkEn, unsavedWorkJa, unsavedWorkKo } from "./unsaved-work.ts";

/**
 * The session module's default messages. The web console spreads them into
 * its own catalogs until its session screens move into this package.
 */
export const sessionsKo = {
  ...actionToolsKo,
  ...backgroundStopsKo,
  ...budgetRefusalsKo,
  ...inputWaitsKo,
  ...lostBranchesKo,
  ...remindersKo,
  ...repositoryConfigKo,
  ...saveBlockKo,
  ...sessionBlockedKo,
  ...sessionChatKo,
  ...sessionComposerKo,
  ...sessionControlKo,
  ...sessionCutTurnsKo,
  ...sessionDetailKo,
  ...sessionEventLinesKo,
  ...sessionEventsKo,
  ...sessionFrameKo,
  ...sessionInboxKo,
  ...sessionLaunchesKo,
  ...sessionListKo,
  ...sessionPendingKo,
  ...sessionRefusalsKo,
  ...sessionRestoresKo,
  ...sessionRunErrorsKo,
  ...sessionSettingsKo,
  ...sessionShareKo,
  ...sessionStatesKo,
  ...sessionStepsKo,
  ...sessionUsageKo,
  ...turnOutputKo,
  ...unsavedWorkKo,
} as const;

export const sessionsEn: Record<keyof typeof sessionsKo, string> = {
  ...actionToolsEn,
  ...backgroundStopsEn,
  ...budgetRefusalsEn,
  ...inputWaitsEn,
  ...lostBranchesEn,
  ...remindersEn,
  ...repositoryConfigEn,
  ...saveBlockEn,
  ...sessionBlockedEn,
  ...sessionChatEn,
  ...sessionComposerEn,
  ...sessionControlEn,
  ...sessionCutTurnsEn,
  ...sessionDetailEn,
  ...sessionEventLinesEn,
  ...sessionEventsEn,
  ...sessionFrameEn,
  ...sessionInboxEn,
  ...sessionLaunchesEn,
  ...sessionListEn,
  ...sessionPendingEn,
  ...sessionRefusalsEn,
  ...sessionRestoresEn,
  ...sessionRunErrorsEn,
  ...sessionSettingsEn,
  ...sessionShareEn,
  ...sessionStatesEn,
  ...sessionStepsEn,
  ...sessionUsageEn,
  ...turnOutputEn,
  ...unsavedWorkEn,
};

export const sessionsJa: Record<keyof typeof sessionsKo, string> = {
  ...actionToolsJa,
  ...backgroundStopsJa,
  ...budgetRefusalsJa,
  ...inputWaitsJa,
  ...lostBranchesJa,
  ...remindersJa,
  ...repositoryConfigJa,
  ...saveBlockJa,
  ...sessionBlockedJa,
  ...sessionChatJa,
  ...sessionComposerJa,
  ...sessionControlJa,
  ...sessionCutTurnsJa,
  ...sessionDetailJa,
  ...sessionEventLinesJa,
  ...sessionEventsJa,
  ...sessionFrameJa,
  ...sessionInboxJa,
  ...sessionLaunchesJa,
  ...sessionListJa,
  ...sessionPendingJa,
  ...sessionRefusalsJa,
  ...sessionRestoresJa,
  ...sessionRunErrorsJa,
  ...sessionSettingsJa,
  ...sessionShareJa,
  ...sessionStatesJa,
  ...sessionStepsJa,
  ...sessionUsageJa,
  ...turnOutputJa,
  ...unsavedWorkJa,
};
