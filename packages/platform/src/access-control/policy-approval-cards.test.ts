import { describe, expect, test } from "bun:test";
import {
  type AuthorizationReason,
  type AuthorizationResource,
  authorizationDecisionSchema,
  type Principal,
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  ApprovalPlace,
  RequestPlace,
} from "../sessions/ports/session-share-store.ts";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  type IdentityReader,
} from "./policy.ts";

// A tool permission or question card is answered by the approver table of
// the place its turn was asked in, and only by a signed-in person.

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
const SESSION = "019a0000-0000-7000-8000-00000000e0a1";
const REQUEST = "toolu_card_1";
const KEY = "019a0000-0000-7000-8000-0000000000f1";
const PEOPLE = {
  // Started the session.
  starter: "019a0000-0000-7000-8000-0000000000c1",
  // Asked for the turn that waits, a plain member of the agent's team.
  asker: "019a0000-0000-7000-8000-0000000000c2",
  agentAdmin: "019a0000-0000-7000-8000-0000000000c3",
  owner: "019a0000-0000-7000-8000-0000000000c4",
  member: "019a0000-0000-7000-8000-0000000000c5",
  teamMember: "019a0000-0000-7000-8000-0000000000c6",
} as const;
type Who = keyof typeof PEOPLE;
const ROLES: Record<Who, WorkspaceRole> = {
  starter: "member",
  asker: "member",
  agentAdmin: "member",
  owner: "owner",
  member: "member",
  teamMember: "member",
};

const person = (who: Who): Caller =>
  callerFor(
    {
      kind: "user",
      id: PEOPLE[who],
      workspace_id: WORKSPACE,
      role: ROLES[who],
      scopes: [...scopesForRole(ROLES[who])],
    },
    { kind: "web" },
    "r",
  );

const keyPrincipal = (workspaceId: string | null): Principal => ({
  kind: "api_key",
  id: KEY,
  owner_id: WORKSPACE,
  workspace_id: workspaceId,
  scopes: [...SESSION_SCOPE_VALUES],
});

const plain: IdentityReader = {
  reread: async (s) => ({ status: "ok", principal: s.principal }),
};

function policy(options: {
  place?: ApprovalPlace;
  // Whom the session is visible to; everyone by default.
  sees?: (userId: string | null) => boolean;
  keyMadeSession?: boolean;
  identity?: IdentityReader;
  /** Everyone may only view the session. */
  viewOnly?: boolean;
}) {
  const agents: AgentAuthority = {
    async agentOf() {
      return AGENT;
    },
    relationTo: async (_ws, _agent, userId) =>
      userId === PEOPLE.agentAdmin
        ? "manager"
        : userId === PEOPLE.asker || userId === PEOPLE.teamMember
          ? "team_member"
          : null,
    async usageOf() {
      return { allowed: true, basis: "public", teamId: null };
    },
  };
  const at: RequestPlace = {
    workspaceId: WORKSPACE,
    agentId: AGENT,
    place: options.place ?? "console",
    requesterUserId: PEOPLE.asker,
    ...(options.place === "private_session" && {
      holderUserId: PEOPLE.starter,
    }),
    channels: [],
  };
  return createAuthorizationPolicy({
    identity: options.identity ?? plain,
    agents,
    sessions: {
      async visibleTo(_ownerId, _sessionId, viewer) {
        return options.sees?.(viewer.userId) ?? true;
      },
      async originOf() {
        return options.keyMadeSession
          ? { creatorUserId: null, creatorApiKeyId: KEY }
          : { creatorUserId: PEOPLE.starter, creatorApiKeyId: null };
      },
      async requestPlace(_ownerId, sessionId, requestId) {
        return sessionId === SESSION && requestId === REQUEST ? at : null;
      },
      shareAccess: async () => (options.viewOnly ? "view" : "continue"),
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
    },
  });
}

async function answer(
  caller: Caller,
  options: Parameters<typeof policy>[0] = {},
  reach: Pick<AuthorizationResource, "lasting" | "lasting_account"> = {},
): Promise<AuthorizationReason> {
  const decided = await policy(options).authorize({
    subject: caller.subject,
    action: "session.approve",
    resource: {
      kind: "session",
      id: SESSION,
      owner_scope: WORKSPACE,
      pending_request_id: REQUEST,
      ...reach,
    },
    request_id: caller.requestId,
  });
  return authorizationDecisionSchema.parse(decided).reason_code;
}

