import { describe, expect, test } from "bun:test";
import {
  type AgentAdditionalTeamsView,
  type AgentManagersView,
  agentAdditionalTeamsChangeResponseSchema,
  agentManagersChangeResponseSchema,
  listAgentsWithoutManagerResponseSchema,
  type ManagingTeamChangePreview,
  type ManagingTeamReview,
  REQUEST_BODY_MAX_BYTES,
  type TeamView,
  teamChangeResponseSchema,
} from "@werft-ai/contracts";
import {
  type AgentAdminService,
  InvalidCursorError,
  type ManagingTeamService,
  SessionServiceError,
  type TeamService,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import type { SlackChannelSearchService } from "../../../wiring/chat-slack.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerTeamRoutes } from "./teams.ts";

const createApiApp = recordRouteErrors("routes/access-control/teams.test.ts");

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const TEAM = "019a0000-0000-7000-8000-00000000b0a1";
const OTHER_TEAM = "019a0000-0000-7000-8000-00000000b0a2";
const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
const USER = "019a0000-0000-7000-8000-0000000000c1";
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";
const owner = {
  Authorization: bearerFor(WORKSPACE),
  "Content-Type": "application/json",
};

const TEAM_VIEW: TeamView = {
  id: TEAM,
  workspace_id: WORKSPACE,
  name: "research",
  member_count: 1,
  created_by: USER,
  created_at: "2026-10-11T00:00:00.000Z",
  revision: 1,
};
const MANAGERS: AgentManagersView = { managers: [] };
const AGENT_TEAMS: AgentAdditionalTeamsView = {
  managing_team: { team_id: TEAM, name: "Finance", manager_names: [] },
  additional_teams: [],
};
const OWNED_AGENT = {
  id: AGENT,
  workspace_id: WORKSPACE,
  slug: "finance",
  name: "Finance",
  description: null,
  managing_team_id: TEAM,
  managing_team_name: "Finance",
  status: "active" as const,
  active_settings_id: null,
  activation_revision: -1,
  auto_model_migration: false,
  packages_enabled: false,
  security_level: "standard" as const,
  docker_policy: "repository" as const,
  dm_enabled: true,
  model_migration_failure: null,
  without_manager: false,
  without_manager_since: "2026-11-30T09:00:00.000Z",
  created_by: USER,
  created_at: "2026-10-11T00:00:00.000Z",
  updated_at: "2026-10-11T00:00:00.000Z",
};

const outage = () =>
  Promise.reject(
    Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }),
  );
const forbidden = async () => {
  throw new SessionServiceError("FORBIDDEN", "no", undefined, {
    reason_code: "role",
  });
};
const notFound = async () => {
  throw new SessionServiceError("NOT_FOUND", "Resource not found");
};
const memberDisabled = async () => {
  throw new SessionServiceError("MEMBER_DISABLED", "disabled");
};
const taken = async () => {
  throw new SessionServiceError("ALREADY_EXISTS", "taken");
};

function app(
  teams: Partial<TeamService>,
  agentAdmins: Partial<AgentAdminService> = {},
  slackChannels: Partial<SlackChannelSearchService> = {},
  managingTeams: Partial<ManagingTeamService> = {},
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerTeamRoutes(
        router,
        teams as TeamService,
        agentAdmins as AgentAdminService,
        managingTeams as ManagingTeamService,
        slackChannels as SlackChannelSearchService,
      ),
  });
}

const changing = (managingTeams: Partial<ManagingTeamService>) =>
  app({}, {}, {}, managingTeams);

