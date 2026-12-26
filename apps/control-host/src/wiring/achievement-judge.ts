import {
  createPostgresAchievementJudgments,
  createPostgresJudgmentEgress,
  type Database,
} from "@werft-ai/db";
import {
  createAchievementJudge,
  createDecisionsClient,
  type JudgeConnections,
} from "@werft-ai/platform";
import { oneHostOutbound } from "../api/outbound-http.ts";

type JudgeDeps = Parameters<typeof createAchievementJudge>[0];

/**
 * The achievement judge, not started, with the stores its answers and its
 * egress are kept in. It calls Luna through the egress proxy's credential
 * listener, the one generated titles use, on an `openai_decisions` connection
 * of the installation settings.
 */
export function wireAchievementJudge(
  db: Database,
  deps: Pick<JudgeDeps, "outputs" | "logger"> & {
    connections: JudgeConnections;
    egressUrl: string | null;
  },
) {
  const { connections, egressUrl, logger, outputs } = deps;
  const judgments = createPostgresAchievementJudgments(db);
  const egress = createPostgresJudgmentEgress(db);
  return {
    judgments,
    egress,
    judge: createAchievementJudge({
      store: judgments,
      outputs,
      logger,
      models: connections,
      ...(egressUrl === null
        ? {}
        : {
            luna: {
              connections,
              tokens: egress,
              decisions: createDecisionsClient({
                egressUrl,
                http: oneHostOutbound(egressUrl, { private: true }),
              }),
            },
          }),
    }),
  };
}
