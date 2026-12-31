import { queryOptions } from "@tanstack/react-query";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type { GetAssistantResponse } from "@werft-ai/contracts";
import { scopedKey } from "./queries.ts";

/** The workspace's assistant, which no list of agents holds; null until it is turned on. */
export const assistantQuery = (client: ApiClient) =>
  queryOptions({
    // Under "agents": its budget, stop and deletion are an agent's.
    queryKey: scopedKey(client, "agents", { assistant: true }),
    queryFn: async (): Promise<GetAssistantResponse> => {
      try {
        return (await unwrap(
          client.GET("/v1/assistant"),
        )) as GetAssistantResponse;
      } catch (error) {
        // An older api has no assistant.
        if (isApiError(error, "NOT_FOUND")) return { assistant: null };
        throw error;
      }
    },
    retry: false,
  });

/** The caller's own routines with the assistant. */
export const personRoutinesQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: scopedKey(client, "person-routines"),
    queryFn: () => unwrap(client.GET("/v1/assistant/routines")),
    retry: false,
  });