function call(
  api: ReturnType<typeof app>,
  method: string,
  path: string,
  body?: unknown,
) {
  return api.request(path, {
    method,
    headers: owner,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const PAD = "x".repeat(REQUEST_BODY_MAX_BYTES);

describe("POST /v1/teams", () => {
  test("creates, and every refusal maps to its status", async () => {
    let asked: unknown;
    const created = await call(
      app({
        createTeam: async (_caller, request) => {
          asked = request;
          return { team: TEAM_VIEW, receipt_id: RECEIPT };
        },
      }),
      "POST",
      "/v1/teams",
      { name: "  research " },
    );
    expect(created.status).toBe(201);
    expect(asked).toEqual({ name: "research" });
    expect(
      teamChangeResponseSchema.parse(await created.json()).receipt_id,
    ).toBe(RECEIPT);

    expect(
      (await call(app({}), "POST", "/v1/teams", { name: "" })).status,
    ).toBe(400);
    expect(
      (await call(app({}), "POST", "/v1/teams", { name: "x", pad: PAD }))
        .status,
    ).toBe(413);
    const refused = await call(
      app({ createTeam: forbidden }),
      "POST",
      "/v1/teams",
      { name: "x" },
    );
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
    const conflict = await call(
      app({ createTeam: taken }),
      "POST",
      "/v1/teams",
      {
        name: "x",
      },
    );
    expect(conflict.status).toBe(409);
    expect((await errorOf(conflict)).code).toBe("ALREADY_EXISTS");
    expect(
      (
        await call(app({ createTeam: outage }), "POST", "/v1/teams", {
          name: "x",
        })
      ).status,
    ).toBe(503);
  });
});

// Both team lists read a page and answer a bad query or cursor with 400.
async function pages(list: "listTeams" | "listMyTeams", path: string) {
  const queries: unknown[] = [];
  const paged = app({
    [list]: async (_caller: unknown, query: { cursor?: string }) => {
      queries.push(query);
      if (query.cursor === "forged") throw new InvalidCursorError();
      return { items: [], next_cursor: "next" };
    },
  });
  const listed = await call(paged, "GET", path);
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual({ items: [], next_cursor: "next" });
  expect((await call(paged, "GET", `${path}?limit=2&cursor=abc`)).status).toBe(
    200,
  );
  expect(queries).toEqual([{ limit: 50 }, { limit: 2, cursor: "abc" }]);
  for (const bad of ["?cursor=forged", "?limit=0", "?limit=101"]) {
    const response = await call(paged, "GET", `${path}${bad}`);
    expect(response.status, bad).toBe(400);
    expect((await errorOf(response)).code, bad).toBe("BAD_REQUEST");
  }
}

describe("GET /v1/teams", () => {
  test("reads a page; a bad query or cursor is 400", () =>
    pages("listTeams", "/v1/teams"));

  test("passes the trimmed q on and refuses an empty or too long one", async () => {
    const queries: unknown[] = [];
    const searched = app({
      listTeams: async (_caller: unknown, query: unknown) => {
        queries.push(query);
        return { items: [], next_cursor: null };
      },
    });
    expect(
      (await call(searched, "GET", "/v1/teams?q=%20Ops%25_%20")).status,
    ).toBe(200);
    expect(queries).toEqual([{ limit: 50, q: "Ops%_" }]);
    for (const bad of ["?q=", "?q=%20%20", `?q=${"a".repeat(201)}`]) {
      expect((await call(searched, "GET", `/v1/teams${bad}`)).status, bad).toBe(
        400,
      );
    }
  });

  test("lists, refuses and fails closed", async () => {
    const listed = await call(
      app({
        listTeams: async () => ({ items: [TEAM_VIEW], next_cursor: null }),
      }),
      "GET",
      "/v1/teams",
    );
    expect(listed.status).toBe(200);
    expect(
      (await call(app({ listTeams: forbidden }), "GET", "/v1/teams")).status,
    ).toBe(403);
    expect(
      (await call(app({ listTeams: outage }), "GET", "/v1/teams")).status,
    ).toBe(503);
  });
});

describe("GET /v1/teams/{team_id}", () => {
  test("reads a team with its members", async () => {
    const read = await call(
      app({ getTeam: async () => ({ ...TEAM_VIEW, members: [] }) }),
      "GET",
      `/v1/teams/${TEAM}`,
    );
    expect(read.status).toBe(200);
    expect((await call(app({}), "GET", "/v1/teams/nope")).status).toBe(404);
    expect(
      (await call(app({ getTeam: forbidden }), "GET", `/v1/teams/${TEAM}`))
        .status,
    ).toBe(403);
    expect(
      (await call(app({ getTeam: outage }), "GET", `/v1/teams/${TEAM}`)).status,
    ).toBe(503);
  });

  test("answers the whole team and the public one each as the service gave it", async () => {
    const person = crypto.randomUUID();
    for (const team of [
      {
        ...TEAM_VIEW,
        members: [
          {
            user_id: person,
            email: "lead@example.com",
            display_name: "Lead",
            role: "manager" as const,
            added_by: null,
            added_at: "2026-10-12T00:00:00.000Z",
            disabled_at: null,
          },
        ],
      },
      {
        ...TEAM_VIEW,
        members: [
          { user_id: person, display_name: "Lead", role: "manager" as const },
        ],
      },
    ]) {
      const read = await call(
        app({ getTeam: async () => team }),
        "GET",
        `/v1/teams/${TEAM}`,
      );
      expect(read.status).toBe(200);
      expect(await read.json()).toEqual(team);
    }
  });
});

describe("PATCH /v1/teams/{team_id}", () => {
  test("renames, and an unchanged name writes nothing", async () => {
    const path = `/v1/teams/${TEAM}`;
    const same = await call(
      app({
        renameTeam: async () => ({ team: TEAM_VIEW, receipt_id: null }),
      }),
      "PATCH",
      path,
      { name: "research" },
    );
    expect(same.status).toBe(200);
    expect(teamChangeResponseSchema.parse(await same.json()).receipt_id).toBe(
      null,
    );
    expect((await call(app({}), "PATCH", path, { title: "x" })).status).toBe(
      400,
    );
    expect(
      (await call(app({}), "PATCH", path, { name: "x", pad: PAD })).status,
    ).toBe(413);
    for (const [fail, status] of [
      [forbidden, 403],
      [notFound, 404],
      [taken, 409],
      [outage, 503],
    ] as const) {
      expect(
        (await call(app({ renameTeam: fail }), "PATCH", path, { name: "x" }))
          .status,
      ).toBe(status);
    }
  });
});

describe("PUT /v1/teams/{team_id}/managing-slack-channel", () => {
  const path = `/v1/teams/${TEAM}/managing-slack-channel`;

  test("names the channel or takes it off, and an unchanged one writes nothing", async () => {
    const asked: unknown[] = [];
    const api = app({
      setManagingChannel: async (_caller, teamId, request) => {
        asked.push([teamId, request]);
        return {
          team: {
            ...TEAM_VIEW,
            managing_slack_channel_id: request.channel_id,
          },
          receipt_id: request.channel_id === "C0SAME000" ? null : RECEIPT,
        };
      },
    });
    const named = await call(api, "PUT", path, { channel_id: "G0123ABCD" });
    expect(named.status).toBe(200);
    expect(teamChangeResponseSchema.parse(await named.json())).toEqual({
      team: { ...TEAM_VIEW, managing_slack_channel_id: "G0123ABCD" },
      receipt_id: RECEIPT,
    });
    const off = await call(api, "PUT", path, { channel_id: null });
    expect(
      teamChangeResponseSchema.parse(await off.json()).team
        .managing_slack_channel_id,
    ).toBeNull();
    const same = await call(api, "PUT", path, { channel_id: "C0SAME000" });
    expect(teamChangeResponseSchema.parse(await same.json()).receipt_id).toBe(
      null,
    );
    expect(asked).toEqual([
      [TEAM, { channel_id: "G0123ABCD" }],
      [TEAM, { channel_id: null }],
      [TEAM, { channel_id: "C0SAME000" }],
    ]);
  });

  test("a direct message, a name, a lower case id, a missing id or another key is refused before the service", async () => {
    for (const body of [
      { channel_id: "D0123ABCD" },
      { channel_id: "general" },
      { channel_id: "c0123abcd" },
      {},
      { channel_id: "C0123ABCD", pad: 1 },
    ]) {
      expect((await call(app({}), "PUT", path, body)).status).toBe(400);
    }
    expect(
      (await call(app({}), "PUT", path, { channel_id: "C0123ABCD", pad: PAD }))
        .status,
    ).toBe(413);
  });

  test("every refusal of the service maps to its status", async () => {
    for (const [fail, status] of [
      [forbidden, 403],
      [notFound, 404],
      [outage, 503],
    ] as const) {
      expect(
        (
          await call(app({ setManagingChannel: fail }), "PUT", path, {
            channel_id: "C0123ABCD",
          })
        ).status,
      ).toBe(status);
    }
  });
});

describe("GET /v1/teams/{team_id}/slack-channels", () => {
  const path = `/v1/teams/${TEAM}/slack-channels`;
  const PAGE_OF_CHANNELS = {
    items: [
      { id: "C0DEPLOY1", name: "deploy", is_private: false, is_member: true },
    ],
    next_cursor: null,
    truncated: false,
    stale: false,
  };
  const conflict = async () => {
    throw new SessionServiceError("SLACK_NOT_INSTALLED", "no app");
  };
  const allowed = async () => {};
  function slack(asked: unknown[]) {
    return {
      searchWorkspacePublicChannels: async (
        workspaceId: string,
        query: unknown,
      ) => {
        asked.push([workspaceId, query]);
        return { page: PAGE_OF_CHANNELS, slackAppId: "app", cache: "hit" };
      },
    } as unknown as Partial<SlackChannelSearchService>;
  }

  test("asks the team's guard first, then answers one page of the caller's workspace and passes the query on", async () => {
    const asked: unknown[] = [];
    const guarded: unknown[] = [];
    const found = await call(
      app(
        {
          requireChannelSearch: async (_caller, teamId) => {
            guarded.push(teamId);
          },
        },
        {},
        slack(asked),
      ),
      "GET",
      `${path}?q=%23dep&limit=5`,
    );
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual(PAGE_OF_CHANNELS);
    expect(guarded).toEqual([TEAM]);
    expect(asked).toEqual([[WORKSPACE, { q: "#dep", limit: 5 }]]);
  });

  test("a refusal of the guard maps to its status and Slack is not asked", async () => {
    for (const [fail, status] of [
      [forbidden, 403],
      [notFound, 404],
      [outage, 503],
    ] as const) {
      const asked: unknown[] = [];
      expect(
        (
          await call(
            app({ requireChannelSearch: fail }, {}, slack(asked)),
            "GET",
            path,
          )
        ).status,
      ).toBe(status);
      expect(asked).toEqual([]);
    }
  });

  test("a bad query is refused before the guard, and every refusal of the Slack side maps to its status", async () => {
    expect((await call(app({}), "GET", `${path}?limit=0`)).status).toBe(400);
    expect((await call(app({}), "GET", `${path}?other=1`)).status).toBe(400);
    for (const [fail, status] of [
      [conflict, 409],
      [outage, 503],
    ] as const) {
      expect(
        (
          await call(
            app(
              { requireChannelSearch: allowed },
              {},
              {
                searchWorkspacePublicChannels: fail,
              },
            ),
            "GET",
            path,
          )
        ).status,
      ).toBe(status);
    }
  });
});

test("a team has no budget limit to read or set: both routes are gone", async () => {
  const path = `/v1/teams/${TEAM}/budget-limit`;
  expect((await call(app({}), "GET", path)).status).toBe(404);
  expect(
    (await call(app({}), "PUT", path, { cost_usd: 50, tokens: null })).status,
  ).toBe(404);
});

describe("DELETE /v1/teams/{team_id}", () => {
  test("deletes, refuses and fails closed", async () => {
    const path = `/v1/teams/${TEAM}`;
    const deleted = await call(
      app({ deleteTeam: async () => ({ receipt_id: RECEIPT }) }),
      "DELETE",
      path,
    );
    expect(deleted.status).toBe(200);
    for (const [fail, status] of [
      [forbidden, 403],
      [notFound, 404],
      [outage, 503],
    ] as const) {
      expect(
        (await call(app({ deleteTeam: fail }), "DELETE", path)).status,
      ).toBe(status);
    }
    const managing = await call(
      app({
        deleteTeam: async () => {
          throw new SessionServiceError(
            "TEAM_MANAGES_AGENTS",
            "manages",
            undefined,
            { agent_ids: [AGENT] },
          );
        },
      }),
      "DELETE",
      path,
    );
    expect(managing.status).toBe(409);
    expect(await errorOf(managing)).toMatchObject({
      code: "TEAM_MANAGES_AGENTS",
      details: { agent_ids: [AGENT] },
    });
  });
});

describe("PATCH /v1/teams/{team_id}/members/{user_id}", () => {
  test("sets the role, refuses and fails closed", async () => {
    const path = `/v1/teams/${TEAM}/members/${USER}`;
    let asked: unknown;
    const changed = await call(
      app({
        setTeamMemberRole: async (_caller, teamId, userId, request) => {
          asked = [teamId, userId, request];
          return { team: TEAM_VIEW, receipt_id: RECEIPT };
        },
      }),
      "PATCH",
      path,
      { role: "manager" },
    );
    expect(changed.status).toBe(200);
    expect(asked).toEqual([TEAM, USER, { role: "manager" }]);
    expect((await call(app({}), "PATCH", path, { role: "owner" })).status).toBe(
      400,
    );
    expect(
      (await call(app({}), "PATCH", path, { role: "manager", pad: PAD }))
        .status,
    ).toBe(413);
    for (const [fail, status] of [
      [forbidden, 403],
      [notFound, 404],
      [memberDisabled, 409],
      [outage, 503],
    ] as const) {
      expect(
        (
          await call(app({ setTeamMemberRole: fail }), "PATCH", path, {
            role: "member",
          })
        ).status,
      ).toBe(status);
    }
  });
});

describe("PUT /v1/agents/{id}/managing-team", () => {
  test("a team with no active member is 409 LAST_AGENT_MANAGER naming the agent", async () => {
    const empty = await call(
      changing({
        set: async () => {
          throw new SessionServiceError(
            "LAST_AGENT_MANAGER",
            "no owner",
            undefined,
            { agent_ids: [AGENT] },
          );
        },
      }),
      "PUT",
      `/v1/agents/${AGENT}/managing-team`,
      { team_id: TEAM },
    );
    expect(empty.status).toBe(409);
    expect(await errorOf(empty)).toMatchObject({
      code: "LAST_AGENT_MANAGER",
      details: { agent_ids: [AGENT] },
    });
  });

  test("sets the team, never null, refuses and fails closed", async () => {
    const path = `/v1/agents/${AGENT}/managing-team`;
    let asked: unknown;
    const agent = {
      id: AGENT,
      workspace_id: WORKSPACE,
      slug: "finance",
      name: "Finance",
      description: null,
      managing_team_id: TEAM,
      managing_team_name: "Finance",
      status: "active" as const,
      active_settings_id: null,
      activation_revision: -1,
      auto_model_migration: false as const,
      packages_enabled: false,
      security_level: "standard" as const,
      docker_policy: "repository" as const,
      dm_enabled: true,
      model_migration_failure: null,
      without_manager: false,
      without_manager_since: null,
      created_by: USER,
      created_at: "2026-10-11T00:00:00.000Z",
      updated_at: "2026-10-11T00:00:00.000Z",
    };
    const set = await call(
      changing({
        set: async (_caller, agentId, body) => {
          asked = [agentId, body];
          return { agent, receipt_id: RECEIPT };
        },
      }),
      "PUT",
      path,
      { team_id: TEAM, keep: { additional_team_ids: [TEAM] } },
    );
    expect(set.status).toBe(200);
    expect(asked).toEqual([
      AGENT,
      { team_id: TEAM, keep: { additional_team_ids: [TEAM] } },
    ]);
    expect(await set.json()).toMatchObject({ agent, receipt_id: RECEIPT });
    expect((await call(app({}), "PUT", path, { team_id: null })).status).toBe(
      400,
    );
    expect(
      (await call(app({}), "PUT", path, { team_id: TEAM, pad: PAD })).status,
    ).toBe(413);
    const notAllowed = async () => {
      throw new SessionServiceError("FORBIDDEN", "no", undefined, {
        reason_code: "team_not_allowed",
      });
    };
    const refused = await call(changing({ set: notAllowed }), "PUT", path, {
      team_id: TEAM,
    });
    expect(refused.status).toBe(403);
    expect((await errorOf(refused)).details).toEqual({
      reason_code: "team_not_allowed",
    });
    for (const [fail, status] of [
      [notFound, 404],
      [outage, 503],
    ] as const) {
      expect(
        (await call(changing({ set: fail }), "PUT", path, { team_id: TEAM }))
          .status,
      ).toBe(status);
    }
  });
});

describe("what a change of managing team does, before and after it", () => {
  const change = `/v1/agents/${AGENT}/managing-team/change`;
  const review = `/v1/agents/${AGENT}/managing-team/review`;
  const none = {
    secrets: [],
    addresses: [],
    repositories: [],
    mcp_servers: [],
  };
  const from = { team_id: OTHER_TEAM, name: "Platform" };
  const to = { team_id: TEAM, name: "Finance" };
  const REVIEW: ManagingTeamReview = {
    from,
    to,
    changed_at: "2026-12-24T05:16:00.000Z",
    cut: none,
    paused_routine_count: 1,
    removed_managers: [],
    revoked_api_key_count: 0,
    cancelled_request_count: 0,
    earlier_api_key_count: 0,
    to_review: ["routines"],
  };

  test("the change is read for the team the query names", async () => {
    const preview: ManagingTeamChangePreview = {
      from,
      to: { ...to, member_count: 4 },
      connections: none,
      routines_on: 2,
      waiting_requests: 0,
      managers: [],
      additional_teams: [],
      api_keys: [],
      from_team_may_use: true,
      memory_file_count: 5,
    };
    let asked: unknown;
    const read = await call(
      changing({
        preview: async (_caller, agentId, teamId) => {
          asked = [agentId, teamId];
          return preview;
        },
      }),
      "GET",
      `${change}?team_id=${TEAM}`,
    );
    expect(read.status).toBe(200);
    expect(asked).toEqual([AGENT, TEAM]);
    expect(await read.json()).toEqual(preview);
    expect((await call(app({}), "GET", change)).status).toBe(400);
    const alreadyThere = async () => {
      throw new SessionServiceError("REVISION_CONFLICT", "it has it already");
    };
    for (const [fail, status] of [
      [forbidden, 403],
      [notFound, 404],
      [alreadyThere, 409],
      [outage, 503],
    ] as const) {
      expect(
        (
          await call(
            changing({ preview: fail }),
            "GET",
            `${change}?team_id=${TEAM}`,
          )
        ).status,
      ).toBe(status);
    }
  });

  test("the last change is read, and a part of it marked as gone through", async () => {
    const read = await call(
      changing({ review: async () => ({ review: REVIEW }) }),
      "GET",
      review,
    );
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ review: REVIEW });

    let asked: unknown;
    const body = { part: "routines", changed_at: REVIEW.changed_at };
    const marked = await call(
      changing({
        markReviewed: async (_caller, agentId, given) => {
          asked = [agentId, given];
          return { review: { ...REVIEW, to_review: [] } };
        },
      }),
      "POST",
      review,
      body,
    );
    expect(marked.status).toBe(200);
    expect(asked).toEqual([AGENT, body]);
    expect(await marked.json()).toEqual({
      review: { ...REVIEW, to_review: [] },
    });
    expect(
      (await call(app({}), "POST", review, { ...body, part: "all" })).status,
    ).toBe(400);
    expect(
      (await call(app({}), "POST", review, { ...body, pad: PAD })).status,
    ).toBe(413);
    // The keys are kept by someone who says so, not by having been looked at.
    const keys = { part: "api_keys", changed_at: REVIEW.changed_at };
    for (const [given, status] of [
      [keys, 400],
      [{ ...keys, keep: false }, 400],
      [{ ...body, keep: true }, 400],
      [{ ...keys, keep: true }, 200],
    ] as const) {
      const kept = changing({ markReviewed: async () => ({ review: REVIEW }) });
      expect((await call(kept, "POST", review, given)).status).toBe(status);
    }
    for (const [fail, status] of [
      [forbidden, 403],
      [notFound, 404],
      [outage, 503],
    ] as const) {
      expect(
        (await call(changing({ review: fail }), "GET", review)).status,
      ).toBe(status);
      expect(
        (await call(changing({ markReviewed: fail }), "POST", review, body))
          .status,
      ).toBe(status);
    }
  });
});

describe("POST /v1/teams/{team_id}/members", () => {
  test("adds at once, and names the person in the request", async () => {
    const path = `/v1/teams/${TEAM}/members`;
    let asked: unknown;
    const added = await call(
      app({
        addTeamMember: async (_caller, teamId, member) => {
          asked = [teamId, member];
          return { team: TEAM_VIEW, receipt_id: RECEIPT };
        },
      }),
      "POST",
      path,
      { user_id: USER },
    );
    expect(added.status).toBe(200);
    expect(asked).toEqual([TEAM, { user_id: USER }]);
    expect(
      (await call(app({}), "POST", path, { user_id: "someone" })).status,
    ).toBe(400);
    expect(
      (await call(app({}), "POST", path, { user_id: USER, pad: PAD })).status,
    ).toBe(413);
    for (const [fail, status] of [
      [forbidden, 403],
      [notFound, 404],
      [outage, 503],
    ] as const) {
      expect(
        (
          await call(app({ addTeamMember: fail }), "POST", path, {
            user_id: USER,
          })
        ).status,
      ).toBe(status);
    }
  });
});

describe("DELETE /v1/teams/{team_id}/members/{user_id}", () => {
  test("removes, refuses and fails closed", async () => {
    const path = `/v1/teams/${TEAM}/members/${USER}`;
    const removed = await call(
      app({
        removeTeamMember: async () => ({ team: TEAM_VIEW, receipt_id: null }),
      }),
      "DELETE",
      path,
    );
    expect(removed.status).toBe(200);
    expect(
      (await call(app({}), "DELETE", `/v1/teams/${TEAM}/members/x`)).status,
    ).toBe(404);
    for (const [fail, status] of [
      [forbidden, 403],
      [memberDisabled, 409],
      [outage, 503],
    ] as const) {
      expect(
        (await call(app({ removeTeamMember: fail }), "DELETE", path)).status,
      ).toBe(status);
    }
  });
});

describe("whom one may add, to a team and to an agent's managers", () => {
  test.each([
    ["listTeamMemberCandidates", `/v1/teams/${TEAM}/member-candidates`, TEAM],
    [
      "listAgentManagerCandidates",
      `/v1/agents/${AGENT}/manager-candidates`,
      AGENT,
    ],
  ] as const)(
    "%s passes the search on, refuses and fails closed",
    async (op, path, id) => {
      const on = (answer: (...rest: unknown[]) => Promise<unknown>) =>
        app(
          { [op]: answer } as Partial<TeamService>,
          { [op]: answer } as Partial<AgentAdminService>,
        );
      const asked: unknown[] = [];
      const page = {
        items: [{ user_id: USER, display_name: null }],
        next_cursor: null,
      };
      const found = await call(
        on(async (_caller, ...rest) => {
          asked.push(rest);
          return page;
        }),
        "GET",
        `${path}?q=ada&limit=5`,
      );
      expect(found.status).toBe(200);
      expect(await found.json()).toEqual(page);
      expect(asked).toEqual([[id, { q: "ada", limit: 5 }]]);
      const invalidCursor = async () => {
        throw new InvalidCursorError();
      };
      for (const [fail, status] of [
        [invalidCursor, 400],
        [forbidden, 403],
        [notFound, 404],
        [outage, 503],
      ] as const) {
        expect((await call(on(fail), "GET", path)).status).toBe(status);
      }
    },
  );
});

describe("an agent's managers and its additional teams, each at its own path", () => {
  const managers = `/v1/agents/${AGENT}/managers`;
  const teams = `/v1/agents/${AGENT}/additional-teams`;
  const refusals = [
    [forbidden, 403],
    [notFound, 404],
    [outage, 503],
  ] as const;

  test.each([
    ["listAgentManagers", managers, MANAGERS],
    ["listAgentAdditionalTeams", teams, AGENT_TEAMS],
  ] as const)(
    "GET %s lists, refuses and fails closed",
    async (op, path, view) => {
      const listed = await call(
        app({}, { [op]: async () => view }),
        "GET",
        path,
      );
      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual(view);
      for (const [fail, status] of refusals) {
        const refused = await call(app({}, { [op]: fail }), "GET", path);
        expect(refused.status).toBe(status);
      }
    },
  );

  test.each([
    [
      "addAgentManager",
      managers,
      { user_id: USER },
      { team_id: TEAM },
      MANAGERS,
      agentManagersChangeResponseSchema,
    ],
    [
      "addAgentAdditionalTeam",
      teams,
      { team_id: TEAM },
      { user_id: USER },
      AGENT_TEAMS,
      agentAdditionalTeamsChangeResponseSchema,
    ],
  ] as const)(
    "POST %s takes its own kind alone",
    async (op, path, body, other, view, schema) => {
      const asked: unknown[] = [];
      const service = {
        [op]: async (_caller: unknown, ...rest: unknown[]) => {
          asked.push(rest);
          return { ...view, receipt_id: RECEIPT };
        },
      };
      const added = await call(app({}, service), "POST", path, body);
      expect(schema.parse(await added.json()).receipt_id).toBe(RECEIPT);
      expect(asked).toEqual([[AGENT, Object.values(body)[0]]]);
      for (const [wrong, status] of [
        [other, 400],
        [{ ...body, ...other }, 400],
        [{}, 400],
        [{ ...body, pad: PAD }, 413],
      ] as const) {
        const refused = await call(app({}, service), "POST", path, wrong);
        expect(refused.status).toBe(status);
      }
      for (const [fail, status] of refusals) {
        const refused = await call(app({}, { [op]: fail }), "POST", path, body);
        expect(refused.status).toBe(status);
      }
    },
  );

  test.each([
    ["removeAgentManager", `${managers}/${USER}`, USER, MANAGERS],
    ["removeAgentAdditionalTeam", `${teams}/${TEAM}`, TEAM, AGENT_TEAMS],
  ] as const)(
    "DELETE %s takes one off; the last is 409",
    async (op, path, id, view) => {
      let asked: unknown;
      const service = {
        [op]: async (_caller: unknown, ...rest: unknown[]) => {
          asked = rest;
          return { ...view, receipt_id: null };
        },
      };
      const removed = await call(app({}, service), "DELETE", path);
      expect(removed.status).toBe(200);
      expect(asked).toEqual([AGENT, id]);
      for (const [fail, status] of refusals) {
        const refused = await call(app({}, { [op]: fail }), "DELETE", path);
        expect(refused.status).toBe(status);
      }
      const lastOne = async () => {
        throw new SessionServiceError("LAST_AGENT_MANAGER", "last manager");
      };
      const last = await call(app({}, { [op]: lastOne }), "DELETE", path);
      expect(last.status).toBe(409);
      expect((await errorOf(last)).code).toBe("LAST_AGENT_MANAGER");
    },
  );
});

describe("GET /v1/assigned-agents", () => {
  test("lists, refuses and fails closed", async () => {
    expect(
      (
        await call(
          app({}, { listAssignedAgents: async () => ({ items: [] }) }),
          "GET",
          "/v1/assigned-agents",
        )
      ).status,
    ).toBe(200);
    for (const [fail, status] of [
      [forbidden, 403],
      [outage, 503],
    ] as const) {
      expect(
        (
          await call(
            app({}, { listAssignedAgents: fail }),
            "GET",
            "/v1/assigned-agents",
          )
        ).status,
      ).toBe(status);
    }
  });
});

describe("GET /v1/agents-without-manager", () => {
  test("lists, refuses and fails closed", async () => {
    const listed = await call(
      app(
        {},
        { listAgentsWithoutManager: async () => ({ items: [], count: 0 }) },
      ),
      "GET",
      "/v1/agents-without-manager",
    );
    expect(listed.status).toBe(200);
    expect(
      listAgentsWithoutManagerResponseSchema.parse(await listed.json()),
    ).toEqual({ items: [], count: 0 });
    for (const [fail, status] of [
      [forbidden, 403],
      [outage, 503],
    ] as const) {
      expect(
        (
          await call(
            app({}, { listAgentsWithoutManager: fail }),
            "GET",
            "/v1/agents-without-manager",
          )
        ).status,
      ).toBe(status);
    }
  });
});

describe("POST /v1/agents-without-manager/{id}/assignment", () => {
  test("names a person or a team, never both; every refusal maps to its status", async () => {
    const path = `/v1/agents-without-manager/${AGENT}/assignment`;
    const asked: unknown[] = [];
    const service = {
      assignAgentManager: async (
        _caller: unknown,
        agentId: string,
        subject: unknown,
      ) => {
        asked.push([agentId, subject]);
        return { agent: OWNED_AGENT, receipt_id: RECEIPT };
      },
    } as Partial<AgentAdminService>;
    expect(
      (await call(app({}, service), "POST", path, { team_id: TEAM })).status,
    ).toBe(200);
    expect(
      (await call(app({}, service), "POST", path, { user_id: USER })).status,
    ).toBe(200);
    expect(asked).toEqual([
      [AGENT, { kind: "team", id: TEAM }],
      [AGENT, { kind: "user", id: USER }],
    ]);
    expect(
      (
        await call(app({}, service), "POST", path, {
          user_id: USER,
          team_id: TEAM,
        })
      ).status,
    ).toBe(400);
    expect((await call(app({}, service), "POST", path, {})).status).toBe(400);
    expect(
      (await call(app({}, service), "POST", path, { team_id: TEAM, pad: PAD }))
        .status,
    ).toBe(413);
    const inactive = async () => {
      throw new SessionServiceError(
        "MANAGER_SUBJECT_INACTIVE",
        "inactive",
        undefined,
        {
          reason_code: "team_without_manager",
        },
      );
    };
    const owned = async () => {
      throw new SessionServiceError("AGENT_HAS_MANAGER", "owned");
    };
    const changing = async () => {
      throw new SessionServiceError("REVISION_CONFLICT", "changing");
    };
    for (const [fail, status, code] of [
      [forbidden, 403, "FORBIDDEN"],
      [notFound, 404, "NOT_FOUND"],
      [inactive, 409, "MANAGER_SUBJECT_INACTIVE"],
      [owned, 409, "AGENT_HAS_MANAGER"],
      [changing, 409, "REVISION_CONFLICT"],
      [outage, 503, undefined],
    ] as const) {
      const response = await call(
        app({}, { assignAgentManager: fail }),
        "POST",
        path,
        { team_id: TEAM },
      );
      expect(response.status).toBe(status);
      if (code) expect((await errorOf(response)).code).toBe(code);
    }
  });
});

describe("GET /v1/my-teams", () => {
  test("reads a page; a bad query or cursor is 400", () =>
    pages("listMyTeams", "/v1/my-teams"));

  test("lists, refuses and fails closed", async () => {
    const listed = await call(
      app({
        listMyTeams: async () => ({
          items: [{ id: TEAM, name: "research", role: "member" }],
          next_cursor: null,
        }),
      }),
      "GET",
      "/v1/my-teams",
    );
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      items: [{ id: TEAM, name: "research", role: "member" }],
      next_cursor: null,
    });
    for (const [fail, status] of [
      [forbidden, 403],
      [outage, 503],
    ] as const) {
      expect(
        (await call(app({ listMyTeams: fail }), "GET", "/v1/my-teams")).status,
      ).toBe(status);
    }
  });
});
