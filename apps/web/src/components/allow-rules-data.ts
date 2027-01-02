import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  AgentAutoModeAllowRules,
  AutoModeAllowRule,
  WorkspaceAutoModeAllowRules,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";

/** Where the rules are written: the whole workspace, or one agent. */
export type AllowRulePlace =
  | { readonly kind: "workspace"; readonly id: string }
  | {
      readonly kind: "agent";
      readonly id: string;
      /** The settings in use, whose model decides if the rules apply. */
      readonly settingsId: string | null;
    };

/** An api from before the rules answers 404 for their path. */
export const allowRulesAbsent = (error: unknown) =>
  isApiError(error) && error.status === 404;

const allowRulesKey = (client: ApiClient) =>
  scopedKey(client, "auto-mode-allow-rules");

export function workspaceAllowRulesQuery(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: [...allowRulesKey(client), "workspace", id],
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/auto-mode-allow-rules", {
          params: { path: { id } },
        }),
      ) as Promise<WorkspaceAutoModeAllowRules>,
    enabled: id !== "",
  });
}

/** The rules in the place, with its workspace's above an agent's own. */
export function useAllowRules(place: AllowRulePlace) {
  const { client } = useWerft();
  const workspace = useQuery({
    ...workspaceAllowRulesQuery(client, place.id),
    enabled: place.kind === "workspace" && place.id !== "",
  });
  const agent = useQuery({
    queryKey: [
      ...allowRulesKey(client),
      "agent",
      place.id,
      place.kind === "agent" ? place.settingsId : null,
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/auto-mode-allow-rules", {
          params: { path: { id: place.id } },
        }),
      ) as Promise<AgentAutoModeAllowRules>,
    enabled: place.kind === "agent",
  });
  const read = place.kind === "workspace" ? workspace : agent;
  return {
    error: read.error,
    refetch: read.refetch,
    data: read.data && {
      own: read.data.rules,
      above: agent.data?.workspace_rules ?? [],
      people: read.data.people,
      applies: agent.data?.in_auto_mode !== false,
      /** Null when it could not be told. */
      inAutoMode: agent.data?.in_auto_mode ?? null,
    },
  };
}

/** The latest changes to an agent's own rules, for its change history. */
export function useAllowRuleChanges(agentId: string, enabled: boolean) {
  const { client } = useWerft();
  return useQuery({
    queryKey: [...allowRulesKey(client), "changes", agentId],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/auto-mode-allow-rules/changes", {
          params: { path: { id: agentId } },
        }),
      ),
    enabled,
  });
}

/** Saves a text as a new rule, or in place of `rule`'s. */
export function useSaveAllowRule(place: AllowRulePlace) {
  const { client } = useWerft();
  const reread = useReread();
  const { id } = place;
  return useMutation<
    unknown,
    ApiError,
    { readonly rule: AutoModeAllowRule | null; readonly text: string }
  >({
    mutationFn: ({ rule, text }) => {
      const body = { text };
      if (place.kind === "workspace")
        return unwrap(
          rule
            ? client.PATCH(
                "/v1/workspaces/{id}/auto-mode-allow-rules/{rule_id}",
                { params: { path: { id, rule_id: rule.id } }, body },
              )
            : client.POST("/v1/workspaces/{id}/auto-mode-allow-rules", {
                params: { path: { id } },
                body,
              }),
        );
      return unwrap(
        rule
          ? client.PATCH("/v1/agents/{id}/auto-mode-allow-rules/{rule_id}", {
              params: { path: { id, rule_id: rule.id } },
              body,
            })
          : client.POST("/v1/agents/{id}/auto-mode-allow-rules", {
              params: { path: { id } },
              body,
            }),
      );
    },
    onSettled: reread,
  });
}

export function useDeleteAllowRule(place: AllowRulePlace) {
  const { client } = useWerft();
  const reread = useReread();
  return useMutation<unknown, ApiError, AutoModeAllowRule>({
    mutationFn: (rule) => {
      const params = { path: { id: place.id, rule_id: rule.id } };
      return unwrap(
        place.kind === "workspace"
          ? client.DELETE(
              "/v1/workspaces/{id}/auto-mode-allow-rules/{rule_id}",
              { params },
            )
          : client.DELETE("/v1/agents/{id}/auto-mode-allow-rules/{rule_id}", {
              params,
            }),
      );
    },
    onSettled: reread,
  });
}

/** A workspace's rule is on every agent's list, so a change reads them all again. */
function useReread() {
  const { client } = useWerft();
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: allowRulesKey(client) });
}
