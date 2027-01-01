import type { SlackRole } from "../role.ts";
import { slackRoutineRuns } from "../routine-runs.ts";
import { slackRoutinesThenOutbox } from "../routines-then-outbox.ts";
import type { PassOutbox } from "./outbox.ts";
import { nextStatusesFirst } from "./outbox.ts";
import type { PassStart } from "./start.ts";

/** The routines, then the outbox with all the steps before it queued. */
export async function runRoutines(parts: SlackRole & PassStart & PassOutbox) {
  const {
    nameEarlierNotices,
    config,
    settings,
    logger,
    db,
    pool,
    environment,
    secretKey,
    catalog,
    outbox,
    send,
    deadline,
    drainOutbox,
  } = parts;
  await nameEarlierNotices();
  // A routines' step that fails is logged and leaves the answers their pass.
  await slackRoutinesThenOutbox(
    config,
    settings,
    logger,
    () =>
      slackRoutineRuns({
        db,
        pool,
        environment,
        logger,
        secretKey,
        catalog,
        outbox,
        claimMs: 2 * settings.passBudgetMs,
        ...send,
      })({ limit: settings.batchSize, deadline }),
    (outboxSettings) =>
      drainOutbox({
        ...outboxSettings,
        deadline,
        statusesFirst: nextStatusesFirst(),
      }),
  );
}
