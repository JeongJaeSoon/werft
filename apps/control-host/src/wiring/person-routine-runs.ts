import { SlackApiError, SlackRateLimitedError } from "@werft-ai/chat-slack";
import {
  createDatabaseAgentAuthority,
  createPostgresAgentBudgetStore,
  createPostgresAgentStore,
  createPostgresConversationStore,
  createPostgresPersonRoutineStore,
  createPostgresPersonRunLines,
  createPostgresSecretStore,
  type Database,
  findLiveRole,
  providerRefused,
  threadOfRoutineRun,
} from "@werft-ai/db";
import {
  createDmRequester,
  type PersonRoutinePassDeps,
  personRoutinePlaces,
  runPersonRoutinePass,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";

type PassOptions = { limit: number; deadline: number };

/**
 * `channels`, and then the runs of the routines people set with the assistant,
 * whose lines go through the same outbox. One that fails is logged and leaves
 * what `channels` did as it is.
 */
export function withPersonRoutineRuns<T>(
  deps: {
    db: Database;
    secretKey: Parameters<typeof createPostgresSecretStore>[1];
    outbox: Pick<SurfaceOutboxWriter, "enqueue">;
    authorization: Parameters<typeof createDmRequester>[0]["authorization"];
    sessions: PersonRoutinePassDeps["sessions"];
    botApi: {
      openDirectMessage(botToken: string, userId: string): Promise<string>;
    };
    logger: PersonRoutinePassDeps["logger"];
  },
  channels: (options: PassOptions) => Promise<T>,
): (options: PassOptions) => Promise<T> {
  const { db, logger } = deps;
  const agents = createPostgresAgentStore(db);
  const conversations = createPostgresConversationStore(db);
  const pass: PersonRoutinePassDeps = {
    store: createPostgresPersonRoutineStore(db),
    placeOf: personRoutinePlaces({
      agents,
      budgets: createPostgresAgentBudgetStore(db),
      providerRefused: (call) => providerRefused(db, call),
    }),
    async conversationOf({ workspaceId, agentId, userId }) {
      const dm = await conversations.findOrCreateConversation({
        kind: "dm",
        workspaceId,
        agentId,
        personUserId: userId,
      });
      return dm.id;
    },
    requester: createDmRequester({
      authorization: deps.authorization,
      agents,
      usage: createDatabaseAgentAuthority(db),
      roleOf: (userId, workspaceId) => findLiveRole(db, userId, workspaceId),
    }),
    post: createPostgresPersonRunLines(db, deps.outbox, {
      openDm: personDmOpener(deps),
    }),
    thread: (at) => threadOfRoutineRun(db, at),
    sessions: deps.sessions,
    logger,
  };
  return async (options) => {
    const done = await channels(options);
    try {
      await runPersonRoutinePass(pass, options);
    } catch (error) {
      logger.warn("People's routines were not read; the next pass does", {
        error,
      });
    }
    return done;
  };
}

/** Opens a person's DM: an answer of Slack's own is final, no answer is not. */
export function personDmOpener(
  deps: Pick<
    Parameters<typeof withPersonRoutineRuns>[0],
    "db" | "secretKey" | "botApi" | "logger"
  >,
): Parameters<typeof createPostgresPersonRunLines>[2]["openDm"] {
  const secrets = createPostgresSecretStore(deps.db, deps.secretKey);
  return async ({ workspaceId, slackAppId, slackUserId }) => {
    const bot = await secrets.get({
      workspaceId,
      owner: { kind: "slack_app", id: slackAppId },
      purpose: "slack_bot_token",
    });
    if (bot === null) return "refused";
    try {
      return {
        channelId: await deps.botApi.openDirectMessage(bot, slackUserId),
      };
    } catch (error) {
      const refused =
        error instanceof SlackApiError &&
        error.answered &&
        !(error instanceof SlackRateLimitedError);
      deps.logger.warn("Slack DM for a routine's run could not be opened", {
        error_code: error instanceof SlackApiError ? error.code : null,
        tried_again: !refused,
      });
      return refused ? "refused" : "later";
    }
  };
}
