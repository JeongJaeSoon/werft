import { z } from "zod";
import type { SlackWorkspaceBot } from "./slack-config-api.ts";

export const slackId = z.string().regex(/^[A-Z0-9]{1,64}$/);

/** An account as `users.info` and `users.list` tell it. */
export const slackMember = z.object({
  id: slackId,
  team_id: slackId,
  name: z.string().min(1).max(255),
  real_name: z.string().max(255).optional(),
  profile: z
    .object({ display_name: z.string().max(255).optional() })
    .optional(),
  is_bot: z.boolean().default(false),
  deleted: z.boolean().default(false),
});

export const botOf = (
  member: z.infer<typeof slackMember>,
): SlackWorkspaceBot => ({
  id: member.id,
  teamId: member.team_id,
  name: member.profile?.display_name || member.real_name || member.name,
  deleted: member.deleted,
});
