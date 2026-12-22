import { describe, expect, test } from "bun:test";
import {
  type AuthorizationAction,
  type AuthorizationSubject,
  type Principal,
  type SessionScope,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { createAuthorizationPolicy } from "./policy.ts";

// [Turn back on] is the one routine move Slack may make: an agent admin or a
// workspace manager, as on the web, held to the installation and the channel
// as the start it leads to; routine.manage stays the web's.

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const OTHER_AGENT = crypto.randomUUID();
const PERSON = crypto.randomUUID();

const installation = (scopes: SessionScope[]): Principal => ({
  kind: "installation",
  id: crypto.randomUUID(),
  owner_id: WORKSPACE,
  workspace_id: WORKSPACE,
  scopes: scopes as never,
});
const person = (role: WorkspaceRole): Principal => ({
  kind: "user",
  id: PERSON,
  owner_id: WORKSPACE,
  workspace_id: WORKSPACE,
  role,
  scopes: [...scopesForRole(role)],
});

function policyFor(role: WorkspaceRole, agentAdmin: boolean) {
  return createAuthorizationPolicy({
    identity: {
      reread: async (subject) => ({
        status: "ok",
        principal:
          subject.principal?.kind === "installation"
            ? person(role)
            : (subject.principal as Principal),
      }),
    },
    agents: {
      agentOf: async (_workspaceId, resource) =>
        resource.kind === "agent" ? resource.id : null,
      isAdmin: async (_workspaceId, agentId, userId) =>
        agentAdmin && agentId === AGENT && userId === PERSON,
    },
    credentials: { unboundRefs: async () => [] },
  });
}

const slack = (
  options: {
    scopes?: SessionScope[];
    ceiling?: AuthorizationSubject["surface"]["ceiling"];
    agentId?: string;
  } = {},
): AuthorizationSubject => ({
  principal: installation(
    options.scopes ?? ["sessions:read", "sessions:write", "sessions:control"],
  ),
  actor_user_id: PERSON,
  linked_account: { id: "019a0000-0000-7000-8000-0000000000d1", revision: 1 },
  surface: {
    kind: "slack",
    slack_user_kind: "member",
    agent_id: options.agentId ?? AGENT,
    channel_id: "C0A1",
    ceiling: options.ceiling ?? {
      actions: ["session.read", "session.submit"],
      disclosure: "full",
    },
  },
});
const web = (role: WorkspaceRole): AuthorizationSubject => ({
  principal: person(role),
  actor_user_id: PERSON,
  surface: { kind: "web" },
});

async function reason(
  role: WorkspaceRole,
  agentAdmin: boolean,
  subject: AuthorizationSubject,
  action: AuthorizationAction = "routine.resume",
) {
  const decision = await policyFor(role, agentAdmin).authorize({
    subject,
    action,
    resource: { kind: "agent", id: AGENT, owner_scope: WORKSPACE },
    request_id: crypto.randomUUID(),
  });
  return decision.reason_code;
}

describe("routine.resume on Slack", () => {
  test("a workspace manager and the agent's admin pass; any other member is refused for role", async () => {
    expect(await reason("admin", false, slack())).toBe("ok");
    expect(await reason("member", true, slack())).toBe("ok");
    expect(await reason("member", false, slack())).toBe("role");
  });

  test("an installation without sessions:write refuses even a manager", async () => {
    const subject = slack({ scopes: ["sessions:read", "sessions:control"] });
    expect(await reason("admin", false, subject)).toBe("surface_ceiling");
    expect(await reason("member", true, subject)).toBe("surface_ceiling");
  });

  test("a channel whose ceiling has no session.submit refuses a manager and the agent's admin", async () => {
    const subject = slack({
      ceiling: {
        actions: ["session.read", "session.control"],
        disclosure: "full",
      },
    });
    expect(await reason("admin", false, subject)).toBe("surface_ceiling");
    expect(await reason("member", true, subject)).toBe("surface_ceiling");
  });

  test("another agent's app reaches none", async () => {
    expect(await reason("admin", false, slack({ agentId: OTHER_AGENT }))).toBe(
      "agent_ceiling",
    );
  });

  test("routine.manage stays outside Slack's ceiling, for a manager too", async () => {
    expect(await reason("admin", false, slack(), "routine.manage")).toBe(
      "surface_ceiling",
    );
    expect(await reason("member", true, slack(), "routine.manage")).toBe(
      "surface_ceiling",
    );
  });
});

describe("routine.resume on the web", () => {
  test("allows whom routine.manage allows, for each role and agent admin", async () => {
    const table: [WorkspaceRole, boolean][] = [
      ["admin", false],
      ["admin", true],
      ["member", true],
      ["member", false],
    ];
    const read = async (action: AuthorizationAction) =>
      Promise.all(
        table.map(async ([role, admin]) =>
          reason(role, admin, web(role), action),
        ),
      );
    expect(await read("routine.resume")).toEqual(await read("routine.manage"));
    expect(await read("routine.resume")).toEqual(["ok", "ok", "ok", "role"]);
  });
});
