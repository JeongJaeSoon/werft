import { type SQL, sql } from "drizzle-orm";

/**
 * Whether the workspace turned calls off for channels shared with another
 * organization, and the channel is one or was never heard not to be: the agent
 * shows no status and no emoji there. Read of what was last heard, as
 * `sharedChannelRefusal` judges a `call`.
 */
export const callsTurnedOff = (
  installationId: SQL,
  channelId: SQL,
): SQL => sql`EXISTS (
  SELECT 1 FROM surface_bindings off_binding
  JOIN workspaces off_workspace ON off_workspace.id = off_binding.workspace_id
  WHERE off_binding.installation_id = ${installationId}
    AND off_binding.external_surface_id = ${channelId}
    AND off_binding.revoked_at IS NULL
    AND (off_binding.external_shared OR off_binding.external_shared_at IS NULL)
    AND off_workspace.settings->>'shared_channel_calls' = 'false')`;

/**
 * Whether connected tools serve the channel of a binding (`b`), as
 * `sharedChannelRefusal` judges them: in one another organization shares, only
 * once both its own switch and the workspace's are on.
 */
export const connectedToolsServe = (b: string): SQL => sql`(
  NOT ${sql.identifier(b)}.external_shared
  OR (${sql.identifier(b)}.shared_tools AND EXISTS (
    SELECT 1 FROM workspaces tools_workspace
    WHERE tools_workspace.id = ${sql.identifier(b)}.workspace_id
      AND tools_workspace.settings->>'shared_channel_tools' = 'true'
      AND tools_workspace.settings->>'shared_channel_calls'
        IS DISTINCT FROM 'false')))`;

/**
 * Whether another organization came into the channel of a binding (`b`) after
 * the conversation turn (`turnId`) began: neither it nor what it set going
 * posts there.
 */
export const sharedAfterTurn = (b: string, turnId: SQL): SQL => sql`(
  ${sql.identifier(b)}.external_shared
  AND EXISTS (SELECT 1 FROM conversation_turns shared_turn
    WHERE shared_turn.id = ${turnId}
      AND shared_turn.created_at < ${sql.identifier(b)}.shared_since))`;
