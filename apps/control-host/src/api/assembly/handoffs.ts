import { wireHandoffs } from "../../wiring/handoffs.ts";
import { startDueReads } from "../../wiring/waits.ts";
import type { ApiRouter } from "../app.ts";
import { registerSessionHandoffRoutes } from "../routes/handoffs/session-handoffs.ts";
import type { Access } from "./access.ts";
import type { Agents } from "./agents.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { GitHubApp } from "./github-app.ts";
import type { GitHubWork } from "./github-work.ts";
import type { Sessions } from "./sessions.ts";

export type Handoffs = ReturnType<typeof startHandoffs>;

/** What sessions wait for, and the work agents hand each other. */
export function startHandoffs(
  parts: Environment &
    Databases &
    Catalog &
    Access &
    GitHubApp &
    Agents &
    Sessions &
    GitHubWork,
) {
  const {
    db,
    github,
    tools,
    slackChannelMembers,
    logger,
    writer,
    sessions,
    sessionControls,
    agents,
    sessionPlace,
    installationConfig,
  } = parts;
  const dueReads = startDueReads(
    db,
    github,
    tools,
    slackChannelMembers,
    logger,
    writer,
  );
  const handoffs = wireHandoffs(db, {
    sessions,
    controls: sessionControls,
    agents,
    place: sessionPlace,
    // As long as a request of a session's own waits once it is parked.
    answerTtlMs: async () => (await installationConfig.timedPark()).parkedTtlMs,
    logger,
  });
  const handoffPass = handoffs.pass.start();
  return { dueReads, handoffs, handoffPass };
}

export function handoffsRoutes(router: ApiRouter, parts: Access & Handoffs) {
  const { authorization, handoffs } = parts;
  registerSessionHandoffRoutes(router, {
    authorization,
    handoffs: handoffs.reader,
  });
}
