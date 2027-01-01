import type { ConversationTopicId } from "@werft-ai/contracts";
import {
  createPostgresSurfaceBindingStore,
  createPostgresTalkFoldStore,
  createPostgresTalkToldStore,
  createPostgresTopicTurnContexts,
} from "@werft-ai/db";
import { createPostgresEarlierWork } from "@werft-ai/db/earlier-work";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type ChannelReadGate,
  createTalkFolder,
  createThreadPostTexts,
  type EarlierWorkStore,
  type TalkBefore,
  type TalkFolder,
  type TalkToldStore,
  type ThreadPostTexts,
} from "@werft-ai/platform";
import { wireChannelReadGate } from "./channel-reading.ts";
import { wireConversationCallExecutor } from "./conversation-calls.ts";
import { activeM1Release } from "./m1-judgments.ts";
import { wireSlackThreadReader } from "./slack-api.ts";

/** What new work reads: the channels its request may use, and its DM's talk. */
export function wireTaskReads(
  deps: Parameters<typeof wireChannelReadGate>[0],
): {
  channelReads: ChannelReadGate;
  talkBefore: TalkBefore;
  ownWordsBefore: TalkBefore;
  earlier: EarlierWorkStore;
  talk: TalkToldStore;
} {
  const { db, logger } = deps;
  const { talkBefore, ownWordsBefore } = createPostgresTopicTurnContexts(
    db,
    // A DM is shared with no organization: nothing of a channel is read here.
    async () => null,
    createThreadPostTexts({
      threads: wireSlackThreadReader({
        ...deps,
        bindings: createPostgresSurfaceBindingStore(db),
      }),
      logger,
    }),
  );
  return {
    channelReads: wireChannelReadGate(deps),
    talkBefore,
    ownWordsBefore,
    earlier: createPostgresEarlierWork(db),
    talk: createPostgresTalkToldStore(db),
  };
}

type ExecutorDeps = Parameters<typeof wireConversationCallExecutor>[0];

/**
 * Sums up the talk a turn is handed out of, beside the turn: what the talk
 * came to before it is written, and the turn waits for none of it. Without an
 * `egressUrl` no model is reached, and a talk keeps its newest messages alone.
 */
export function wireTalkFolding(
  deps: Omit<ExecutorDeps, "egressUrl" | "logger"> &
    Parameters<typeof activeM1Release>[0] & { logger: StructuredLogger },
  { postTexts }: { postTexts: ThreadPostTexts },
  egressUrl: string | null,
): (topicId: ConversationTopicId) => void {
  const { logger } = deps;
  if (egressUrl === null) return () => {};
  return foldingBeside(
    createTalkFolder({
      store: createPostgresTalkFoldStore(deps.db),
      postTexts,
      release: activeM1Release(deps),
      executor: wireConversationCallExecutor({ ...deps, egressUrl }),
    }),
    logger,
  );
}

const foldingBeside =
  (folder: TalkFolder, logger: Pick<StructuredLogger, "info" | "warn">) =>
  (topicId: ConversationTopicId): void => {
    void folder.fold(topicId).then(
      (came) => {
        if (came === "not_due" || came === "busy") return;
        logger.info("Talk summed up", {
          event: "conversation.talk_fold",
          topic_id: topicId,
          outcome: came,
        });
      },
      (error: unknown) =>
        logger.warn("Talk not summed up", {
          event: "conversation.talk_fold.failed",
          topic_id: topicId,
          error: error instanceof Error ? error.name : "unknown",
        }),
    );
  };
