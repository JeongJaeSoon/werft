import { z } from "zod";

import { timestampSchema, userIdSchema } from "../shared/index.ts";
import { managingTeamReviewPartSchema } from "./managing-team-change.ts";
import { teamIdSchema } from "./teams.ts";

// What the managing team's routes are asked, apart from what they answer
// (managing-team-change.ts, teams.ts): a client that reads answers alone
// carries none of it.

export const previewManagingTeamChangeQuerySchema = z
  .object({ team_id: teamIdSchema })
  .strict();

const kept = <T extends z.ZodType>(id: T) => z.array(id).optional();

/**
 * What goes over with the agent. Anything not named here is cut, a list left
 * out cutting all of its kind. An id that is no longer there is passed over.
 */
export const managingTeamKeepSchema = z
  .object({
    secret_ids: kept(z.uuid()),
    address_ids: kept(z.uuid()),
    mcp_server_ids: kept(z.uuid()),
    repository_ids: kept(z.string().min(1)),
    admin_user_ids: kept(userIdSchema),
    admin_team_ids: kept(teamIdSchema),
    api_key_ids: kept(z.uuid()),
  })
  .strict();
export type ManagingTeamKeep = z.infer<typeof managingTeamKeepSchema>;

/**
 * The agent's managing team. Null is refused: an agent always has one, and
 * this changes which. What `keep` does not name is cut, all of it without one.
 */
export const setAgentManagingTeamRequestSchema = z
  .object({ team_id: teamIdSchema, keep: managingTeamKeepSchema.optional() })
  .strict();
export type SetAgentManagingTeamRequest = z.infer<
  typeof setAgentManagingTeamRequestSchema
>;

export const reviewManagingTeamChangeRequestSchema = z
  .object({
    part: managingTeamReviewPartSchema,
    /** The `changed_at` that was shown; a later change is reviewed anew. */
    changed_at: timestampSchema,
  })
  .strict();
export type ReviewManagingTeamChangeRequest = z.infer<
  typeof reviewManagingTeamChangeRequestSchema
>;
