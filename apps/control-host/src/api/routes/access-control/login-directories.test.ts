import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { LoginDirectoryResponse } from "@werft-ai/contracts";
import { SessionServiceError } from "@werft-ai/platform";
import {
  DIRECTORY_FLOW_COOKIE_NAME,
  type LoginDirectoryAdmin,
} from "../../login-directory-admin.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerLoginDirectoryRoutes } from "./login-directories.ts";

const createApiApp = recordRouteErrors(
  "routes/access-control/login-directories.test.ts",
);

const WORKSPACE = randomUUID();
const ID = randomUUID();
const PERSON = randomUUID();
const BASE = `/v1/login-providers/${ID}/directory`;

const FOLLOWED: LoginDirectoryResponse = {
  kind: "scim",
  scim_url: `https://console.example.com/v1/scim/v2/${ID}`,
  directory: {
    state: "on",
    connected_at: "2026-12-29T09:00:00.000Z",
    account_email: null,
    heard_at: null,
    broken: null,
    to_confirm: [],
  },
  to_connect: [
    {
      user_id: PERSON,
      display_name: "Dana",
      email: "dana@example.com",
      stuck: true,
    },
  ],
};
const MADE = { ...FOLLOWED, token: "shown-once" };
const STARTED = {
  authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=s",
  cookieValue: "sealed-flow",
};
const SESSION = expect.any(String);

const request = (
  admin: Partial<LoginDirectoryAdmin>,
  { method, path, body }: Pick<Route, "method" | "path" | "body">,
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerLoginDirectoryRoutes(router, admin as LoginDirectoryAdmin),
  }).request(path, {
    method,
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

type Route = {
  method: "GET" | "POST" | "DELETE";
  path: string;
  service: keyof LoginDirectoryAdmin;
  body?: unknown;
  invalid?: unknown[];
  result?: unknown;
  status: number;
  args: unknown[];
  answer?: unknown;
  refusals: Array<[code: string, status: number]>;
};
const FORBIDDEN: [string, number] = ["FORBIDDEN", 403];
const GONE: [string, number] = ["NOT_FOUND", 404];
const CONFLICT: [string, number] = ["REVISION_CONFLICT", 409];
const BAD: [string, number] = ["BAD_REQUEST", 400];

const ROUTES: Route[] = [
  {
    method: "GET",
    path: BASE,
    service: "get",
    result: FOLLOWED,
    status: 200,
    args: [ID],
    answer: FOLLOWED,
    refusals: [FORBIDDEN, GONE],
  },
  {
    method: "POST",
    path: `${BASE}/scim-token`,
    service: "createToken",
    result: MADE,
    status: 201,
    args: [ID],
    answer: MADE,
    refusals: [BAD, FORBIDDEN, GONE, CONFLICT],
  },
  {
    method: "POST",
    path: `${BASE}/google/start`,
    service: "startGoogle",
    result: STARTED,
    status: 200,
    args: [ID, SESSION],
    answer: { authorization_url: STARTED.authorizationUrl },
    refusals: [BAD, FORBIDDEN, GONE, CONFLICT],
  },
  {
    method: "POST",
    path: `${BASE}/google/finish`,
    service: "finishGoogle",
    body: { state: "s", code: "c" },
    invalid: [{}, { state: "s" }, { state: "s", code: "" }],
    result: FOLLOWED,
    status: 200,
    args: [
      ID,
      { state: "s", code: "c", cookieValue: undefined, sessionId: SESSION },
    ],
    answer: FOLLOWED,
    refusals: [FORBIDDEN, GONE, CONFLICT],
  },
  {
    method: "POST",
    path: `${BASE}/confirm`,
    service: "confirm",
    body: { user_ids: [PERSON] },
    invalid: [{}, { user_ids: ["everyone"] }],
    result: FOLLOWED,
    status: 200,
    args: [ID, [PERSON]],
    answer: FOLLOWED,
    refusals: [FORBIDDEN, GONE, CONFLICT],
  },
  {
    method: "DELETE",
    path: BASE,
    service: "disconnect",
    status: 204,
    args: [ID],
    refusals: [FORBIDDEN, GONE],
  },
];

describe("routes that follow a sign-in provider's accounts", () => {
  for (const route of ROUTES) {
    const name = `${route.method} ${route.path.replace(ID, "{id}")}`;
    const { service } = route;

    test(`${name} hands the service what it names and answers its result`, async () => {
      const calls: unknown[][] = [];
      const response = await request(
        {
          [service]: async (_caller: unknown, ...args: unknown[]) => {
            calls.push(args);
            return route.result;
          },
        },
        route,
      );
      expect(response.status).toBe(route.status);
      expect(calls).toEqual([route.args]);
      if (route.answer !== undefined) {
        expect(await response.json()).toEqual(route.answer);
      }
    });

    test(`${name} answers what the service refuses with, and never asks it for an id or a body that is not one`, async () => {
      for (const [code, status] of route.refusals) {
        const response = await request(
          {
            [service]: async () => {
              throw new SessionServiceError(code as never, "no", undefined, {
                reason_code: "why",
              });
            },
          },
          route,
        );
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({
          error: { code, details: { reason_code: "why" } },
        });
      }
      const elsewhere = route.path.replace(ID, "not-an-id");
      expect((await request({}, { ...route, path: elsewhere })).status).toBe(
        404,
      );
      for (const body of route.invalid ?? []) {
        expect((await request({}, { ...route, body })).status).toBe(400);
      }
    });
  }

  test("the token and the start of a consent are kept by no cache, and the consent is this browser's", async () => {
    const [, token, start, finish] = ROUTES as [Route, Route, Route, Route];
    const made = await request({ createToken: async () => MADE }, token);
    expect(made.headers.get("Cache-Control")).toBe("no-store");

    const started = await request({ startGoogle: async () => STARTED }, start);
    expect(started.headers.get("Cache-Control")).toBe("no-store");
    const cookie = started.headers.get("Set-Cookie") ?? "";
    expect(cookie).toStartWith(`${DIRECTORY_FLOW_COOKIE_NAME}=sealed-flow;`);
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) {
      expect(cookie).toContain(flag);
    }

    const finished = await request(
      { finishGoogle: async () => FOLLOWED },
      finish,
    );
    expect(finished.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });
});
