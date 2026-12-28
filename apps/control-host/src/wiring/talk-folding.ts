import type { ConversationTopicId } from "@werft-ai/contracts";
import { createPostgresTalkFoldStore } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createTalkFolder,
  type TalkFolder,
  type ThreadPostTexts,
} from "@werft-ai/platform";
import { wireConversationCallExecutor } from "./conversation-calls.ts";
import { activeM1Release } from "./m1-judgments.ts";

type ExecutorDeps = Parameters<typeof wireConversationCallExecutor>[0];

/**
 * Sums up the talk a turn is handed out of, beside the turn: what the talk
 * came to before it is written, and the turn waits for none of it. Without an
 * `egressUrl` no model is reached, and a talk keeps its newest messages alone.
 */
export function wireTalkFolding(
  deps: Omit<ExecutorDeps, "egressUrl" | "logger"> &
    Parameters<typeof activeM1Release>[0] & {
      logger: StructuredLogger;
      egressUrl: string | null;
      postTexts: ThreadPostTexts;
    },
): (topicId: ConversationTopicId) => void {
  const { egressUrl, logger } = deps;
  if (egressUrl === null) return () => {};
  return foldingBeside(
    createTalkFolder({
      store: createPostgresTalkFoldStore(deps.db),
      postTexts: deps.postTexts,
      release: activeM1Release(deps),
      executor: wireConversationCallExecutor({ ...deps, egressUrl }),
    }),
    logger,
  );
}

export const foldingBeside =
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
