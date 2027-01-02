import {
  type CreateRoutineRequest,
  type LookAroundSource,
  storedAgentGitHubSettingsSchema,
} from "@werft-ai/contracts";
import { NOT_FOUND, SessionServiceError } from "../access-control/index.ts";
import type { createRoutineService } from "./routine-service.ts";
import { badRequest, NOT_LOOK_AROUND } from "./routine-times.ts";

/** What an agent may read, as the places a new routine watches are judged by. */
export function routineSources({
  github,
  workspaceMcp,
  sharingOf,
}: Pick<
  Parameters<typeof createRoutineService>[0],
  "github" | "workspaceMcp" | "sharingOf"
>) {
  /** Catalog ids of the repositories the agent may read now; none while its GitHub is off. */
  const repositoriesOf = async (workspaceId: string, agentId: string) => {
    if ((await github.enabled(workspaceId, agentId)) !== true) {
      return new Set<string>();
    }
    const row = await github.settings(agentId);
    const listed = storedAgentGitHubSettingsSchema.shape.repositories.safeParse(
      row?.repositories,
    );
    return new Set(listed.success ? listed.data : []);
  };

  const serversOnOf = async (workspaceId: string, agentId: string) => {
    const rows = await workspaceMcp.list(workspaceId, agentId);
    if (rows === null) throw NOT_FOUND();
    return new Set(
      rows
        .filter((row) => row.on && !row.unchecked)
        .map((row) => row.serverId.toLowerCase()),
    );
  };

  /** The places a look-around routine is made with, each under a new id; null for a task routine. */
  const sourcesOf = async (
    workspaceId: string,
    agentId: string,
    body: CreateRoutineRequest,
    place: Parameters<typeof sharingOf>[0],
  ): Promise<LookAroundSource[] | null> => {
    if (body.kind === "task") {
      if (body.sources !== null) {
        throw NOT_LOOK_AROUND();
      }
      return null;
    }
    if (body.sources === null) {
      throw badRequest(
        "no_sources",
        "A look-around routine watches one place or more",
      );
    }
    if (body.thread_ts !== null) {
      throw badRequest(
        "look_around_in_thread",
        "A look-around routine is made in a channel, not in a thread",
      );
    }
    const sharing = await sharingOf(place, "listen");
    if (sharing === null) {
      throw new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        "Slack could not say whether another organization shares the channel, retry later",
        { afterSeconds: 1 },
        { reason_code: "sharing_unconfirmed" },
      );
    }
    if (sharing === "external") {
      throw badRequest(
        "look_around_shared_channel",
        "A look-around routine is not made in a channel another organization shares",
      );
    }
    const named = body.sources.map((source) =>
      "repository_id" in source
        ? { ...source, place: source.repository_id }
        : "server_id" in source
          ? { ...source, place: source.server_id.toLowerCase() }
          : { ...source, place: null },
    );
    const seen = new Set<string>();
    for (const [index, source] of named.entries()) {
      const key = JSON.stringify([source.kind, source.place]);
      if (seen.has(key)) {
        throw badRequest(
          "source_repeated",
          `sources.${index} names a place named before it`,
        );
      }
      seen.add(key);
    }
    const repositories = named.some((source) => "repository_id" in source)
      ? await repositoriesOf(workspaceId, agentId)
      : new Set<string>();
    const servers = named.some((source) => "server_id" in source)
      ? await serversOnOf(workspaceId, agentId)
      : new Set<string>();
    return named.map((source, index): LookAroundSource => {
      const id = crypto.randomUUID();
      if (source.kind === "past_tasks") return { id, kind: source.kind };
      if (source.kind === "connector") {
        if (!servers.has(source.place)) {
          throw badRequest(
            "source_unreadable",
            `sources.${index} is not a workspace MCP server the agent has on`,
          );
        }
        return { id, kind: source.kind, serverId: source.place };
      }
      if (!repositories.has(source.repository_id)) {
        throw badRequest(
          "source_unreadable",
          `sources.${index} is not a repository the agent's GitHub settings turn on`,
        );
      }
      return { id, kind: source.kind, repositoryId: source.repository_id };
    });
  };

  return { repositoriesOf, sourcesOf };
}
