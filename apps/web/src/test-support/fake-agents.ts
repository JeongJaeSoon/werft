import {
  type AgentCard,
  type AgentDetail,
  type AgentListItem,
  type AgentVersion,
  type agentCardRequestSchema,
  agentListItemSchema,
  type ConnectionOption,
  type SavedSettings,
  type TeamView,
} from "@werft-ai/contracts";
import type { z } from "zod";
import { agentAdminReads, MANAGER_ACTIONS } from "./agent-admins.ts";
import {
  apiError,
  json,
  RECEIPT_ID,
  USER_ID,
  WORKSPACE_ID,
} from "./fake-api.ts";

export const AGENT_ID = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
export const TEAM_ID = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f";
export const TEAM: TeamView = {
  id: TEAM_ID,
  workspace_id: WORKSPACE_ID,
  name: "재무",
  member_count: 2,
  created_by: USER_ID,
  created_at: "2026-10-01T00:00:00.000Z",
  revision: 1,
};
const VERSION_IDS = [
  "6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e",
  "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
  "8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a",
];

/** A card as the console writes it: no role or instructions. */
export const CARD: z.infer<typeof agentCardRequestSchema> = {
  language: "ko",
  model: "claude-sonnet-5",
  capabilities: { mcp: null },
};

const sha = (n: number) => n.toString(16).padStart(64, "0");

/** The connections the fake offers: the second runs only the smaller model. */
export const CONNECTIONS: ConnectionOption[] = [
  {
    id: "anthropic-main",
    kind: "anthropic",
    billing: "metered",
    models: ["claude-haiku-5", "claude-sonnet-5"],
  },
  {
    id: "anthropic-fast",
    kind: "anthropic",
    billing: "metered",
    models: ["claude-haiku-5"],
  },
];

/** An active agent as the agent list reads it. */
export function agentListItem(
  over: Partial<AgentListItem> & { name: string },
): AgentListItem {
  const at = "2026-10-01T00:00:00.000Z";
  return agentListItemSchema.parse({
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE_ID,
    slug: `agent-${crypto.randomUUID().slice(0, 8)}`,
    description: null,
    managing_team_id: crypto.randomUUID(),
    managing_team_name: "플랫폼팀",
    status: "active",
    agent_account_public_channels: false,
    active_settings_id: crypto.randomUUID(),
    activation_revision: 1,
    packages_enabled: false,
    security_level: "standard",
    docker_policy: "repository",
    dm_enabled: true,
    without_manager: false,
    without_manager_since: null,
    created_by: crypto.randomUUID(),
    created_at: at,
    updated_at: at,
    activation: "active",
    ...over,
  });
}

/**
 * The agents API as one stateful server: two tabs on the same server see
 * each other's writes, and activation is a compare-and-swap on the revision
 * exactly as the real route does it.
 */
