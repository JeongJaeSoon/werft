import {
  createPostgresAgentBudgetStore,
  createPostgresAssistantDraftStore,
  createPostgresConversationHandingStore,
  type createPostgresConversationReadToolStore,
  createPostgresHandoffReader,
  createPostgresHandoffStore,
  createPostgresWorkReadStore,
  type Database,
  endHandedSession,
} from "@werft-ai/db";
import {
  assistantDraftsPart,
  createConversationHandoffTools,
  createHandoffPass,
  handoffPart,
  mergeSources,
  type ReadBefore,
  type SecretBox,
  type SurfaceAppStore,
  sourceSetOf,
  storedSourceSet,
} from "@werft-ai/platform";
import { slackCarriedAuthors } from "./carried-authors.ts";
import { agentSlackBotToken, createSlackBotApi } from "./chat-slack.ts";
import { type SecretStoreSource, slackApiOptions } from "./slack-api.ts";

type PassDeps = Parameters<typeof createHandoffPass>[0];

/**
 * The posts agents' messages rest on, as what a session's input read before
 * it. Who wrote them is kept with the messages, so they are not read again
 * as posts of the input's own.
 */
function readBefore(sources: readonly unknown[]): ReadBefore {
  const sets = sources.map(sourceSetOf);
  const direct = mergeSources(sets.map((set) => set.direct));
  const inherited = mergeSources(sets.map((set) => set.inherited));
  const restsOn = storedSourceSet({
    direct: direct.keys,
    inherited: inherited.keys,
    overflow:
      direct.overflow || inherited.overflow || sets.some((set) => set.overflow),
  });
  return {
    sources: { direct: [], inherited: [] },
    ...(restsOn === null ? {} : { restsOn }),
    standings: [],
  };
}

const handoffStore = (db: Database, logger: PassDeps["logger"]) =>
  createPostgresHandoffStore(
    db,
    (id, error) =>
      logger.warn("Handoff not settled", {
        handoff_id: id,
        error,
      }),
    (held, error) =>
      logger.warn("Use of a person's own accounts not read", {
        ...("sessionId" in held
          ? { session_id: held.sessionId }
          : { topic_id: held.topicId }),
        error,
      }),
  );

type ConversationDeps = Parameters<typeof createConversationHandoffTools>[0];

/** The same tools as a conversation's turn calls them. */
export function wireConversationHandoffs({
  slack,
  turns,
  ...deps
}: Pick<
  ConversationDeps,
  "agents" | "channelReads" | "others" | "sharingOf"
> & {
  turns: ReturnType<typeof createPostgresConversationReadToolStore>;
  slack: Parameters<typeof slackApiOptions>[0] & {
    db: Database;
    secretKey: SecretBox;
    appStore: SurfaceAppStore;
    secrets: SecretStoreSource;
    logger: PassDeps["logger"];
  };
}) {
  const { db, appStore, secrets, logger } = slack;
  return createConversationHandoffTools({
    ...deps,
    turns,
    handing: createPostgresConversationHandingStore(db, slack.secretKey),
    handoffs: handoffStore(db, logger),
    carriedAuthors: slackCarriedAuthors({
      db,
      slack: createSlackBotApi(slackApiOptions(slack)),
      botToken: (workspaceId, agentId) =>
        agentSlackBotToken(
          { apps: appStore, secrets: secrets() },
          workspaceId,
          agentId,
        ),
      logger,
    }),
  });
}

/**
 * Work agents hand each other: the tools of the built-in `werft` server they
 * do it with, the pass that carries it on, and what the console reads of it.
 */
export function wireHandoffs(
  db: Database,
  deps: Pick<PassDeps, "sessions" | "answerTtlMs" | "logger"> &
    Omit<Parameters<typeof handoffPart>[0], "store" | "updateNotSaved"> &
    Pick<Parameters<typeof assistantDraftsPart>[0], "authorization"> & {
      controls: Parameters<typeof endHandedSession>[1];
    },
) {
  const { agents, answerTtlMs, controls, logger, place, sessions } = deps;
  const store = handoffStore(db, logger);
  const drafts = createPostgresAssistantDraftStore(db);
  return {
    store,
    assistantTools: assistantDraftsPart({
      store,
      drafts,
      agents,
      authorization: deps.authorization,
      place,
      sessions,
      readBefore,
    }),
    tools: handoffPart({
      store,
      agents,
      place,
      updateNotSaved: createPostgresWorkReadStore(db).updateNotSaved,
    }),
    reader: createPostgresHandoffReader(db),
    pass: createHandoffPass({
      store,
      drafts,
      sessions,
      budgets: createPostgresAgentBudgetStore(db),
      place,
      endSession: (sessionId) => endHandedSession(db, controls, sessionId),
      readBefore,
      answerTtlMs,
      logger,
    }),
  };
}
