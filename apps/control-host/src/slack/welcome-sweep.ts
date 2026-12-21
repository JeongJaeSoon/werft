import {
  createPostgresAgentStore,
  createPostgresChannelMemberStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackPeopleKindStore,
  createPostgresSurfaceBindingStore,
  createPostgresWelcomeDueStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { SecretKey, SurfaceOutboxWriter } from "@werft-ai/platform";
import {
  agentSlackBotToken,
  createSlackBotApi,
  createSlackChannelGuests,
  createSlackWelcome,
  createSlackWelcomeSweep,
  type SlackChannelMembers,
} from "../wiring/chat-slack.ts";
import { slackApiOptions } from "../wiring/slack-api.ts";

/**
 * What the sweep keeps from one pass to the next: when each agent left waiting
 * may be asked again, and where the next page starts. The passes of a process
 * share one, so a channel with a guest costs a read of its members once a
 * minute, not once per pass.
 */
export type WelcomeSweepTurn = {
  retryAt: Map<string, number>;
  after: string | null;
};

const shared: WelcomeSweepTurn = { retryAt: new Map(), after: null };

/**
 * The pass's step that welcomes each agent's home channel once the channel can
 * be said to hold no guest or person of another organization: the only place
 * that decides it, since only here the channel's members are read. Before the
 * outbox, so a welcome it writes goes out in the same pass.
 */
export function slackWelcomeSweep(deps: {
  db: Database;
  secretKey: SecretKey;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  members: Pick<SlackChannelMembers, "fill" | "idle">;
  apiUrl: string;
  fetch?: typeof fetch;
  logger: Pick<StructuredLogger, "info" | "warn">;
  turn?: WelcomeSweepTurn;
}) {
  const { db } = deps;
  const turn = deps.turn ?? shared;
  const slack = createSlackBotApi(slackApiOptions(deps));
  const apps = createPostgresSlackAppStore(db, deps.secretKey);
  const guests = createSlackChannelGuests({
    members: createPostgresChannelMemberStore(db),
    fillMembers: (ref) => deps.members.fill(ref),
    people: createPostgresSlackPeopleKindStore(db),
    slack,
    botToken: (workspaceId, agentId) =>
      agentSlackBotToken(
        { apps, secrets: createPostgresSecretStore(db, deps.secretKey) },
        workspaceId,
        agentId,
      ),
    logger: deps.logger,
  });
  // The question carries no Slack team: the due list names it per install.
  const teams = new Map<string, string>();
  const due = createPostgresWelcomeDueStore(db);
  const welcome = createSlackWelcome({
    agents: createPostgresAgentStore(db),
    bindings: createPostgresSurfaceBindingStore(db),
    apps,
    outbox: deps.outbox,
    join: null,
    guests: async (channel) => {
      const teamId = teams.get(channel.installationId);
      return teamId === undefined
        ? "unknown"
        : guests.guests({ ...channel, teamId });
    },
    logger: deps.logger,
  });
  const sweep = createSlackWelcomeSweep({
    store: {
      async due(limit, after) {
        const page = await due.due(limit, after);
        for (const target of page) {
          teams.set(target.installationId, target.slackTeamId);
        }
        return page;
      },
    },
    welcome,
    settle: async () => {
      await deps.members.idle();
      await guests.idle();
    },
    logger: deps.logger,
    retryAt: turn.retryAt,
  });
  return async (options: { limit: number }) => {
    try {
      const swept = await sweep.sweep({
        limit: options.limit,
        after: turn.after,
      });
      turn.after = swept.next;
      return swept;
    } finally {
      await guests.idle();
    }
  };
}

/** Runs the welcomes' step: one that fails is logged and leaves the pass its others. */
export async function slackWelcomeSweepStep(
  run: () => Promise<{ sent: number; waiting: number }>,
  logger: Pick<StructuredLogger, "info" | "warn">,
): Promise<void> {
  try {
    const { sent, waiting } = await run();
    if (sent > 0) logger.info("Slack welcome sweep pass", { sent, waiting });
  } catch (error) {
    logger.warn("Slack welcome sweep pass failed", {
      error: error instanceof Error ? error.message : "error",
    });
  }
}