export function agentServer({
  description: initialDescription = null,
  afterActivate,
  settingsRefusal,
  activity = [],
  people = [],
  settingsRepository = null,
  ownerlessSince,
  card = CARD,
  emergencyStop = null,
  awaitingBudget = () => null,
  actions = [...MANAGER_ACTIONS],
}: {
  /** What the viewer may do on the agent; a manager's by default. */
  actions?: AgentDetail["actions"];
  /** The owners to ask while the agent's monthly budget is 0. */
  awaitingBudget?: () => AgentDetail["agent"]["awaiting_budget"];
  /** Set: no one administers the agent; null when no pass has marked it yet. */
  ownerlessSince?: string | null;
  /** Set: the agent starts emergency-stopped (and paused). */
  emergencyStop?: AgentDetail["agent"]["emergency_stop"];
  /** The first version's card. */
  card?: AgentCard;
  description?: string | null;
  afterActivate?: (settings: SavedSettings) => void;
  settingsRefusal?: string;
  activity?: readonly unknown[];
  /** The people the activity names. */
  people?: AgentDetail["people"];
  settingsRepository?: string | null;
} = {}) {
  const versions: AgentVersion[] = [version(1, card)];
  let name = "결제 담당";
  let description = initialDescription;
  let packagesEnabled = false;
  let dmEnabled = true;
  let team: TeamView = TEAM;
  const history: SavedSettings[] = [];
  let active: string | null = null;
  let revision = -1;
  let draftId: string | null = null;
  let draftConnection = "anthropic-main";
  // Null: the draft waits to be activated; set: its save was refused.
  let draftFailure: string | null = "settings_refused";
  let stop = emergencyStop;

  function saveSettings(
    body: { connection_id: string; activate?: boolean },
    versionId: string,
  ) {
    const card = versions.find((v) => v.id === versionId)?.card;
    const connection = CONNECTIONS.find((c) => c.id === body.connection_id);
    draftConnection = body.connection_id;
    const refusal =
      settingsRefusal ??
      (connection === undefined
        ? "connection_unknown"
        : card !== undefined && !connection.models.includes(card.model)
          ? "model_not_in_connection"
          : null);
    if (refusal !== null) {
      draftId = versionId;
      draftFailure = "settings_refused";
      return {
        status: "failed" as const,
        reason: refusal,
        settings_id: null,
        version_id: versionId,
      };
    }
    // Asking for what the agent already runs changes nothing, and any kept
    // save is dropped: a discard sends exactly the running card.
    const running = history.find((r) => r.id === active);
    if (
      running?.version_id === versionId &&
      running.connection_id === body.connection_id
    ) {
      draftId = null;
      return {
        status: "unchanged" as const,
        reason: null,
        settings_id: null,
        version_id: versionId,
      };
    }
    const id = `rel-${versionId.slice(0, 8)}`;
    if (!history.some((r) => r.id === id)) {
      history.push(
        seedSettings(history.length, {
          id,
          versionId,
          model: card?.model ?? "claude-sonnet-5",
          connection: body.connection_id,
          repositoryId: settingsRepository,
        }),
      );
    }
    // Saved, not activated: the draft keeps it until it is.
    if (body.activate === false) {
      draftId = versionId;
      draftFailure = null;
      return {
        status: "saved" as const,
        reason: null,
        settings_id: id,
        version_id: versionId,
      };
    }
    draftId = null;
    previousActive = active;
    active = id;
    revision += 1;
    stamp(revision);
    return {
      status: "applied" as const,
      reason: null,
      settings_id: id,
      version_id: versionId,
    };
  }
  let previousActive: string | null = null;
  let behaviorRevision = 0;
  function stamp(rev: number) {
    const at = `2026-10-11T02:0${rev}:00.000Z`;
    for (const saved of history) {
      if (saved.id === previousActive) saved.deactivated_at = at;
      if (saved.id === active) {
        saved.activated_at = at;
        saved.deactivated_at = null;
      }
    }
  }

  function version(no: number, card: AgentCard): AgentVersion {
    return {
      id: VERSION_IDS[no - 1] ?? crypto.randomUUID(),
      agent_id: AGENT_ID,
      version_no: no,
      card,
      content_sha256: sha(no),
      created_by: USER_ID,
      created_at: `2026-10-11T00:0${no}:00.000Z`,
    };
  }

  function detail(): AgentDetail {
    return {
      actions,
      agent: {
        id: AGENT_ID,
        workspace_id: WORKSPACE_ID,
        slug: "billing",
        name,
        description,
        managing_team_id: team.id,
        managing_team_name: team.name,
        status: stop ? "paused" : "active",
        emergency_stop: stop ?? null,
        awaiting_budget: awaitingBudget(),
        active_settings_id: active,
        activation_revision: revision,
        packages_enabled: packagesEnabled,
        security_level: "standard",
        docker_policy: "repository",
        agent_account_public_channels: false,
        dm_enabled: dmEnabled,
        without_manager: ownerlessSince !== undefined,
        without_manager_since: ownerlessSince ?? null,
        created_by: USER_ID,
        created_at: "2026-10-11T00:00:00.000Z",
        updated_at: "2026-10-11T00:00:00.000Z",
      },
      versions: [...versions],
      settings_history: [...history],
      active_settings: history.find((r) => r.id === active) ?? null,
      unreadable_settings: [],
      behavior_revision: behaviorRevision,
      draft: draftId
        ? {
            version_id: draftId,
            connection_id: draftConnection,
            failure: draftFailure,
          }
        : null,
      effective_behavior: { applied: null, draft: null },
    };
  }

  const path = `/v1/agents/${AGENT_ID}`;
  const routes = {
    "GET /v1/agents": () =>
      json(200, { items: [detail().agent], next_cursor: null }),
    "GET /v1/connections": () => json(200, { items: CONNECTIONS }),
    "GET /v1/teams": () => json(200, { items: [TEAM], next_cursor: null }),
    [`GET ${path}/channel-search`]: () =>
      json(200, { channel_search_off: false, workspace_channel_search: true }),
    [`GET ${path}/memory/refusals`]: () =>
      json(200, { items: [], next_cursor: null }),
    [`GET ${path}/memory/held`]: () =>
      json(200, { items: [], next_cursor: null }),
    [`GET /v1/teams/${TEAM_ID}`]: () =>
      json(200, {
        ...TEAM,
        members: [
          {
            user_id: USER_ID,
            email: "owner@example.com",
            display_name: "Owner",
            role: "manager",
            added_by: USER_ID,
            added_at: "2026-10-01T00:00:00.000Z",
            disabled_at: null,
          },
        ],
      }),
    "GET /v1/my-teams": () =>
      json(200, {
        items: [{ id: TEAM.id, name: TEAM.name, role: "manager" }],
        next_cursor: null,
      }),
    // Creating the agent makes its first version from the card sent.
    "POST /v1/agents": async (request: Request) => {
      const body = (await request.json()) as {
        name: string;
        description?: string;
        managing_team_id?: string;
        card: AgentCard;
        connection_id?: string;
        activate?: boolean;
      };
      if (
        body.managing_team_id !== undefined &&
        body.managing_team_id !== TEAM.id
      )
        return apiError(422, "TEAM_NOT_ALLOWED", "Team not allowed");
      versions.splice(0, versions.length, version(1, body.card));
      name = body.name;
      description = body.description ?? null;
      team = TEAM;
      const settings_save =
        body.connection_id === undefined
          ? {
              status: "unchanged" as const,
              reason: null,
              settings_id: null,
              version_id: null,
            }
          : saveSettings(
              {
                connection_id: body.connection_id,
                ...(body.activate === undefined
                  ? {}
                  : { activate: body.activate }),
              },
              versions[0]?.id ?? "",
            );
      return json(201, { ...detail(), settings_save });
    },
    [`GET ${path}/github/activity`]: () =>
      json(200, { items: activity, people }),
    [`PUT ${path}/managing-team`]: async (request: Request) => {
      const body = (await request.json()) as { team_id: string };
      if (body.team_id !== TEAM.id)
        return apiError(422, "TEAM_NOT_ALLOWED", "Team not allowed");
      const changed = team.id !== body.team_id;
      team = TEAM;
      return json(200, {
        agent: detail().agent,
        receipt_id: changed ? RECEIPT_ID : null,
      });
    },
    [`GET ${path}/managing-team/review`]: () => json(200, { review: null }),
    [`GET ${path}`]: () => json(200, detail()),
    [`GET ${path}/emergency-stop`]: () =>
      json(200, { agent_id: AGENT_ID, open_sessions: 6, running_turns: 1 }),
    [`POST ${path}/emergency-stop`]: async (request: Request) => {
      const { reason } = (await request.json()) as { reason: string };
      if (stop) return apiError(409, "REVISION_CONFLICT", "Stopped already");
      stop = {
        stopped_at: "2026-12-16T05:20:00.000Z",
        stopped_by: { user_id: USER_ID, name: "Owner" },
        reason,
      };
      return json(200, {
        agent_id: AGENT_ID,
        stopped: { sessions: 2, turns: 1, posts: 0 },
        receipt_id: RECEIPT_ID,
      });
    },
    [`POST ${path}/reenable`]: () => {
      const was = stop;
      stop = null;
      return json(200, {
        agent_id: AGENT_ID,
        receipt_id: was ? RECEIPT_ID : null,
      });
    },
    [`PUT ${path}/dm/settings`]: async (request: Request) => {
      const body = (await request.json()) as { dm_enabled: boolean };
      dmEnabled = body.dm_enabled;
      return json(200, { dm_enabled: dmEnabled });
    },
    ...agentAdminReads(path, () => ({ users: [], teams: [] })),
    [`GET ${path}/departed-requester-sessions`]: () =>
      json(200, { items: [], total: 0 }),
    [`PATCH ${path}`]: async (request: Request) => {
      const body = (await request.json()) as {
        name?: string;
        description?: string | null;
        card?: AgentCard;
        connection_id?: string;
        activate?: boolean;
        packages_enabled?: boolean;
        expected_revisions?: {
          behavior_revision: number;
          activation_revision: number;
        };
      };
      const seen = body.expected_revisions;
      if (
        seen &&
        (seen.behavior_revision !== behaviorRevision ||
          seen.activation_revision !== revision)
      )
        return settingsChangedError();
      if (body.card !== undefined || body.connection_id !== undefined)
        behaviorRevision += 1;
      if (body.name !== undefined) name = body.name;
      if (body.packages_enabled !== undefined) {
        packagesEnabled = body.packages_enabled;
      }
      if (body.description !== undefined) description = body.description;
      const card = body.card;
      let fresh = false;
      let saved = versions.find(
        (v) => JSON.stringify(v.card) === JSON.stringify(card),
      );
      if (card && !saved) {
        saved = version(versions.length + 1, card);
        versions.push(saved);
        draftId = saved.id;
        fresh = true;
      }
      if (body.connection_id !== undefined) {
        const settings_save = saveSettings(
          {
            connection_id: body.connection_id,
            ...(body.activate === undefined ? {} : { activate: body.activate }),
          },
          saved?.id ?? versions.at(-1)?.id ?? "",
        );
        return json(200, { ...detail(), settings_save });
      }
      return json(200, {
        ...detail(),
        settings_save: fresh
          ? {
              status: "failed",
              reason: "settings_refused",
              settings_id: null,
              version_id: draftId,
            }
          : {
              status: "unchanged",
              reason: null,
              settings_id: null,
              version_id: null,
            },
      });
    },
    [`POST ${path}/activate`]: async (request: Request) => {
      const body = (await request.json()) as {
        settings_id: string;
        expected_revision: number;
      };
      if (body.expected_revision !== revision)
        return apiError(
          409,
          "REVISION_CONFLICT",
          "The agent was activated by someone else",
        );
      const previous = active;
      if (previous === body.settings_id)
        return json(200, {
          active_settings_id: previous,
          previous_settings_id: previous,
          activation_revision: revision,
          receipt_id: null,
        });
      active = body.settings_id;
      revision += 1;
      previousActive = previous;
      stamp(revision);
      const target = history.find((r) => r.id === active);
      // Turning on the settings the draft holds empties the draft.
      if (target?.version_id === draftId && draftFailure === null)
        draftId = null;
      if (target) afterActivate?.(target);
      return json(200, {
        active_settings_id: active,
        previous_settings_id: previous,
        activation_revision: revision,
        receipt_id: crypto.randomUUID(),
      });
    },
  };

  return { routes, detail, versions, history };
}

