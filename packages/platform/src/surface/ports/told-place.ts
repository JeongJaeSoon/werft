/**
 * Where a session told of other channels is about to speak, read at claim.
 * What it was told goes only to who could read it there, asked at each send.
 */
export type SurfaceToldPlace = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  channelId: string;
  dm: boolean;
  /** The DM's person; not read in a channel. */
  personUserId: string | null;
  /** The channels it was told of; null when which is not known. */
  channels: string[] | null;
};

/** The dedupe key of the one line a link's thread is told in their place. */
export const surfaceToldKey = (sessionLinkId: string) =>
  `continues_on_web:${sessionLinkId}`;
