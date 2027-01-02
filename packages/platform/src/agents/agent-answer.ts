import {
  type AgentDetail,
  type BehaviorValues,
  releaseModel,
  withToolPolicy,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  wouldAllow,
} from "../access-control/index.ts";
import type { AgentRecord, AgentStore } from "./ports/agent-store.ts";
import { type InstalledLevels, unavailableLevels } from "./security-level.ts";

type Deps = {
  authorization: AuthorizationPolicy;
  store: Pick<AgentStore, "toolPolicy">;
  installedIsolation?: () => InstalledLevels;
};

const behaviorValues = (
  connectionId: string,
  model: string,
): BehaviorValues => ({ connection_id: connectionId, model });

function withBehavior(deps: Deps, record: AgentRecord): AgentDetail {
  const cardOf = (versionId: string) =>
    record.versions.find((version) => version.id === versionId)?.card;
  const active = record.active_settings;
  const activeCard = active ? cardOf(active.version_id) : undefined;
  const { draft } = record;
  const draftCard = draft ? cardOf(draft.version_id) : undefined;
  const { managing_team_id, managing_team_name, ...agent } = record.agent;
  // The assistant is read on its own route, never as an agent.
  if (managing_team_id === null || managing_team_name === null)
    throw NOT_FOUND();
  return {
    ...record,
    agent: { ...agent, managing_team_id, managing_team_name },
    unavailable_security_levels: unavailableLevels(deps.installedIsolation?.()),
    standard_runtime_available: deps.installedIsolation?.().standard === true,
    effective_behavior: {
      applied:
        active && activeCard
          ? behaviorValues(
              active.connection_id,
              releaseModel(active) ?? activeCard.model,
            )
          : null,
      draft:
        draft && draftCard
          ? behaviorValues(draft.connection_id, draftCard.model)
          : null,
    },
  };
}

/**
 * An agent as its routes answer it. The card a save would go on from holds
 * the agent's tool permissions as they are now.
 */
export async function agentAnswer(
  deps: Deps,
  caller: Caller,
  record: AgentRecord,
): Promise<AgentDetail> {
  const detail = withBehavior(deps, record);
  const { id } = detail.agent;
  const policy = await deps.store.toolPolicy?.({
    workspaceId: caller.ownerId,
    agentId: id,
    manages: await wouldAllow(deps.authorization, caller, "agent.manage", {
      kind: "agent",
      id,
    }),
  });
  if (!policy) return detail;
  const current =
    detail.draft?.version_id ??
    detail.active_settings?.version_id ??
    detail.versions.at(-1)?.id;
  return {
    ...detail,
    versions: detail.versions.map((version) =>
      version.id === current
        ? { ...version, card: withToolPolicy(version.card, policy) }
        : version,
    ),
  };
}