export function seedSettings(
  n: number,
  {
    id = `rel-${n}`,
    versionId = VERSION_IDS[0] ?? "",
    connection = "anthropic-main",
    model = "claude-sonnet-5",
    createdBy = USER_ID,
    repositoryId = null,
  }: {
    id?: string;
    versionId?: string;
    connection?: string;
    model?: string;
    createdBy?: string | null;
    repositoryId?: string | null;
  } = {},
): SavedSettings {
  return {
    id,
    agent_id: AGENT_ID,
    version_id: versionId,
    card_sha256: sha(n + 10),
    connection_id: connection,
    repository_id: repositoryId,
    runtime_config_snapshot: { model },
    effective_tools: { tools: ["Read"], mcp: [] },
    policy_pins: {},
    instructions_snapshot: null,
    created_by: createdBy,
    created_at: `2026-10-11T01:0${n}:00.000Z`,
    approved_by: null,
    approved_at: null,
    label: `2026-10-11_10:0${n}:00`,
    activated_at: null,
    deactivated_at: null,
  };
}

/** What a save made to settings that are not the agent's any more gets. */
const settingsChangedError = () =>
  apiError(
    409,
    "REVISION_CONFLICT",
    "The agent's settings are not the ones this change was made to; read the agent again",
    false,
    { reason_code: "settings_changed" },
  );

/** The same agent as someone reads it who manages nothing on it. */
export const asReader = (server: ReturnType<typeof agentServer>) => ({
  [`GET /v1/agents/${AGENT_ID}`]: () =>
    json(200, { ...server.detail(), actions: [] }),
});
