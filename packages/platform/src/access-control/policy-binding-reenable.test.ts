import { describe, expect, test } from "bun:test";
import {
  type AuthorizationReason,
  authorizationDecisionSchema,
  type Principal,
  SESSION_SCOPE_VALUES,
  type SurfaceChannelKind,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  ChannelMemberCheckable,
  ChannelMemberQuestion,
} from "../surface/ports/channel-member-checkable.ts";
import type { SurfaceBindingRecord } from "../surface/ports/surface-binding-store.ts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  type IdentityReader,
} from "./policy.ts";

// Turning an emergency-stopped private channel on again (binding.reenable):
// a member of that channel now, as its member list from Slack says, and no
// one else.

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
const KEY = "019a0000-0000-7000-8000-0000000000f1";
const BINDINGS = {
  private: "019a0000-0000-7000-8000-00000000b0a1",
  public: "019a0000-0000-7000-8000-00000000b0a2",
  dm: "019a0000-0000-7000-8000-00000000b0a3",
} as const;
const CHANNELS: Record<keyof typeof BINDINGS, string | null> = {
  private: "G0STOP",
  public: "C0OPEN",
  dm: null,
};
const KINDS: Record<keyof typeof BINDINGS, SurfaceChannelKind> = {
  private: "private_channel",
  public: "public_channel",
  dm: "dm",
};

const USERS = {
  // In the stopped channel now.
  member: "019a0000-0000-7000-8000-0000000000c1",
  // Was in it, and left: Slack's list no longer names them.
  left: "019a0000-0000-7000-8000-0000000000c2",
  // In another private channel of the agent, not this one.
  elsewhere: "019a0000-0000-7000-8000-0000000000c3",
  // The workspace's admin, not in the channel.
  admin: "019a0000-0000-7000-8000-0000000000c4",
  // Slack cannot say about them now.
  unsure: "019a0000-0000-7000-8000-0000000000c5",
} as const;
type Person = keyof typeof USERS;
const ROLES: Record<Person, WorkspaceRole> = {
  member: "member",
  left: "member",
  elsewhere: "member",
  admin: "owner",
  unsure: "member",
};
const IN_CHANNEL: Record<string, readonly string[]> = {
  G0STOP: [USERS.member],
  G0OTHER: [USERS.elsewhere],
  C0OPEN: [USERS.member, USERS.left, USERS.elsewhere],
};

function recordOf(which: keyof typeof BINDINGS): SurfaceBindingRecord {
  return {
    id: BINDINGS[which],
    workspaceId: WORKSPACE,
    agentId: AGENT,
    installationId: "019a0000-0000-7000-8000-00000000d0a1",
    channelId: CHANNELS[which],
    channelKind: KINDS[which],
    mode: "off",
    listen: "free",
    m1JudgmentsPerHour: 12,
    reportMode: null,
    ceiling: { actions: [], disclosure: "full" },
    home: false,
    memoryWritePolicy: "deny",
    agentAccount: false,
    agentAccountGuestPausedAt: null,
    sharedTools: false,
    sharedFiles: false,
    status: "ready",
    approvedAt: null,
    membership: null,
    muted: false,
    revision: 3,
    createdAt: new Date(0),
    revokedAt: null,
  };
}

function world(identity: IdentityReader = plain) {
  const asked: ChannelMemberQuestion[] = [];
  const channelMembers: ChannelMemberCheckable = {
    isMember: async () => {
      throw new Error(
        "a turn-on asks membership, which keeps the unknown apart",
      );
    },
    async membership(input) {
      asked.push(input);
      if (input.userId === USERS.unsure) return "unconfirmed";
      return (IN_CHANNEL[input.channelId] ?? []).includes(input.userId)
        ? "member"
        : "not_member";
    },
    cachedMembership: async () => {
      throw new Error("a turn-on waits for the list rather than take none");
    },
    answerMembership: async () => {
      throw new Error("not asked");
    },
  };
  const policy = createAuthorizationPolicy({
    identity,
    channelMembers,
    bindings: {
      async findBinding(workspaceId, bindingId) {
        if (workspaceId !== WORKSPACE) return null;
        const which = (Object.keys(BINDINGS) as (keyof typeof BINDINGS)[]).find(
          (key) => BINDINGS[key] === bindingId,
        );
        return which === undefined ? null : recordOf(which);
      },
    },
  });
  return { policy, asked };
}

