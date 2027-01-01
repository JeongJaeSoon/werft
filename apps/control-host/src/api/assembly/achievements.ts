import { createPostgresAchievementRuleStore } from "@werft-ai/db";
import {
  createAchievementRuleService,
  createSessionAchievementService,
  settingsJudgeConnections,
} from "@werft-ai/platform";
import { wireAchievementJudge } from "../../wiring/achievement-judge.ts";
import type { ApiRouter } from "../app.ts";
import { sessionTitleEgressUrlFromEnv } from "../egress/egress-authorizer.ts";
import {
  registerAchievementRoutes,
  registerSessionAchievementRoutes,
} from "../routes/sessions/achievements.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";

export type Achievements = ReturnType<typeof startAchievements>;

/** The achievement rules and the judge. */
export function startAchievements(
  parts: Environment & Databases & Catalog & CheckpointStorage & Access,
) {
  const { catalogRegistry, authorization, db, checkpoints, logger } = parts;
  const judgeConnections = settingsJudgeConnections(catalogRegistry);
  const achievementRules = createAchievementRuleService({
    authorization,
    store: createPostgresAchievementRuleStore(db),
    judgeConnections,
  });
  const judgeEgressUrl = sessionTitleEgressUrlFromEnv(process.env);
  // A replica judges sessions with new evidence; only it writes achievements.
  const achievements = wireAchievementJudge(db, {
    outputs: checkpoints.outputs,
    logger,
    connections: judgeConnections,
    egressUrl: judgeEgressUrl,
  });
  const achievementJudge = achievements.judge.start();
  return {
    judgeConnections,
    achievementRules,
    judgeEgressUrl,
    achievements,
    achievementJudge,
  };
}

export function achievementsRoutes(
  router: ApiRouter,
  parts: Access & Achievements,
) {
  const { achievementRules, authorization, achievements, judgeConnections } =
    parts;
  registerAchievementRoutes(router, achievementRules);
  registerSessionAchievementRoutes(
    router,
    createSessionAchievementService({
      authorization,
      store: achievements.judgments,
      judgeConnections,
    }),
  );
}
