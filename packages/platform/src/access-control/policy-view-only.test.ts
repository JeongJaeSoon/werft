import { describe, expect, test } from "bun:test";
import {
  type AuthorizationAction,
  type AuthorizationReason,
  type Principal,
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type {
  PrivateChannelPlace,
  SessionOrigin,
  SessionViewer,
} from "../sessions/ports/session-share-store.ts";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  type IdentityReader,
  type SessionAccess,
} from "./policy.ts";
import { requirePermitted, wouldDecide } from "./require-permitted.ts";

// Whoever a session's share lets only read it sends it nothing, controls
// nothing, decides no recovery and renames nothing.

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const HOLDER = crypto.randomUUID();
const READER = crypto.randomUUID();
const KEY = crypto.randomUUID();
const OTHER_KEY = crypto.randomUUID();

const REFUSED = [
  "session.submit",
  "session.control",
  "session.recover",
  "session.rename",
] as const satisfies readonly AuthorizationAction[];

const PERSONS: SessionOrigin = {
  creatorUserId: HOLDER,
  creatorApiKeyId: null,
};
const KEYS: SessionOrigin = { creatorUserId: null, creatorApiKeyId: KEY };
const CHANNEL: PrivateChannelPlace = {
  conversationId: crypto.randomUUID(),
  agentId: AGENT,
  channelId: "C0PRIV",
};

const agents: AgentAuthority = {
  agentOf: async () => AGENT,
  relationTo: async () => "manager" as const,
};
const inChannel = {
  isMember: async () => true,
  membership: async () => "member" as const,
  cachedMembership: async () => "member" as const,
  answerMembership: async () => "member" as const,
};

const person = (userId: string, role: WorkspaceRole = "member") =>
  ({
    kind: "user",
    id: userId,
    workspace_id: WORKSPACE,
    role,
    scopes: [...scopesForRole(role)],
  }) satisfies Principal;
const onWeb = (userId: string, role?: WorkspaceRole) =>
  callerFor(person(userId, role), { kind: "web" }, "r");
const byKey = (id: string) =>
  callerFor(
    {
      kind: "api_key",
      id,
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: [...SESSION_SCOPE_VALUES],
    },
    { kind: "api" },
    "r",
    { creatorId: null },
  );

/** A policy over one session that everyone sees and `access` is shared for. */
function policy(
  options: {
    origin?: SessionOrigin;
    /** Null leaves the store without the method. */
    access?: "view" | "continue" | null;
    places?: PrivateChannelPlace[];
    identity?: IdentityReader;
  } = {},
) {
  const { access = "view" } = options;
  const asked: SessionViewer[] = [];
  const sessions: SessionAccess = {
    visibleTo: async () => true,
    originOf: async () => options.origin ?? PERSONS,
    cleanedUp: async () => null,
    privateChannels: async () => options.places ?? [],
    hiddenByAdmin: async () => false,
    ...(access !== null && {
      async shareAccess(_ownerId, _sessionId, viewer) {
        asked.push(viewer);
        return access;
      },
    }),
  };
  const authorization = createAuthorizationPolicy({
    agents,
    sessions,
    channelMembers: inChannel,
    ...(options.identity && { identity: options.identity }),
  });
  const reason = async (
    caller: Caller,
    action: AuthorizationAction,
    justification?: string,
    session_act?: "interrupt" | "stop" | "control",
  ): Promise<AuthorizationReason> =>
    (
      await authorization.authorize({
        subject: {
          ...caller.subject,
          ...(justification !== undefined && { justification }),
        },
        action,
        resource: {
          kind: "session",
          id: SESSION,
          owner_scope: WORKSPACE,
          ...(session_act && { session_act }),
        },
        request_id: caller.requestId,
      })
    ).reason_code;
  return { authorization, asked, reason };
}