describe("a tool permission or question card", () => {
  test("is the turn's requester's, not the session starter's: B answers the turn B asked for", async () => {
    expect(await answer(person("asker"))).toBe("ok");
    expect(await answer(person("starter"))).toBe("role");
    expect(await answer(person("member"))).toBe("role");
    expect(await answer(person("owner"))).toBe("ok");
    expect(await answer(person("agentAdmin"))).toBe("ok");
  });

  test("[보안] of a session all of them may only view is answered by who asked, the agent's manager and the owner, not its team member", async () => {
    expect(await answer(person("teamMember"))).toBe("ok");
    for (const [who, reason] of [
      ["asker", "ok"],
      ["agentAdmin", "ok"],
      ["owner", "ok"],
      ["teamMember", "share_view_only"],
      ["member", "role"],
    ] as const) {
      const caller = person(who);
      expect([who, await answer(caller, { viewOnly: true })]).toEqual([
        who,
        reason,
      ]);
      const at = {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        place: "console" as const,
        requesterUserId: PEOPLE.asker,
        channels: [],
      };
      // The lists and counts judge it alike.
      expect(
        await policy({ viewOnly: true }).answerableAmong?.(
          caller.subject,
          WORKSPACE,
          [{ sessionId: SESSION, place: at }],
        ),
      ).toEqual([reason === "ok"]);
    }
    // Nor are they told of it where they do not see the session.
    expect(
      await answer(person("teamMember"), {
        viewOnly: true,
        sees: () => false,
      }),
    ).toBe("not_found");
  });

  test("in a DM is its requester's alone", async () => {
    expect(await answer(person("asker"), { place: "dm" })).toBe("ok");
    for (const who of ["owner", "agentAdmin", "starter"] as const) {
      expect(await answer(person(who), { place: "dm" })).toBe("role");
    }
  });

  test("in a private session is its starter's alone; to everyone else it does not exist", async () => {
    const at = {
      place: "private_session",
      sees: (userId: string | null) => userId === PEOPLE.starter,
    } as const;
    expect(await answer(person("starter"), at)).toBe("ok");
    for (const who of ["asker", "owner", "agentAdmin", "member"] as const) {
      expect(await answer(person(who), at)).toBe("not_found");
    }
  });

  test("an agent's manager answers without the session shared with them; anyone else unseen learns nothing", async () => {
    const sees = (userId: string | null) => userId === PEOPLE.asker;
    expect(await answer(person("agentAdmin"), { sees })).toBe("ok");
    expect(await answer(person("member"), { sees })).toBe("not_found");
    // In a DM the owner is no approver, so the session stays hidden.
    expect(await answer(person("agentAdmin"), { sees, place: "dm" })).toBe(
      "not_found",
    );
  });

  test("a key never answers: a personal key and an agent's key are refused, the key that made the session as its own approval", async () => {
    const personal = callerFor(keyPrincipal(WORKSPACE), { kind: "api" }, "r", {
      creatorId: PEOPLE.asker,
    });
    const personalIdentity: IdentityReader = {
      reread: async (s) => ({
        status: "ok",
        principal: s.principal,
        keyCreator: { userId: PEOPLE.asker, role: "member" },
      }),
    };
    expect(await answer(personal, { identity: personalIdentity })).toBe("role");
    const agentKey = callerFor(keyPrincipal(WORKSPACE), { kind: "api" }, "r", {
      creatorId: null,
      agentId: AGENT,
    });
    const agentIdentity: IdentityReader = {
      reread: async (s) => ({
        status: "ok",
        principal: s.principal,
        keyAgentId: AGENT,
      }),
    };
    expect(await answer(agentKey, { identity: agentIdentity })).toBe("role");
    expect(
      await answer(agentKey, { identity: agentIdentity, keyMadeSession: true }),
    ).toBe("self_approval");
    expect(
      await answer(personal, {
        identity: personalIdentity,
        keyMadeSession: true,
      }),
    ).toBe("self_approval");
  });

  test("a key without a workspace never answers, nor for the session it made", async () => {
    const { subject } = callerFor(keyPrincipal(null), { kind: "api" }, "r");
    for (const [keyMadeSession, reason] of [
      [false, "role"],
      [true, "self_approval"],
    ] as const) {
      const judge = policy({ keyMadeSession });
      // A card, then an approval that names no request.
      for (const pending_request_id of [REQUEST, undefined]) {
        const decided = await judge.authorize({
          subject,
          action: "session.approve",
          resource: {
            kind: "session",
            id: SESSION,
            owner_scope: WORKSPACE,
            ...(pending_request_id && { pending_request_id }),
          },
          request_id: "r",
        });
        expect(decided.reason_code).toBe(reason);
      }
      expect(
        await judge.answerableAmong?.(subject, WORKSPACE, [
          {
            sessionId: SESSION,
            place: {
              workspaceId: WORKSPACE,
              agentId: AGENT,
              place: "api",
              requesterUserId: null,
              channels: [],
            },
          },
        ]),
      ).toEqual([false]);
    }
  });

  // Beside the right to answer the card, which `starter` and `member` lack.
  test.each<
    [
      string,
      NonNullable<AuthorizationResource["lasting_account"]>,
      Record<Who, AuthorizationReason>,
    ]
  >([
    [
      "the workspace's account is a workspace owner's",
      { owner: "workspace" },
      {
        teamMember: "lasting_choice",
        starter: "role",
        member: "role",
        asker: "lasting_choice",
        agentAdmin: "lasting_choice",
        owner: "ok",
      },
    ],
    [
      "the agent's account is its managers' and a workspace owner's",
      { owner: "agent" },
      {
        teamMember: "lasting_choice",
        starter: "role",
        member: "role",
        asker: "lasting_choice",
        agentAdmin: "ok",
        owner: "ok",
      },
    ],
    [
      "a person's account is theirs alone, an owner or not",
      { owner: "user", user_id: PEOPLE.asker },
      {
        teamMember: "lasting_choice",
        starter: "role",
        member: "role",
        asker: "ok",
        agentAdmin: "lasting_choice",
        owner: "lasting_choice",
      },
    ],
  ])("a choice that lasts on %s", async (_name, lasting_account, expected) => {
    for (const who of Object.keys(PEOPLE) as Who[]) {
      const decided = await answer(
        person(who),
        {},
        { lasting: true, lasting_account },
      );
      expect([who, decided]).toEqual([who, expected[who]]);
    }
  });

  test("a request the store cannot place has no approver: everyone hears not_found, an owner too", async () => {
    const decide = (who: "owner" | "member") =>
      policy({}).authorize({
        subject: person(who).subject,
        action: "session.approve",
        resource: {
          kind: "session",
          id: SESSION,
          owner_scope: WORKSPACE,
          pending_request_id: "toolu_unknown",
        },
        request_id: "r",
      });
    for (const who of ["owner", "member"] as const) {
      expect(
        authorizationDecisionSchema.parse(await decide(who)).reason_code,
      ).toBe("not_found");
    }
  });
});