const plain: IdentityReader = {
  reread: async (s) => ({ status: "ok", principal: s.principal }),
};

function person(who: Person): Caller {
  const role = ROLES[who];
  return callerFor(
    {
      kind: "user",
      id: USERS[who],
      workspace_id: WORKSPACE,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    "r",
  );
}

const keyPrincipal = (): Principal => ({
  kind: "api_key",
  id: KEY,
  owner_id: WORKSPACE,
  workspace_id: WORKSPACE,
  scopes: [...SESSION_SCOPE_VALUES],
});

async function reasonFor(
  caller: Caller,
  bindingId: string,
  identity: IdentityReader = plain,
): Promise<{ reason: AuthorizationReason; asked: ChannelMemberQuestion[] }> {
  const { policy, asked } = world(identity);
  const decision = await policy.authorize({
    subject: caller.subject,
    action: "binding.reenable",
    resource: {
      kind: "surface_binding",
      id: bindingId,
      owner_scope: WORKSPACE,
    },
    request_id: caller.requestId,
  });
  return {
    reason: authorizationDecisionSchema.parse(decision).reason_code,
    asked,
  };
}

describe("binding.reenable: turning a stopped private channel on as its member", () => {
  test("a member of the channel now may, as the channel's member list says", async () => {
    const { reason, asked } = await reasonFor(
      person("member"),
      BINDINGS.private,
    );
    expect(reason).toBe("ok");
    expect(asked).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        channelId: "G0STOP",
        userId: USERS.member,
      },
    ]);
  });

  test("who left the channel, a member of another channel and a workspace admin outside it are refused as no members", async () => {
    for (const who of ["left", "elsewhere", "admin"] as const) {
      expect((await reasonFor(person(who), BINDINGS.private)).reason).toBe(
        "not_channel_member",
      );
    }
  });

  test("one Slack cannot say about now is refused apart, so a screen can ask again", async () => {
    expect((await reasonFor(person("unsure"), BINDINGS.private)).reason).toBe(
      "channel_member_unconfirmed",
    );
  });

  test("an API key, a person's or the agent's, is refused and Slack is not asked", async () => {
    const personal = await reasonFor(
      callerFor(keyPrincipal(), { kind: "api" }, "r", {
        creatorId: USERS.member,
      }),
      BINDINGS.private,
      {
        reread: async (s) => ({
          status: "ok",
          principal: s.principal,
          keyCreator: { userId: USERS.member, role: "member" },
        }),
      },
    );
    const agentKey = await reasonFor(
      callerFor(keyPrincipal(), { kind: "api" }, "r", {
        creatorId: null,
        agentId: AGENT,
      }),
      BINDINGS.private,
      {
        reread: async (s) => ({
          status: "ok",
          principal: s.principal,
          keyAgentId: AGENT,
        }),
      },
    );
    for (const refused of [personal, agentKey]) {
      expect(refused).toEqual({ reason: "role", asked: [] });
    }
  });

  test("a public channel and the DM binding are no member's to turn on, whoever is in them", async () => {
    for (const binding of [BINDINGS.public, BINDINGS.dm]) {
      expect(await reasonFor(person("member"), binding)).toEqual({
        reason: "not_private_channel",
        asked: [],
      });
    }
  });

  test("a binding the workspace does not have is not found", async () => {
    expect(
      (
        await reasonFor(
          person("member"),
          "019a0000-0000-7000-8000-00000000b0ff",
        )
      ).reason,
    ).toBe("not_found");
  });
});
