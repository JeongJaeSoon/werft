import { slackSharingNow } from "../../wiring/channel-reading.ts";
import { agentRepositoriesOn } from "../../wiring/github-agent-context.ts";
import { slackFollowUpStep, slackFollowUpWakes } from "../follow-up-wakes.ts";
import { slackHandoffWakes } from "../handoff-wakes.ts";
import type { SlackRole } from "../role.ts";
import { slackThreadWaitWakes } from "../thread-wait-wakes.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function wakeFollowUps(parts: SlackRole & PassStart & PassCalls) {
  const {
    db,
    secretKey,
    catalog,
    members,
    slackApi,
    logger,
    settings,
    deadline,
    linkedKinds,
  } = parts;
  // Before the outbox: a follow-up the server let pass, or a wait that ended,
  // leaves its line now.
  const wakeDeps = {
    db,
    secretKey,
    catalog,
    door: members,
    sharingOf: slackSharingNow({ db, secretKey, slack: slackApi }),
    logger,
    claimMs: 2 * settings.passBudgetMs,
  };
  await slackFollowUpStep(
    () => slackFollowUpWakes(wakeDeps)({ limit: settings.batchSize, deadline }),
    logger,
  );
  await slackFollowUpStep(
    () =>
      slackThreadWaitWakes({
        ...wakeDeps,
        repositoriesOf: agentRepositoriesOn(db, catalog),
        kinds: linkedKinds,
      })({ limit: settings.batchSize, deadline }),
    logger,
    "thread waits",
  );
  await slackFollowUpStep(
    () => slackHandoffWakes(wakeDeps)({ deadline }),
    logger,
    "handoffs",
  );
}