describe("a session shared to view only", () => {
  test("refuses its reader input, control, recovery and a rename, an owner's rights over the agent included", async () => {
    const { reason, asked } = policy();
    for (const action of REFUSED) {
      expect(await reason(onWeb(READER), action)).toBe("share_view_only");
    }
    expect(new Set(asked.map((viewer) => viewer.userId))).toEqual(
      new Set([READER]),
    );
  });

  test("is still read, and its cards still answered by whom they are for", async () => {
    const { reason } = policy();
    expect(await reason(onWeb(READER), "session.read")).toBe("ok");
    expect(await reason(onWeb(READER), "session.approve")).toBe("ok");
  });

  test("writes nothing to GitHub for its reader, whom approving lets write it elsewhere", async () => {
    const write = (
      { authorization }: ReturnType<typeof policy>,
      caller: Caller,
    ) =>
      wouldDecide(authorization, caller, "session.approve", {
        kind: "session",
        id: SESSION,
        push_request_id: "p",
        github_write: true,
      }).then((decision) => decision?.reason_code);
    expect(await write(policy(), onWeb(READER, "owner"))).toBe(
      "share_view_only",
    );
    expect(await write(policy(), onWeb(HOLDER))).toBe("share_view_only");
    expect(await write(policy({ access: "continue" }), onWeb(READER))).toBe(
      "ok",
    );
  });

  test("tells the caller why", async () => {
    const { authorization } = policy();
    for (const action of REFUSED) {
      const refused = await requirePermitted(
        authorization,
        onWeb(READER),
        action,
        { kind: "session", id: SESSION },
      ).catch((error: unknown) => error);
      expect(refused).toMatchObject({
        code: "FORBIDDEN",
        details: { reason_code: "share_view_only" },
      });
    }
  });

  const stops = (
    { reason }: ReturnType<typeof policy>,
    caller: Caller,
    act: "interrupt" | "stop" | "control",
  ) => reason(caller, "session.control", undefined, act);

  test("is stopped by the person it was made for, who does nothing else in it", async () => {
    const shared = policy();
    for (const action of REFUSED) {
      expect(await shared.reason(onWeb(HOLDER), action)).toBe(
        "share_view_only",
      );
    }
    for (const act of ["interrupt", "stop"] as const) {
      expect(await stops(shared, onWeb(HOLDER), act)).toBe("ok");
      expect(await stops(shared, onWeb(READER, "owner"), act)).toBe(
        "share_view_only",
      );
    }
    expect(await stops(shared, onWeb(HOLDER), "control")).toBe(
      "share_view_only",
    );
  });

  test("is stopped by the key that made it, and no other", async () => {
    const shared = policy({ origin: KEYS });
    expect(await stops(shared, byKey(KEY), "stop")).toBe("ok");
    expect(await stops(shared, byKey(OTHER_KEY), "stop")).toBe(
      "share_view_only",
    );
    // A person's session is theirs, whichever key it was made with.
    const persons = policy({ origin: { ...KEYS, creatorUserId: HOLDER } });
    expect(await stops(persons, byKey(KEY), "stop")).toBe("share_view_only");
  });

  test("still takes what an owner does with a reason", async () => {
    const { reason } = policy();
    const admin = onWeb(READER, "owner");
    for (const action of ["session.control", "session.recover"] as const) {
      expect(await reason(admin, action, "incident 42")).toBe("ok");
      expect(await reason(admin, action, "  ")).toBe("share_view_only");
      expect(await reason(admin, action)).toBe("share_view_only");
      expect(await reason(onWeb(READER), action, "incident 42")).toBe(
        "share_view_only",
      );
    }
    expect(await reason(admin, "session.submit", "incident 42")).toBe(
      "share_view_only",
    );
  });

  test("opens to no reason behind a private channel's door", async () => {
    const { reason } = policy({ places: [CHANNEL] });
    expect(
      await reason(onWeb(READER, "owner"), "session.control", "incident 42"),
    ).toBe("share_view_only");
  });

  test("is not asked about in Slack, whose threads are their channel's", async () => {
    const { reason, asked } = policy({
      identity: {
        reread: async () => ({ status: "ok", principal: person(READER) }),
      },
    });
    const inThread = callerFor(
      {
        kind: "installation",
        id: crypto.randomUUID(),
        owner_id: WORKSPACE,
        workspace_id: WORKSPACE,
        scopes: ["sessions:write"],
      },
      {
        kind: "slack",
        channel_kind: "public_channel",
        slack_user_kind: "member",
        agent_id: AGENT,
        ceiling: { actions: ["session.submit"], disclosure: "full" },
      },
      "r",
    );
    const linked: Caller = {
      ...inThread,
      subject: { ...inThread.subject, actor_user_id: READER },
    };
    expect(await reason(linked, "session.submit")).toBe("ok");
    expect(asked).toEqual([]);
  });
});

test("a share to go on with, and a store that keeps no access, refuse nothing", async () => {
  for (const access of ["continue", null] as const) {
    const { reason } = policy({ access });
    for (const action of REFUSED) {
      expect(await reason(onWeb(READER, "owner"), action)).toBe("ok");
    }
  }
});
