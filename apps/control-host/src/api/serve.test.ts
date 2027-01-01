import { describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, createApiApp } from "./app.ts";
import { teamsApi } from "./definitions/access-control/teams.ts";
import { API } from "./definitions/index.ts";
import { installationStatusApi } from "./definitions/limits/installation-status.ts";
import { OLD_ROUTES } from "./old-routes.ts";
import { type Handlers, serve } from "./serve.ts";
import {
  signedIn,
  testKeyStore,
  withTestPeople,
} from "./test-support/bearer.ts";

const readsLate = {
  updateTeam: { ...teamsApi.updateTeam, bodyAfterAccess: true },
} as const;

// Each `@ts-expect-error` is the check: the typecheck fails once the line
// under it compiles.
export function handlersAreHeldToTheirDefinition(
  router: ApiRouter,
  good: Handlers<typeof teamsApi>,
) {
  serve(router, teamsApi, good);

  const { deleteTeam: _, ...missing } = good;
  // @ts-expect-error an operation has no handler
  serve(router, teamsApi, missing);

  // @ts-expect-error no definition names this operation
  serve(router, teamsApi, { ...good, renameTeem: good.updateTeam });

  const team = { team_id: "t1" };
  serve(router, teamsApi, {
    ...good,
    // @ts-expect-error the answer lacks the definition's fields
    getTeam: async () => team,
  });

  serve(router, teamsApi, {
    ...good,
    // @ts-expect-error a value has another type
    listTeams: async (input) => {
      const answer = await good.listTeams(input);
      return { ...answer, next_cursor: 1 };
    },
  });

  serve(router, teamsApi, {
    ...good,
    // @ts-expect-error the status is the definition's, so no response is taken
    createTeam: async ({ context }) => context.json({}, 202),
  });

  serve(router, teamsApi, {
    ...good,
    createTeam: (input) =>
      // @ts-expect-error the body has no such field
      good.createTeam({ ...input, body: { name: input.body.nmae } }),
  });

  serve(router, readsLate, {
    updateTeam: (input) =>
      // @ts-expect-error the body is not read yet
      good.updateTeam({ ...input, body: { name: input.body.name } }),
  });

  serve(router, teamsApi, {
    ...good,
    // @ts-expect-error the definition has no `bodyAfterAccess`
    createTeam: async (input) => input.readBody(),
  });

  // @ts-expect-error a served operation cannot be registered by hand
  apiRoute(router, "createTeam", async (context) => context.json({}));
}

describe("the old routes", () => {
  test("are operations of the API, each named once and in order", () => {
    expect(OLD_ROUTES.filter((id) => !(id in API))).toEqual([]);
    expect([...OLD_ROUTES]).toEqual([...new Set(OLD_ROUTES)].sort());
  });
});

describe("what a handler returns", () => {
  const HOSTS = {
    state: "pending",
    reason_code: "installation_hosts_pending",
    cause: "database_function_refused",
    since: "2026-11-30T00:00:00.000Z",
  };
  const STATUS = {
    profile: "production",
    no_disk_quota: false,
    installation_hosts: HOSTS,
  };
  const answer = async (value: unknown) => {
    const response = await createApiApp({
      keyStore: testKeyStore,
      identity: withTestPeople(),
      registerRoutes: (router) =>
        serve(router, installationStatusApi, {
          getInstallationStatus: async () => value as never,
        }),
    }).request("/v1/installation-status", {
      headers: signedIn(crypto.randomUUID()),
    });
    return { status: response.status, body: await response.json() };
  };

  test("is answered without the fields its definition lacks, at any depth", async () => {
    expect(
      await answer({
        ...STATUS,
        internal: 1,
        installation_hosts: { ...HOSTS, internal: 1 },
      }),
    ).toEqual({ status: 200, body: STATUS });
  });

  test("is no answer without a field its definition requires", async () => {
    const { no_disk_quota: _, ...missing } = STATUS;
    expect((await answer(missing)).status).toBe(500);
  });
});

describe("bodyAfterAccess", () => {
  const TEAM = "019a0000-0000-7000-8000-00000000b0a1";
  const { team } = teamsApi.updateTeam.success.example;
  const send = async (body: string, late: boolean, refused: boolean) => {
    const allow = () => {
      if (refused) throw new SessionServiceError("FORBIDDEN", "not yours");
    };
    const response = await createApiApp({
      keyStore: testKeyStore,
      identity: withTestPeople(),
      registerRoutes: (router) =>
        late
          ? serve(router, readsLate, {
              updateTeam: async ({ readBody }) => {
                allow();
                const { name } = await readBody();
                return { team: { ...team, name }, receipt_id: null };
              },
            })
          : serve(
              router,
              { updateTeam: teamsApi.updateTeam },
              {
                updateTeam: async ({ body }) => {
                  allow();
                  return {
                    team: { ...team, name: body.name },
                    receipt_id: null,
                  };
                },
              },
            ),
    }).request(`/v1/teams/${TEAM}`, {
      method: "PATCH",
      headers: signedIn(crypto.randomUUID(), {
        "Content-Type": "application/json",
      }),
      body,
    });
    const answer = (await response.json()) as {
      error?: { request_id?: string };
    };
    delete answer.error?.request_id;
    return { status: response.status, answer };
  };

  test("refuses the caller before it reads a wrong body", async () => {
    expect((await send("{}", true, true)).status).toBe(403);
    expect((await send("{}", true, false)).status).toBe(400);
  });

  test("answers a caller who may as an operation without it does", async () => {
    for (const [body, status] of [
      [JSON.stringify({ name: "leads" }), 200],
      ["{", 400],
      [JSON.stringify({ name: 1 }), 400],
      [JSON.stringify({ name: "leads", other: 1 }), 400],
      [JSON.stringify({ name: "x".repeat(REQUEST_BODY_MAX_BYTES) }), 413],
    ] as const) {
      const answer = await send(body, true, false);
      expect(answer.status).toBe(status);
      expect(answer).toEqual(await send(body, false, false));
    }
  });
});
