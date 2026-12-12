import {
  createPostgresConversationRolloutStore,
  type Database,
} from "@werft-ai/db";
import type { AuthorizationPolicy } from "@werft-ai/platform";
import { createConversationRolloutAdmin } from "../api/routes/surface/conversation-rollout-admin.ts";

export function wireConversationRolloutAdmin(deps: {
  authorization: AuthorizationPolicy;
  db: Database;
}) {
  return createConversationRolloutAdmin({
    authorization: deps.authorization,
    store: createPostgresConversationRolloutStore(deps.db),
  });
}
