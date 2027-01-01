import { slackCodeChannelStep } from "../code-channels.ts";
import type { PassCalls } from "./calls.ts";
import type { PassStart } from "./start.ts";

export async function keepCodeChannels(parts: PassStart & PassCalls) {
  const {
    reads,
    secretKey,
    outbox,
    botToken,
    consoleOrigin,
    settings,
    deadline,
  } = parts;
  await slackCodeChannelStep(
    {
      ...reads,
      secretKey,
      outbox,
      botToken,
      consoleOrigin,
      leaseMs: settings.leaseMs,
    },
    { limit: settings.batchSize, deadline },
  );
}
