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
    manager_user_ids: kept(userIdSchema),
    additional_team_ids: kept(teamIdSchema),
    api_key_ids: kept(z.uuid()),
  })
  .strict();
export type ManagingTeamKeep = z.infer<typeof managingTeamKeepSchema>;

/**
 * The agent's managing team. Null is refused: an agent always has one, and
 * this changes which. What `keep` does not name is cut, all of it without one.
 */
export const setAgentManagingTeamRequestSchema = z
  .object({
    team_id: teamIdSchema,
    keep: managingTeamKeepSchema.optional(),
    expected_revision: z.string().min(1).max(128).optional().meta({
      description:
        "The `revision` of the preview this change was decided on. What the change cuts being another list now is 409.",
    }),
  })
  .strict();
export type SetAgentManagingTeamRequest = z.infer<
  typeof setAgentManagingTeamRequestSchema
>;

/** The `changed_at` that was shown; a later change is reviewed anew. */
const shownChange = { changed_at: timestampSchema };
export const reviewManagingTeamChangeRequestSchema = z.discriminatedUnion(
  "part",
  [
    z
      .object({
        part: managingTeamReviewPartSchema.exclude(["api_keys"]),
        ...shownChange,
      })
      .strict(),
    // Looking at the keys settles nothing: someone says that they stay.
    z
      .object({
        part: z.literal("api_keys"),
        keep: z.literal(true),
        ...shownChange,
      })
      .strict(),
  ],
);
export type ReviewManagingTeamChangeRequest = z.infer<
  typeof reviewManagingTeamChangeRequestSchema
>;
