import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  SessionServiceError,
} from "../access-control/index.ts";
import { callerFor } from "../access-control/policy.ts";
import type { SessionShareStore } from "./ports/session-share-store.ts";
import {
  createSessionShareService,
  startShareOf,
} from "./session-share-service.ts";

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

  test("the store's private_fixed is a 409 with reason_code private_session", async () => {
    const service = createSessionShareService({
      authorization: allowAll,
      store: {
        set: async () => ({ outcome: "private_fixed" }),
      } as unknown as SessionShareStore,
    });
    const refused = await service
      .setShare(caller, crypto.randomUUID(), { scope: "workspace" })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused).toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "private_session" },
    });
  });
});

describe("getShare: who sees the session", () => {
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

  test("the store's audience goes into the answer, and none is added when it has none", async () => {
    const read = (audience: { audience?: "agent_users" }) =>
      createSessionShareService({
        authorization: {
          authorize: async () => ({ outcome: "allow" }),
        } as unknown as AuthorizationPolicy,
        store: {
          get: async () => ({ updatedAt: null, ...audience }),
        } as unknown as SessionShareStore,
      }).getShare(caller, crypto.randomUUID());

    expect((await read({ audience: "agent_users" })).audience).toBe(
      "agent_users",
    );
    expect("audience" in (await read({}))).toBe(false);
  });
});

describe("startShareOf: how a new session starts shared", () => {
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
