import { afterAll, expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import {
  bodyRouteErrors,
  createApiApp,
  globalRouteErrors,
  mutationRouteErrors,
  rootRouteErrors,
} from "./app.ts";
import {
  API_ROUTE_DECLARATIONS,
  API_ROUTE_SCOPES,
  buildOpenApiDocument,
} from "./openapi.ts";
import { scopedRouteErrors } from "./scope-policy.ts";
import {
  asPerson,
  testKeyStore,
  withTestPeople,
} from "./test-support/bearer.ts";
import { servedIn, stringLiteralsIn } from "./test-support/string-literals.ts";

// Each route belongs to the test file named after the file that registers
// its handler: a handler file x.ts that names an operationId owns that route
// for x.test.ts, whose requests must produce every error status the route
// declares. The OpenAPI parity test holds the owners' union to the routes
// Hono serves, each owned once.
// Routes tested outside that pairing, by the test file that owns them.
export const ROUTE_ERROR_EXCEPTIONS: Record<string, string[]> = {
  "auth.test.ts": [
    "POST /v1/auth/bootstrap",
    "POST /v1/auth/setup-link/check",
    "POST /v1/auth/login",
    "POST /v1/auth/password-reset/check",
    "POST /v1/auth/password-reset",
    "POST /v1/auth/logout",
    "POST /v1/workspaces/{id}/members/{userId}/password-reset",
    "POST /v1/workspaces/{id}/primary-owner",
    "GET /v1/auth/me",
    "PATCH /v1/auth/me",
  ],
  "provider-login.test.ts": [
    "GET /v1/auth/login-methods",
    "POST /v1/auth/providers/{id}/start",
    "POST /v1/auth/oidc/callback",
  ],
  "login-methods.test.ts": [
    "POST /v1/auth/providers/{id}/invite/start",
    "GET /v1/auth/me/login-methods",
    "POST /v1/auth/me/login-methods/{provider_id}/link/start",
    "DELETE /v1/auth/me/login-methods/{id}",
  ],
  "reauth.test.ts": ["POST /v1/auth/me/reauth/start"],
  "probes.test.ts": ["GET /healthz", "GET /readyz"],
  "routes/sessions/settings-console.test.ts": [
    "GET /v1/installation/settings/connections",
    "POST /v1/installation/settings/connections",
    "GET /v1/installation/settings/connections/{id}/impact",
    "GET /v1/installation/settings/model-prices",
    "POST /v1/installation/settings/connections/{id}/models",
    "POST /v1/installation/settings/connections/{id}/models/discover",
    "POST /v1/installation/settings/connections/{id}/model-billing",
    "POST /v1/installation/settings/connections/{id}/credential",
    "POST /v1/installation/settings/connections/{id}/disable",
    "POST /v1/installation/settings/connections/{id}/enable",
    "POST /v1/installation/settings/connections/{id}/retry",
    "GET /v1/installation/settings/repositories",
    "POST /v1/installation/settings/repositories/{id}/credential",
  ],
  "routes/github/github-app-manifest.test.ts": [
    "POST /v1/workspaces/{id}/github-apps/author/manifest",
    "POST /v1/workspaces/{id}/github-apps/author/manifest/complete",
  ],
  "routes/extensions/mcp/agent-workspace-mcp.test.ts": [
    "GET /v1/agents/{id}/mcp/workspace-servers",
    "PUT /v1/agents/{id}/mcp/workspace-servers",
    "PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/tools",
    "PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/token",
    "PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/service-account",
    "GET /v1/agents/{id}/mcp/workspace-servers/{server_id}/default-folder",
    "PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/default-folder",
    "GET /v1/agents/{id}/mcp/workspace-servers/{server_id}/folder-choices",
    "GET /v1/agents/{id}/mcp/workspace-servers/{server_id}/folders",
    "GET /v1/agents/{id}/mcp/workspace-servers/{server_id}/impact",
    "POST /v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/start",
    "POST /v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/complete",
    "POST /v1/agents/{id}/mcp/workspace-servers/{server_id}/tools/refresh",
    "POST /v1/agents/{id}/mcp/workspace-servers/{server_id}/disconnect",
  ],
  // The handler builds these operationIds from a template.
  "routes/surface/slack-bindings.test.ts": [
    "POST /v1/agents/{id}/slack-bindings/{binding_id}/approve",
    "POST /v1/agents/{id}/slack-bindings/{binding_id}/reject",
  ],
};

const ROUTE_OF_OPERATION = new Map<string, string>(
  API_ROUTE_DECLARATIONS.map((route) => [
    route.operationId,
    `${route.method.toUpperCase()} ${route.path}`,
  ]),
);

const EXCEPTED = new Set(Object.values(ROUTE_ERROR_EXCEPTIONS).flat());

function routesNamedByHandler(testFile: string): string[] {
  const path = join(import.meta.dir, testFile.replace(/\.test\.ts$/, ".ts"));
  if (!existsSync(path)) return [];
  const routes = new Set<string>();
  // A name in a type registers nothing, so only value literals count.
  for (const text of [...stringLiteralsIn(path), ...servedIn(path)]) {
    const route = ROUTE_OF_OPERATION.get(text);
    if (route && !EXCEPTED.has(route)) routes.add(route);
  }
  return [...routes];
}

/** The routes whose error statuses `testFile` (from this directory) must produce. */
export function routeErrorTestRoutes(testFile: string): string[] {
  return [
    ...(ROUTE_ERROR_EXCEPTIONS[testFile] ?? []),
    ...routesNamedByHandler(testFile),
  ];
}

/** Every test file in this directory that owns a route, with its routes. */
export function routeErrorTests(): Record<string, string[]> {
  const owners: Record<string, string[]> = {};
  for (const file of new Glob("**/*.test.ts").scanSync(import.meta.dir)) {
    const routes = routeErrorTestRoutes(file);
    if (routes.length > 0) owners[file] = routes;
  }
  return owners;
}

// Declared for clients but produced by nothing yet: alpha never trims
// events, so no cursor expires.
const DECLARED_ONLY: Record<string, number[]> = {
  "GET /v1/sessions/{id}/events": [410],
};

const SCOPED = new Set(
  API_ROUTE_SCOPES.map((route) => `${route.method} ${route.path}`),
);

type Operation = {
  route: string;
  pattern: RegExp;
  errors: number[];
  authenticated: boolean;
};

const OPERATIONS: Operation[] = Object.entries(buildOpenApiDocument().paths)
  .flatMap(
    ([path, operations]) =>
      Object.entries(operations).map(([method, operation]) => {
        const { responses, security } = operation as {
          responses: object;
          security?: unknown[];
        };
        return {
          route: `${method.toUpperCase()} ${path}`,
          pattern: new RegExp(
            `^${method.toUpperCase()} ${path.replace(/\{\w+\}/g, "[^/]+")}$`,
          ),
          errors: Object.keys(responses)
            .map(Number)
            .filter((status) => status >= 400),
          authenticated: (security?.length ?? 0) > 0,
        };
      }),
    // `/teams/mine` also matches `/teams/{id}`: the path with fewer parameters is
    // the one that answers.
  )
  .sort((a, b) => a.route.split("{").length - b.route.split("{").length);

// What the app answers around a handler: the error hook everywhere, the
// auth middleware on authenticated routes, the body deadline and the cookie
// CSRF refusal on every other method, and the scope check.
function middlewareErrors(operation: Operation): number[] {
  const mutation =
    operation.route.includes(" /v1") && !operation.route.startsWith("GET ");
  return [
    ...globalRouteErrors,
    ...(operation.authenticated ? rootRouteErrors : []),
    ...(mutation ? bodyRouteErrors : []),
    ...(mutation && operation.authenticated ? mutationRouteErrors : []),
    ...(SCOPED.has(operation.route) ? scopedRouteErrors : []),
  ];
}

/**
 * A `createApiApp` that records the status of every error response its
 * `request` returns. After the file's tests, each route the file owns
 * (routeErrorTestRoutes) must have answered every status its OpenAPI operation
 * declares beyond what the middleware adds, and no route may have answered
 * a status its operation does not declare.
 */
export function recordRouteErrors(file: string): typeof createApiApp {
  const owned = routeErrorTestRoutes(file);
  if (owned.length === 0) throw new Error(`${file} owns no routes`);
  const seen = new Map<string, Set<number>>();
  afterAll(() => {
    const undeclared: string[] = [];
    const unproduced: string[] = [];
    for (const operation of OPERATIONS) {
      const observed = seen.get(operation.route) ?? new Set();
      for (const status of observed) {
        if (!operation.errors.includes(status)) {
          undeclared.push(`${operation.route} ${status}`);
        }
      }
      if (!owned.includes(operation.route)) continue;
      const exempt = new Set([
        ...middlewareErrors(operation),
        ...(DECLARED_ONLY[operation.route] ?? []),
      ]);
      for (const status of operation.errors) {
        if (!exempt.has(status) && !observed.has(status)) {
          unproduced.push(`${operation.route} ${status}`);
        }
      }
    }
    expect(undeclared, "answered but not declared in OpenAPI").toEqual([]);
    expect(unproduced, `declared but no test in ${file} produced it`).toEqual(
      [],
    );
  });
  return (options) => {
    const app = createApiApp({
      keyStore: testKeyStore,
      hiddenAgentRefs: async () => ({
        agentIds: new Set(),
        releaseIds: new Set(),
      }),
      ...options,
      identity: withTestPeople(options?.identity),
    });
    const request = app.request.bind(app);
    app.request = async (input, init, ...rest) => {
      const [sent, sentInit] = asPerson(input, init);
      const response = await request(sent, sentInit, ...rest);
      if (response.status >= 400) {
        const method = (
          init?.method ?? (input instanceof Request ? input.method : "GET")
        ).toUpperCase();
        const url = input instanceof Request ? input.url : String(input);
        // Hono serves HEAD with the GET handler and ignores a trailing slash.
        const path = new URL(url, "http://localhost").pathname.replace(
          /(.)\/$/,
          "$1",
        );
        const target = `${method === "HEAD" ? "GET" : method} ${path}`;
        const operation = OPERATIONS.find((candidate) =>
          candidate.pattern.test(target),
        );
        if (operation) {
          const statuses = seen.get(operation.route) ?? new Set();
          statuses.add(response.status);
          seen.set(operation.route, statuses);
        }
      }
      return response;
    };
    return app;
  };
}
