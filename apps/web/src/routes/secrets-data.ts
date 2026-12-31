import { queryOptions, useQuery } from "@tanstack/react-query";
import { type ApiClient, unwrap } from "@werft-ai/client";
import type {
  EgressDestination,
  ListAgentApiConnectionsResponse,
  ListApiConnectionsResponse,
} from "@werft-ai/contracts";
import { API_CONNECTION_HOST } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { scopedKey } from "../api/queries.ts";
import { addressOf } from "./egress-allow-requests-data.ts";

export type WorkspaceSecret = ListApiConnectionsResponse["connections"][number];
export type AgentSecret =
  ListAgentApiConnectionsResponse["connections"][number];
/** What both lists tell of one; never a value or any part of one. */
export interface Secret
  extends Omit<WorkspaceSecret, "used_by" | "replaced_by"> {}
type Address = { readonly host: string; readonly port: number };
type AddressRow = Pick<EgressDestination, "host" | "port" | "kind">;

const workspaceSecretsKey = (client: ApiClient) =>
  scopedKey(client, "workspace-api-connections");
const agentSecretsKey = (client: ApiClient, ...agent: string[]) =>
  scopedKey(client, "agent-api-connections", ...agent);

/** A change to one place's secrets may change what an agent uses of the other. */
export const secretKeys = (client: ApiClient) => [
  workspaceSecretsKey(client),
  agentSecretsKey(client),
];

/**
 * An older API does not say what a delete closes. Its list is taken as not
 * read, for a delete would be told of wrongly.
 */
function sayingWhatCloses<List extends { connections: readonly Secret[] }>(
  list: List,
): List {
  const said = list.connections.every(({ hosts }) =>
    hosts.every((host) => host.closes_on_delete !== undefined),
  );
  if (!said) throw new Error("the API is older than this console");
  return list;
}

export const workspaceSecretsQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: workspaceSecretsKey(client),
    queryFn: async () =>
      sayingWhatCloses(
        await unwrap(client.GET("/v1/workspace/api-connections")),
      ),
    retry: false,
    staleTime: 0,
  });

/** The agent's own and the workspace's, as this agent uses them. */
export function useAgentSecrets(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    queryKey: agentSecretsKey(client, agentId),
    queryFn: async () =>
      sayingWhatCloses(
        await unwrap(
          client.GET("/v1/agents/{id}/api-connections", {
            params: { path: { id: agentId } },
          }),
        ),
      ),
    retry: false,
  });
}

/** Registered, with no value saved yet; an older API does not tell. */
export const withoutValue = (secret: Secret) => secret.has_key === false;

/** Werft's own credentials take every address of it, so it is never attached. */
export const neverUsed = (secret: Secret) =>
  secret.hosts.length > 0 && secret.hosts.every(({ unused }) => unused);

/** What a session reads it as; one the API registered may hold several. */
export const secretName = (secret: Secret) =>
  secret.fields.map(({ env_name }) => env_name).join(", ") || secret.name;

export const names = (agents: WorkspaceSecret["used_by"]) =>
  agents.map(({ name }) => name).join(", ");

/** The port is left out where a secret goes by default. */
export const secretAddress = ({ host, port }: Address) =>
  port === 443 && !host.includes(":") ? host : addressOf(host, port);

export const secretAddresses = (secret: Secret) =>
  secret.hosts.map(secretAddress).join(", ");

export const sameNames = (one: Secret, other: Secret) =>
  one.fields.some(({ env_name }) =>
    other.fields.some((field) => field.env_name === env_name),
  );

export const sameAddress = (one: Address, other: Address) =>
  one.host === other.host && one.port === other.port;

/** Whether a row of the allowed addresses is for this address, by itself or by a wildcard. */
export const covers = (row: AddressRow, address: Address) =>
  row.kind !== "block" &&
  row.port === address.port &&
  (row.host === address.host ||
    (row.host.startsWith("*.") && address.host.endsWith(row.host.slice(1))));

/** "api.example.com", "https://api.example.com:8443/"; null for anything else. */
export function parseAddress(text: string): Address | null {
  const [, host = "", given = "443"] =
    /^(?:https:\/\/)?([^:/]+)(?::(\d{1,5}))?\/?$/.exec(
      text.trim().toLowerCase(),
    ) ?? [];
  const port = Number(given);
  if (!API_CONNECTION_HOST.test(host) || host.length > 253) return null;
  if (port < 1 || port > 65_535) return null;
  return { host, port };
}
