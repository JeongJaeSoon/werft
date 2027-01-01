import {
  createPostgresHandoffLineStore,
  createPostgresPostRemovalStore,
  createPostgresSurfaceBindingStore,
  slackCardToken,
} from "@werft-ai/db";
import {
  slackOutboxSharing,
  wireOutboxReadChecks,
} from "../../wiring/channel-reading.ts";
import {
  createSlackEnqueueErrors,
  drainSlackOutbox,
} from "../../wiring/chat-slack.ts";
import { tracedSlackDelivery } from "../../wiring/slack-tracing.ts";
import { outboxStoreDown } from "../outbox-store-down.ts";
import type { SlackRole } from "../role.ts";
import type { PassCalls } from "./calls.ts";
import type { PassMentions } from "./mentions.ts";
import type { PassStart } from "./start.ts";

// The pass child serves pass after pass, so this flips each pass: statuses
// and posts take turns at the start of the outbox window.
let statusesFirst = false;

// Slack's rate limit on opening a DM holds for every pass until it is over.
const dmOpenWait = { until: 0, streak: 0 };

// So does not being told who reads a channel, for the time it is held.
const readersUntold = new Map<string, number>();

// And a post that throws as it is queued is timed from its first throw.
const enqueueErrors = createSlackEnqueueErrors();

export function nextStatusesFirst(): boolean {
  statusesFirst = !statusesFirst;
  return statusesFirst;
}

export type PassOutbox = Awaited<ReturnType<typeof openOutbox>>;

/** How a step sends what waits in the outbox, and the answers of the turns that just ended. */
export async function openOutbox(
  parts: SlackRole &
    PassStart &
    PassCalls &
    PassMentions & { passOver: AbortController },
) {
  const {
    outbox,
    slackApi,
    botToken,
    db,
    secretKey,
    tracer,
    delivery,
    foot,
    members,
    reads,
    passOver,
    logger,
    consoleOrigin,
    mentions,
    settings,
    started,
  } = parts;
  const drainOutbox = (
    by: Pick<
      Parameters<typeof drainSlackOutbox>[0],
      | "batchSize"
      | "leaseMs"
      | "inputHoldMs"
      | "closeLinks"
      | "deadline"
      | "statusesFirst"
      | "queuedOnly"
    >,
  ) =>
    drainSlackOutbox({
      outbox,
      slack: slackApi,
      botToken,
      cardToken: (workspaceId, slackAppId) =>
        slackCardToken(db, secretKey, { workspaceId, slackAppId }),
      delivery: tracedSlackDelivery(tracer, delivery),
      foot,
      bindings: createPostgresSurfaceBindingStore(db),
      members,
      handoffLines: createPostgresHandoffLineStore(db),
      removals: createPostgresPostRemovalStore(db),
      sharingOf: slackOutboxSharing({ db, secretKey, slack: slackApi }),
      ...wireOutboxReadChecks(reads, passOver.signal),
      readersUntold,
      storeDown: outboxStoreDown,
      logger,
      consoleOrigin,
      dmOpenWait,
      enqueueErrors,
      ...by,
    });
  // The answers of the turns that just ended go now, not after every step
  // below. A backlog waits for the outbox's own step from three quarters of
  // the budget on, so those steps keep their time.
  if (mentions.ended > 0) {
    const sent = await drainOutbox({
      batchSize: settings.batchSize,
      leaseMs: settings.leaseMs,
      deadline: started + settings.passBudgetMs * 0.75,
      queuedOnly: true,
    });
    logger.info("Slack outbox pass", sent);
  }
  return { drainOutbox };
}
