import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type { SessionShareStore } from "./ports/session-share-store.ts";
import {
  createSessionShareService,
  startShareOf as startShareBy,
} from "./session-share-service.ts";

test("getShare passes on the audience the store read, and adds none it did not", async () => {
  const read = (audience: { audience?: "agent_users" }) =>
    createSessionShareService({
      authorization: {
        authorize: async () => ({ outcome: "allow" }),
      } as unknown as AuthorizationPolicy,
      store: {
        get: async () => ({ updatedAt: null, ...audience }),
      } as unknown as SessionShareStore,
    }).getShare(
      callerFor(
        {
          kind: "user",
          id: crypto.randomUUID(),
          workspace_id: crypto.randomUUID(),
          role: "member",
          scopes: [...scopesForRole("member")],
        },
        { kind: "web" },
        crypto.randomUUID(),
      ),
      crypto.randomUUID(),
    );

  expect((await read({ audience: "agent_users" })).audience).toBe(
    "agent_users",
  );
  expect("audience" in (await read({}))).toBe(false);
});

test("getShare names the teams a session reaches to a person, and to a key none", async () => {
  const audience_teams = [{ id: crypto.randomUUID(), name: "Sales" }];
  const service = createSessionShareService({
    authorization: {
      authorize: async () => ({ outcome: "allow" }),
    } as unknown as AuthorizationPolicy,
    store: {
      get: async () => ({
        updatedAt: null,
        audience: "agent_users",
        audienceTeams: audience_teams,
      }),
    } as unknown as SessionShareStore,
  });
  const workspace = crypto.randomUUID();
  const read = (
    principal: Parameters<typeof callerFor>[0],
    kind: "web" | "api",
  ) =>
    service.getShare(
      callerFor(principal, { kind }, crypto.randomUUID()),
      crypto.randomUUID(),
    );
  const scopes = [...scopesForRole("member")];
  const id = crypto.randomUUID();
  expect(
    await read(
      { kind: "user", id, workspace_id: workspace, role: "member", scopes },
      "web",
    ),
  ).toMatchObject({ audience: "agent_users", audience_teams });
  const toKey = await read(
    {
      kind: "api_key",
      id,
      owner_id: workspace,
      workspace_id: workspace,
      scopes,
    },
    "api",
  );
  expect(toKey).toMatchObject({ audience: "agent_users" });
  expect("audience_teams" in toKey).toBe(false);
});

