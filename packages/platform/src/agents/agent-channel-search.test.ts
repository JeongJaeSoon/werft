import { describe, expect, test } from "bun:test";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createAgentChannelSearchService } from "./agent-channel-search.ts";
import type { SetAgentChannelSearchResult } from "./ports/agent-channel-search-store.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const AGENT_ADMIN = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole) =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const admin = user(ADMIN, "owner");
const agentAdmin = user(AGENT_ADMIN, "member");
const member = user(crypto.randomUUID(), "member");
// A key an owner made, holding every scope an owner has.
const adminKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: ADMIN },
);

const agents: AgentAuthority = {
  agentOf: async (workspaceId, resource) =>
    workspaceId === WORKSPACE &&
    resource.kind === "agent" &&
    resource.id === AGENT
      ? AGENT
      : null,
  relationTo: async (workspaceId, agentId, userId) =>
    workspaceId === WORKSPACE && agentId === AGENT && userId === AGENT_ADMIN
      ? "manager"
      : null,
};

function setup(outcome: SetAgentChannelSearchResult["outcome"] = "saved") {
  const state = { off: false, bodies: 0, saves: 0 };
  const service = createAgentChannelSearchService({
    authorization: createAuthorizationPolicy({
      agents,
      identity: {
        reread: async (subject) => ({
          status: "ok",
          principal: subject.principal,
          ...(subject.principal.kind === "api_key"
            ? { keyCreator: { userId: ADMIN, role: "owner" } }
            : {}),
        }),
      },
    }),
    store: {
      read: async (workspaceId, agentId) =>
        workspaceId === WORKSPACE && agentId === AGENT
          ? { channel_search_off: state.off, workspace_channel_search: true }
          : null,
      async setOff(input) {
        expect(input).toMatchObject({
          workspaceId: WORKSPACE,
          agentId: AGENT,
          actorUserId: ADMIN,
        });
        state.saves += 1;
        if (outcome === "saved") state.off = input.off;
        return { outcome };
      },
    },
  });
  return {
    state,
    read: (caller: typeof admin) =>
      service.getAgentChannelSearch(caller, AGENT),
    turn: (caller: typeof admin, off: boolean) =>
      service.putAgentChannelSearch(caller, AGENT, async () => {
        state.bodies += 1;
        return { channel_search_off: off };
      }),
  };
}

const refusal = async (asked: Promise<unknown>) => {
  try {
    await asked;
  } catch (error) {
    const { code, details } = error as {
      code: string;
      details?: { reason_code?: string };
    };
    return [code, details?.reason_code];
  }
  throw new Error("not refused");
};

describe("[보안] one agent's search of the public channels", () => {
  test("an owner turns it off and back on", async () => {
    const s = setup();
    for (const off of [true, false]) {
      expect(await s.turn(admin, off)).toEqual({
        channel_search_off: off,
        workspace_channel_search: true,
      });
    }
  });

  test("the agent's manager, a member and an owner's key are refused before the body is read", async () => {
    const s = setup();
    expect(await refusal(s.turn(agentAdmin, true))).toEqual([
      "FORBIDDEN",
      "role",
    ]);
    expect(await refusal(s.turn(member, true))).toEqual(["FORBIDDEN", "role"]);
    expect((await refusal(s.turn(adminKey, true)))[0]).toBe("FORBIDDEN");
    expect(s.state).toMatchObject({ bodies: 0, saves: 0 });
  });

  test("whoever manages the agent reads it, and no other member", async () => {
    const s = setup();
    expect(await s.read(agentAdmin)).toEqual({
      channel_search_off: false,
      workspace_channel_search: true,
    });
    expect((await refusal(s.read(member)))[0]).toMatch(
      /^(NOT_FOUND|FORBIDDEN)$/,
    );
  });

  test("one the workspace has off is not turned on, and says so", async () => {
    expect(await refusal(setup("workspace_off").turn(admin, false))).toEqual([
      "BAD_REQUEST",
      "workspace_channel_search_off",
    ]);
    expect((await refusal(setup("not_found").turn(admin, true)))[0]).toBe(
      "NOT_FOUND",
    );
    expect(
      (await refusal(setup("actor_inactive").turn(admin, true)))[0],
    ).toMatch(/^(FORBIDDEN|UNAUTHORIZED)$/);
  });
});
