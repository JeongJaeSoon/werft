import {
  createPostgresDmMoveStore,
  createPostgresDmTalkReadStore,
  createPostgresSessionStops,
  createPostgresTopicTurnContexts,
  createPostgresTurnInterrupts,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createDmMoves,
  createInterruptService,
  type DmMoves,
  type SessionService,
  type SurfaceAppStore,
  type ThreadPostTexts,
} from "@werft-ai/platform";
import { type SlackAuthorApi, slackCarriedAuthors } from "./carried-authors.ts";
import { agentSlackBotToken } from "./chat-slack.ts";
import type { SecretStoreSource } from "./slack-api.ts";

/** Moving a message between a person's DM and the threads of its work. */
export function wireDmMoves(deps: {
  db: Database;
  authorization: AuthorizationPolicy;
  sessions: SessionService;
  postTexts: ThreadPostTexts;
  slack: SlackAuthorApi;
  appStore: SurfaceAppStore;
  secrets: SecretStoreSource;
  logger: StructuredLogger;
}): DmMoves {
  const { db, authorization, logger, postTexts, sessions } = deps;
  return createDmMoves({
    authorization,
    sessions,
    postTexts,
    store: createPostgresDmMoveStore(db),
    talks: createPostgresDmTalkReadStore(db),
    stops: createPostgresSessionStops(db),
    interrupts: createInterruptService({
      authorization,
      store: createPostgresTurnInterrupts(db, { logger }),
    }),
    // A DM is shared with no organization: nothing of a channel is read here.
    talkBefore: createPostgresTopicTurnContexts(db, async () => null, postTexts)
      .talkBefore,
    carriedAuthors: slackCarriedAuthors({
      db,
      slack: deps.slack,
      botToken: (workspaceId, agentId) =>
        agentSlackBotToken(
          { apps: deps.appStore, secrets: deps.secrets() },
          workspaceId,
          agentId,
        ),
      logger,
    }),
  });
}