test("[보안] a share is read, and answered after a change, as the caller may see its channel", async () => {
  const workspace = crypto.randomUUID();
  const channel = crypto.randomUUID();
  const caller = callerFor(
    {
      kind: "user",
      id: crypto.randomUUID(),
      workspace_id: workspace,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  const asked: unknown[] = [];
  const service = createSessionShareService({
    authorization: {
      authorize: async () => ({ outcome: "allow" }),
      privateChannelsOf: async () => ({
        conversationIds: [channel],
        pending: false,
      }),
    } as unknown as AuthorizationPolicy,
    store: {
      get: async (_owner: string, _session: string, viewer: unknown) => {
        asked.push(viewer);
        return { updatedAt: null };
      },
      set: async ({ viewer }: { viewer: unknown }) => {
        asked.push(viewer);
        return { outcome: "unchanged", share: { updatedAt: null } };
      },
    } as unknown as SessionShareStore,
  });
  await service.getShare(caller, crypto.randomUUID());
  await service.setShare(caller, crypto.randomUUID(), { scope: "private" });
  const viewer = { userId: caller.actor?.userId, privateChannels: [channel] };
  expect(asked).toMatchObject([viewer, viewer]);
});

test.each([
  ["people", "user_ids", "view_only_user_ids", "viewOnlyUserIds"],
  ["team", "team_ids", "view_only_team_ids", "viewOnlyTeamIds"],
] as const)(
  "who only views a session shared with %s reaches the store as it was said, none and nothing said told apart, and is read back",
  async (scope, ids, views, stored) => {
    const chosen = [crypto.randomUUID()];
    const share = { updatedAt: null, [stored]: chosen };
    const asked: Record<string, unknown>[] = [];
    const service = createSessionShareService({
      authorization: {
        authorize: async () => ({ outcome: "allow" }),
      } as unknown as AuthorizationPolicy,
      store: {
        get: async () => share,
        set: async (input: Record<string, unknown>) => {
          asked.push(input);
          return { outcome: "changed", share };
        },
      } as unknown as SessionShareStore,
    });
    const caller = callerFor(
      {
        kind: "user",
        id: crypto.randomUUID(),
        workspace_id: crypto.randomUUID(),
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
    const session = crypto.randomUUID();
    const named = { scope, [ids]: chosen };
    await service.setShare(caller, session, { ...named, [views]: chosen });
    await service.setShare(caller, session, { ...named, [views]: [] });
    await service.setShare(caller, session, named);
    expect(asked.map((input) => input[stored])).toEqual([
      chosen,
      [],
      undefined,
    ]);
    expect((await service.getShare(caller, session))[views]).toEqual(chosen);
  },
);

describe("setShare: a private session is not widened", () => {
  const workspace = crypto.randomUUID();
  const owner = crypto.randomUUID();
  const caller = callerFor(
    {
      kind: "user",
      id: owner,
      workspace_id: workspace,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  const allowAll = {
    authorize: async () => ({ outcome: "allow" }),
  } as unknown as AuthorizationPolicy;

  test.each([
    ["private_fixed", "workspace", "private_session"],
    ["no_starter", "private", "session_without_starter"],
  ] as const)(
    "the store's %s is a 409 with its reason_code",
    async (outcome, scope, reason_code) => {
      const service = createSessionShareService({
        authorization: allowAll,
        store: {
          set: async () => ({ outcome }),
        } as unknown as SessionShareStore,
      });
      const refused = await service
        .setShare(caller, crypto.randomUUID(), { scope })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(SessionServiceError);
      expect(refused).toMatchObject({
        code: "REVISION_CONFLICT",
        details: { reason_code },
      });
    },
  );
});

describe("listAuditTargets: the primary owner's alone", () => {
  test("another owner, a member and an API key are refused and recorded before anything is read", async () => {
    const workspace = crypto.randomUUID();
    const primary = crypto.randomUUID();
    const person = crypto.randomUUID();
    const recorded: string[] = [];
    const read: unknown[] = [];
    const usable = crypto.randomUUID();
    const session = crypto.randomUUID();
    const service = createSessionShareService({
      statesOf: async (ids) => new Map(ids.map((id) => [id, "cut_off"])),
      authorization: {
        privateChannelsOf: async () => ({
          conversationIds: [crypto.randomUUID()],
          agentIds: [usable],
          pending: false,
        }),
        authorize: createAuthorizationPolicy({
          identity: {
            reread: async ({ principal }) => ({
              status: "ok",
              principal,
              ...(principal.id === primary && { primaryOwner: true as const }),
            }),
          },
          decisions: {
            async record({ request, decision }) {
              recorded.push(
                `${request.subject.principal?.kind} ${decision.outcome} ${request.resource.kind} ${request.resource.id}`,
              );
            },
          },
        }).authorize,
      },
      store: {
        auditTargets: async (input: unknown) => {
          read.push(input);
          return {
            items: [
              { kind: "session", id: session },
              { kind: "conversation", id: crypto.randomUUID() },
            ],
            next_cursor: null,
          };
        },
      } as unknown as SessionShareStore,
    });
    const caller = (role: "owner" | "member", id: string) =>
      callerFor(
        {
          kind: "user",
          id,
          workspace_id: workspace,
          role,
          scopes: [...scopesForRole(role)],
        },
        { kind: "web" },
        crypto.randomUUID(),
      );
    const key = callerFor(
      {
        kind: "api_key",
        id: crypto.randomUUID(),
        owner_id: workspace,
        workspace_id: workspace,
        scopes: [...scopesForRole("owner")],
      },
      { kind: "api" },
      crypto.randomUUID(),
    );
    const query = { user_id: person, limit: 50 };
    for (const refused of [
      caller("owner", crypto.randomUUID()),
      caller("member", crypto.randomUUID()),
      key,
    ]) {
      await expect(
        service.listAuditTargets(refused, query),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(read).toEqual([]);
    const looked = `user ${person}`;
    expect(recorded).toEqual([
      `user deny ${looked}`,
      `user deny ${looked}`,
      `api_key deny ${looked}`,
    ]);

    const { items } = await service.listAuditTargets(
      caller("owner", primary),
      query,
    );
    expect(items.map((item) => "state" in item && item.state)).toEqual([
      "cut_off",
      false,
    ]);
    // Told what the reader may use, and no private channel they are in.
    expect(read).toMatchObject([
      {
        ownerId: workspace,
        workspaceId: workspace,
        userId: person,
        viewer: {
          userId: primary,
          agentIds: [usable],
          privateChannels: [],
        },
      },
    ]);
    expect(recorded.at(-1)).toBe(`user allow ${looked}`);
  });
});

describe("startShareOf: how a new session starts shared", () => {
  const startShareOf = (
    input: Parameters<typeof startShareBy>[0],
    signedInPerson: boolean,
  ) => startShareBy(input, signedInPerson, crypto.randomUUID());

  test("private is a person's to choose: where none starts the session it is a 400 with a reason", () => {
    const byNobody = (input: Parameters<typeof startShareBy>[0]) =>
      startShareBy(input, false, null);
    let refused: unknown;
    try {
      byNobody({ body: { share_scope: "private" } });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused).toMatchObject({
      code: "BAD_REQUEST",
      details: { reason_code: "session_without_starter" },
    });
    expect(byNobody({ body: { share_scope: "workspace" } })).toEqual({});
    expect(byNobody({ body: {} })).toEqual({});
    // A place's own scope is no one's choice.
    for (const shareScope of ["private", "private_channel"] as const) {
      expect(
        byNobody({ shareScope, body: { share_scope: "private" } }),
      ).toEqual({ shareScope });
    }
  });

  test("a person signed in to the console has the choice sent remembered, private or workspace", () => {
    expect(startShareOf({ body: { share_scope: "private" } }, true)).toEqual({
      shareScope: "private",
      rememberShareScope: "private",
    });
    expect(startShareOf({ body: { share_scope: "workspace" } }, true)).toEqual({
      rememberShareScope: "workspace",
    });
  });

  test("a continued session's choice (remember_share_scope: false) opens it so and is not remembered", () => {
    for (const sent of ["private", "workspace"] as const) {
      expect(
        startShareOf(
          { body: { share_scope: sent, remember_share_scope: false } },
          true,
        ).rememberShareScope,
      ).toBeUndefined();
    }
    expect(
      startShareOf(
        { body: { share_scope: "private", remember_share_scope: false } },
        true,
      ),
    ).toEqual({ shareScope: "private" });
    expect(
      startShareOf(
        { body: { share_scope: "private", remember_share_scope: true } },
        true,
      ),
    ).toEqual({ shareScope: "private", rememberShareScope: "private" });
  });

  test("an API key's choice opens the session so and is not remembered", () => {
    expect(startShareOf({ body: { share_scope: "private" } }, false)).toEqual({
      shareScope: "private",
    });
    expect(startShareOf({ body: { share_scope: "workspace" } }, false)).toEqual(
      {},
    );
  });

  test("nothing sent opens it workspace-wide and remembers nothing, whoever sends it", () => {
    expect(startShareOf({ body: {} }, true)).toEqual({});
    expect(startShareOf({ body: {} }, false)).toEqual({});
  });

  test("the place's own scope comes before the body's", () => {
    expect(
      startShareOf({ shareScope: "private_channel", body: {} }, false),
    ).toEqual({ shareScope: "private_channel" });
    expect(startShareOf({ shareScope: "private", body: {} }, false)).toEqual({
      shareScope: "private",
    });
  });

  test("a body's workspace or private never wins over the place's scope, for a key or a person", () => {
    for (const place of ["private", "private_channel"] as const) {
      for (const sent of ["workspace", "private"] as const) {
        for (const signedIn of [false, true]) {
          expect({
            place,
            sent,
            signedIn,
            scope: startShareOf(
              { shareScope: place, body: { share_scope: sent } },
              signedIn,
            ).shareScope,
          }).toEqual({ place, sent, signedIn, scope: place });
        }
      }
    }
  });
});
