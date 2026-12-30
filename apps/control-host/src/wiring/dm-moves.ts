import {
  createPostgresDmMoveStore,
  createPostgresDmTalkReadStore,
  createPostgresMessageFiles,
  createPostgresSessionStops,
  createPostgresTalkToldStore,
  createPostgresTopicTurnContexts,
  createPostgresTurnInterrupts,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type ChannelReadGate,
  createDmMoves,
  createInterruptService,
  type DmMoves,
  messageFilesAgain,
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
  channelReads: Pick<ChannelReadGate, "standing">;
  /** Absent where the install keeps no files. */
  objects: Parameters<typeof messageFilesAgain>[0]["objects"] | undefined;
  logger: StructuredLogger;
}): DmMoves {
  const { db, authorization, logger, objects, postTexts, sessions } = deps;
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
    talk: createPostgresTalkToldStore(db),
    channelReads: deps.channelReads,
    ...(objects !== undefined && {
      filesAgain: (owner, ids) =>
        messageFilesAgain(
          { store: createPostgresMessageFiles(db), objects },
          owner,
          ids,
        ),
    }),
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
