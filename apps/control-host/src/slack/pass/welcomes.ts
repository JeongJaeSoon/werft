import type { SlackRole } from "../role.ts";
import { slackWelcomeSweep, slackWelcomeSweepStep } from "../welcome-sweep.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function sweepWelcomes(parts: SlackRole & PassStart & PassCalls) {
  const { db, secretKey, outbox, members, calling, logger, settings } = parts;
  // After the publish notices, before the outbox: a welcome it enqueues
  // goes out in this pass, so no welcome waits longer than one pass.
  await slackWelcomeSweepStep(
    () =>
      slackWelcomeSweep({
        db,
        secretKey,
        outbox,
        members,
        ...calling,
        logger,
      })({ limit: settings.batchSize }),
    logger,
  );
}
