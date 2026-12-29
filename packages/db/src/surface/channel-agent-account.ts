import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { surfaceBindings } from "../schema.ts";

/**
 * Whether a channel's agent account is on, as SQL over `surface_bindings`: as
 * an owner set the channel, or, on a public channel no one set, as the agent's
 * "every public channel" says. Never where Slack last said another
 * organization shares the channel. A guest's pause is apart from this.
 */
export const agentAccountOn = () => sql<boolean>`(
  NOT ${surfaceBindings.externalShared}
  AND COALESCE(${surfaceBindings.agentAccount},
    ${surfaceBindings.surfaceKind} = 'public_channel' AND (
      SELECT a.agent_account_public_channels FROM agents a
      WHERE a.id = ${surfaceBindings.agentId}),
    false))`;

/**
 * The id of the binding a link's thread is judged by: the agent's live one of
 * the channel in the same Slack workspace, so a thread begun before the app
 * was installed again goes on under it, else the one the link was made on.
 */
export const bindingNowOf = (
  link: Record<
    "installationId" | "agentId" | "channelId" | "surfaceBindingId",
    AnyPgColumn
  >,
) => sql`coalesce((
  SELECT nb.id FROM surface_bindings nb
  JOIN slack_installations ni ON ni.id = nb.installation_id
  JOIN slack_installations li ON li.team_id = ni.team_id
  WHERE li.id = ${link.installationId} AND nb.agent_id = ${link.agentId}
    AND nb.external_surface_id = ${link.channelId} AND nb.revoked_at IS NULL
  LIMIT 1), ${link.surfaceBindingId})`;
