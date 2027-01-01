import type { SessionAchievement } from "@werft-ai/contracts";
import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import type { Database } from "../queries.ts";
import {
  createPostgresAchievementJudgments as createAchievementJudgmentsWith,
  createPostgresJudgmentEgress as createJudgmentEgressWith,
} from "../sessions/achievement-judgments.ts";
import { withoutWithheldNames } from "../surface/withheld-files.ts";

export * from "../sessions/achievement-judgments.ts";
export * from "../sessions/achievement-rules.ts";
export * from "../sessions/judgment-exchanges.ts";

/**
 * The achievement judgments: a session with a deleted source is not judged,
 * and a file that nobody is given is not named.
 */
export const createPostgresAchievementJudgments = (
  db: Database,
): ReturnType<typeof createAchievementJudgmentsWith> => {
  const store = createAchievementJudgmentsWith(db, sessionSources);
  const named = async (items: readonly SessionAchievement[]) =>
    (await withoutWithheldNames(db, items)).map((item) =>
      item.title === null
        ? { ...item, evidence_id: null, payload: null }
        : item,
    );
  return {
    ...store,
    async list(ownerId, sessionId, viewer) {
      const listed = await store.list(ownerId, sessionId, viewer);
      return listed && { ...listed, items: await named(listed.items) };
    },
    async review(input) {
      const result = await store.review(input);
      if (result.outcome !== "reviewed") return result;
      const [achievement = result.achievement] = await named([
        result.achievement,
      ]);
      return { ...result, achievement };
    },
  };
};

/** The judge's calls, of the sessions that are judged alone. */
export const createPostgresJudgmentEgress = (db: Database) =>
  createJudgmentEgressWith(db, sessionSources);
