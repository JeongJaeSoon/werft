import type { ApiRouter } from "../app.ts";
import { startConversationRuntimeEnrollment } from "../conversation-runtime-enrollment.ts";
import {
  createInstallationConfigAdmin,
  sessionArchiveStatusOf,
} from "../installation-config.ts";
import { registerConversationRuntimeTokenRoutes } from "../routes/limits/conversation-runtime-tokens.ts";
import { registerInstallationConfigRoutes } from "../routes/limits/installation-config.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { ConversationTurns } from "./conversation-turns.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Judgments } from "./judgments.ts";

export type ConversationRuntimes = ReturnType<
  typeof enrollConversationRuntimes
>;

/** The conversation runtimes that may take turns. */
export function enrollConversationRuntimes(
  parts: Environment &
    Databases &
    Catalog &
    Access &
    Judgments &
    ConversationTurns,
) {
  const {
    authorization,
    installationConfig,
    installationConfigStore,
    checkpointStorage,
    installed,
    db,
    conversationTurnQueue,
    conversationRuntime,
    ambiguousPaths,
    consoleOrigin,
    listener,
  } = parts;
  const installationConfigAdmin = createInstallationConfigAdmin({
    authorization,
    source: installationConfig,
    store: installationConfigStore,
    sessionArchive: sessionArchiveStatusOf(checkpointStorage),
    liveRuntimes: () => runtimeEnrollment.live(),
    isolation: () => installed,
  });
  const runtimeEnrollment = startConversationRuntimeEnrollment({
    db,
    queue: conversationTurnQueue,
    open: conversationRuntime,
    authorization,
    guard: ambiguousPaths,
    consoleOrigin,
    listener,
  });
  return { installationConfigAdmin, runtimeEnrollment };
}

export function conversationRuntimeRoutes(
  router: ApiRouter,
  parts: ConversationRuntimes,
) {
  const { installationConfigAdmin, runtimeEnrollment } = parts;
  registerInstallationConfigRoutes(router, installationConfigAdmin);
  registerConversationRuntimeTokenRoutes(router, runtimeEnrollment.admin);
}
