import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { TeamChangeResponse } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { queryKeysOf } from "../api/queries.ts";

const CHANNEL_ID = /^[CG][A-Z0-9]{8,}$/;
const CHANNEL_LINK = /\/archives\/([CG][A-Z0-9]{8,})(?:[/?#]|$)/;

/**
 * The channel id a person pasted: the id itself, or the one inside a link to
 * the channel (Slack's "Copy link"); null for anything else, a name or a
 * direct message included.
 */
export function parseSlackChannelId(text: string): string | null {
  const typed = text.trim();
  if (CHANNEL_ID.test(typed)) return typed;
  return CHANNEL_LINK.exec(typed)?.[1] ?? null;
}

/**
 * Names the Slack channel a team's agents announce themselves in (null takes
 * it off). The team and the agent lists read it, so they are asked again.
 */
export function useSetTeamManagingChannel(teamId: string) {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return useMutation<TeamChangeResponse, ApiError, string | null>({
    mutationFn: (channelId) =>
      unwrap(
        client.PUT("/v1/teams/{team_id}/managing-slack-channel", {
          params: {
            path: { team_id: teamId },
            header: { "Idempotency-Key": crypto.randomUUID() },
          },
          body: { channel_id: channelId },
        }),
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeysOf(client).teams }),
        queryClient.invalidateQueries({ queryKey: queryKeysOf(client).agents }),
      ]);
    },
  });
}
