import {
  createPostgresChannelMemberStore,
  createPostgresPublishDmStore,
  createPostgresPublishNoticeStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackPeopleKindStore,
  createPostgresSurfaceBindingStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SecretKey, SurfaceOutboxWriter } from "@werft-ai/platform";
import {
  agentSlackBotToken,
  createSlackBotApi,
  createSlackChannelGuests,
  createSlackPublishDm,
  createSlackPublishNotice,
  type SlackChannelMembers,
} from "../wiring/chat-slack.ts";
import { slackApiOptions } from "../wiring/slack-api.ts";

/**
 * What the sweep keeps from one pass to the next: when each agent whose
 * notice waited may be asked again, and where the next page starts. The
 * passes of a process share one, so an agent waiting on an invite costs one
 * question to Slack per minute, not one per pass.
 */
export type PublishNoticeTurn = {
  retryAt: Map<string, number>;
  after: string | null;
};

const shared: PublishNoticeTurn = { retryAt: new Map(), after: null };
const sharedDms = { after: null as string | null };

/**
 * The pass's step that tells each published agent's team channel about it:
 * before the outbox, so a card it writes goes out in the same pass. Slack
 * is asked with the agent's own bot: whether it is in the channel (a public
 * one it joins first), and, from the channel's cached members and the
 * install's people, whether a guest or someone of another organization is in it.
 */
export function slackPublishNotices(deps: {
  db: Database;
  secretKey: SecretKey;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  members: Pick<SlackChannelMembers, "fill">;
  apiUrl: string;
  fetch?: typeof fetch;
  logger: Pick<StructuredLogger, "info" | "warn">;
  turn?: PublishNoticeTurn;
}) {
  const { db } = deps;
  const turn = deps.turn ?? shared;
  const slack = createSlackBotApi(slackApiOptions(deps));
  const botToken = (workspaceId: string, agentId: string) =>
    agentSlackBotToken(
      {
        apps: createPostgresSlackAppStore(db, deps.secretKey),
        secrets: createPostgresSecretStore(db, deps.secretKey),
      },
      workspaceId,
      agentId,
    );
  const guests = createSlackChannelGuests({
    members: createPostgresChannelMemberStore(db),
    fillMembers: (ref) => deps.members.fill(ref),
    people: createPostgresSlackPeopleKindStore(db),
    slack,
    botToken,
    logger: deps.logger,
  });
  const notice = createSlackPublishNotice({
    store: createPostgresPublishNoticeStore(db),
    outbox: deps.outbox,
    slack,
    bindings: createPostgresSurfaceBindingStore(db),
    botToken,
    guests: (question) => guests.guests(question),
    logger: deps.logger,
    retryAt: turn.retryAt,
  });
  return async (options: { limit: number }) => {
    try {
      const swept = await notice.sweep({
        limit: options.limit,
        after: turn.after,
      });
      turn.after = swept.next;
      return swept;
    } finally {
      // The people kinds it began reading land before the pass's pool ends.
      await guests.idle();
    }
  };
}

/**
 * The pass's step that tells the person who first published each agent, in a
 * direct message: nothing to ask Slack, so only the outbox is written, and
 * the outbox goes out in the same pass.
 */
export function slackPublishDms(deps: {
  db: Database;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  logger: Pick<StructuredLogger, "info" | "warn">;
  turn?: { after: string | null };
}) {
  const turn = deps.turn ?? sharedDms;
  const dm = createSlackPublishDm({
    store: createPostgresPublishDmStore(deps.db),
    outbox: deps.outbox,
    logger: deps.logger,
  });
  return async (options: { limit: number }) => {
    const swept = await dm.sweep({ limit: options.limit, after: turn.after });
    turn.after = swept.next;
    return { sent: swept.sent, waiting: 0 };
  };
}

/** Runs a publish step: one that fails is logged and leaves the pass its others. */
export async function slackPublishNoticeStep(
  run: () => Promise<{ sent: number; waiting: number }>,
  logger: Pick<StructuredLogger, "info" | "warn">,
  what = "notices",
): Promise<void> {
  try {
    const { sent, waiting } = await run();
    if (sent > 0) logger.info(`Slack publish ${what} pass`, { sent, waiting });
  } catch (error) {
    logger.warn(`Slack publish ${what} pass failed`, {
      error: error instanceof Error ? error.message : "error",
    });
  }
}
