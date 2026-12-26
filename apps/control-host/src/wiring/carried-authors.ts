import {
  authorsToAsk,
  createPostgresSurfaceBindingStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { CarriedAuthors } from "@werft-ai/platform";
import { createCarriedAuthors, createSlackAudience } from "./chat-slack.ts";
import type { Param } from "./slack-shared.ts";

type CarriedAuthorsDeps = Param<typeof createCarriedAuthors>;

/** The Slack calls that say what an author is, and who shares a channel. */
export type SlackAuthorApi = CarriedAuthorsDeps["slack"] &
  Param<typeof createSlackAudience>["slack"];

/**
 * Slack asked what the authors of posts an input carries are, by the rows
 * kept unless `authorsOf` names them.
 */
export function slackCarriedAuthors(deps: {
  db: Database;
  slack: SlackAuthorApi;
  botToken: CarriedAuthorsDeps["botToken"];
  authorsOf?: CarriedAuthorsDeps["authorsOf"];
  logger: Pick<StructuredLogger, "warn">;
}): CarriedAuthors {
  return createCarriedAuthors({
    authorsOf:
      deps.authorsOf ??
      ((workspaceId, sources) => authorsToAsk(deps.db, workspaceId, sources)),
    botToken: deps.botToken,
    slack: deps.slack,
    audience: createSlackAudience({
      slack: deps.slack,
      bindings: createPostgresSurfaceBindingStore(deps.db),
      logger: deps.logger,
    }),
    logger: deps.logger,
  });
}
