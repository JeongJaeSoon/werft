import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  API_ERROR_CODE_VALUES,
  SESSION_SCOPE_VALUES,
  scopesForRole,
} from "@werft-ai/contracts";
import { z } from "zod";
import {
  API_REFERENCE_OUTPUT_PATH,
  renderApiReferenceDocument,
  renderScalarAsset,
  SCALAR_ASSET_OUTPUT_PATH,
} from "../../scripts/generate-api-reference.ts";
import {
  RESPONSE_SCHEMAS_OUTPUT_PATH,
  renderResponseSchemas,
} from "../../scripts/generate-openapi.ts";
import { componentOf, named, schemaOf } from "./definitions/define.ts";
import { OPENAPI_TAGS } from "./definitions/tags.ts";
import {
  API_ROUTE_DECLARATIONS,
  type ApiOperationId,
  buildOpenApiDocument,
  type RouteDeclaration,
  renderOpenApiDocument,
} from "./openapi.ts";

// Public /v1 operations whose declaration still lacks a description, a
// request example (when it takes a body), or a success example and
// description. The list is meant to empty; an entry that is already complete
// fails the test below, so the list only shrinks.
const UNDOCUMENTED_OPERATIONS = new Set<ApiOperationId>([
  "getSessionShare",
  "setSessionShare",
  "auditReadSession",
  "auditReadSessionToolCalls",
  "listAdminSessions",
  "adminTerminateSession",
  "adminDecideSessionRecovery",
  "acceptInvite",
  "activateAgent",
  "createAgent",
  "saveAgentSettings",
  "createApiKey",
  "createInvite",
  "disableMember",
  "disableUser",
  "enableMember",
  "enableUser",
  "getAgent",
  "issuePasswordReset",
  "listAssignedAgents",
  "listAgentIdentities",
  "listApiKeys",
  "listMemberApiKeys",
  "revokeMemberApiKey",
  "listInvites",
  "listLinkedAccounts",
  "listLoginMethods",
  "listMembers",
  "listSlackBindings",
  "listDepartedRequesterSessions",
  "putSlackBinding",
  "patchSlackBinding",
  "approveSlackBinding",
  "rejectSlackBinding",
  "resetPassword",
  "revokeAgentIdentity",
  "revokeApiKey",
  "revokeInvite",
  "setAuditRetention",
  "setWebFetchPreflight",
  "slackLinkCallback",
  "startSlackLink",
  "unlinkAccount",
  "updateAgent",
  "updateMember",
]);

const ROUTES: readonly RouteDeclaration[] = API_ROUTE_DECLARATIONS;

// Cookie-only operations no console screen calls yet.
const SCREEN_PENDING_AUTH =
  "console screen in preparation; until then call it from the sign-in session of a person with the owner right it needs (an exception); not for external callers";
const SCREEN_PENDING_OPERATIONS = ROUTES.filter((r) => r.screenPending)
  .map((r) => `${r.method} ${r.path}`)
  .sort();

type Operation = {
  description: string;
  tags?: string[];
  security: Array<Record<string, string[]>>;
  "x-scope"?: string;
  parameters: Array<{
    name: string;
    in: string;
    required: boolean;
    description?: string;
  }>;
  responses: Record<
    string,
    { description?: string; $ref?: string; headers?: Record<string, unknown> }
  >;
};

function operations(): Array<[string, Operation]> {
  return Object.entries(buildOpenApiDocument().paths).flatMap(
    ([path, methods]) =>
      Object.entries(methods).map(([method, raw]): [string, Operation] => [
        `${method} ${path}`,
        raw as Operation,
      ]),
  );
}

function operation(method: string, path: string): Operation {
  const found = operations().find(([key]) => key === `${method} ${path}`);
  if (!found) throw new Error(`No ${method} ${path}`);
  return found[1];
}

describe("OpenAPI document", () => {
  test("keeps OpenAPIHono route metadata in a Bun production bundle", async () => {
    const outdir = await mkdtemp(join(tmpdir(), "openapi-bundle-"));
    try {
      // A child `bun build`, as the image smoke runs it, not an in-process
      // Bun.build. Under `bun test <relative path>` from the repo root (Bun
      // 1.3.14), an in-process build could not resolve the existing
      // scheduler/ and sessions/ files of @werft-ai/platform, unless an
      // earlier test file in the process had imported that package; with an
      // absolute path or another cwd it passed. One runtime resolve into
      // such a directory fixed the build for that directory alone, which
      // points at a stale directory listing the test run shares with the
      // bundler and only the runtime loader rereads.
      const build = Bun.spawnSync(
        [
          process.execPath,
          "build",
          join(import.meta.dir, "app.ts"),
          `--outdir=${outdir}`,
          "--target=bun",
          "--format=esm",
          "--minify",
          "--splitting",
          "--entry-naming=[name].[ext]",
          "--chunk-naming=[name]-[hash].[ext]",
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(build.stderr.toString()).not.toContain("error:");
      expect(build.exitCode).toBe(0);
      const entry = join(outdir, "app.js");
      const bundled = (await import(
        `${pathToFileURL(entry).href}?${crypto.randomUUID()}`
      )) as typeof import("./app.ts");
      const app = bundled.createApiApp({
        registerRoutes(router) {
          bundled.apiRoute(router, "getInstallationLimits", () =>
            Promise.resolve(new Response()),
          );
        },
      });
      const document = app.getOpenAPI31Document({
        openapi: "3.1.0",
        info: { title: "test", version: "test" },
      });
      expect(Object.keys(document.paths ?? {}).sort()).toEqual(
        ["/healthz", "/readyz", "/v1", "/v1/limits", "/v1/openapi.json"].sort(),
      );
    } finally {
      await rm(outdir, { recursive: true, force: true });
    }
  });

  test("commits a read-only Scalar reference that reads the specification beside it", () => {
    expect(readFileSync(API_REFERENCE_OUTPUT_PATH, "utf8")).toBe(
      renderApiReferenceDocument(),
    );
    expect(readFileSync(SCALAR_ASSET_OUTPUT_PATH, "utf8")).toBe(
      renderScalarAsset(),
    );
    const html = renderApiReferenceDocument();
    const scalarAsset = renderScalarAsset();
    expect(html).toContain('src="./scalar.js"');
    expect(html).toContain('data-url="./openapi.json"');
    // The specification lives in docs/openapi.json alone.
    expect(html).not.toContain("getOpenApiDocument");
    expect(html).toContain("&quot;disabled&quot;:true");
    expect(html).toContain("&quot;hideClientButton&quot;:true");
    expect(html).toContain("&quot;hideTestRequestButton&quot;:true");
    expect(html).toContain("&quot;showDeveloperTools&quot;:&quot;never&quot;");
    expect(html).toContain("&quot;showToolbar&quot;:&quot;never&quot;");
    expect(html).toContain("&quot;telemetry&quot;:false");
    expect(html).toContain("&quot;withDefaultFonts&quot;:false");
    expect(html).not.toMatch(/(?:src|href)="https?:\/\//);
    expect(html).not.toContain("Authorization");
    expect(scalarAsset).toContain("meta[property=csp-nonce]");
    expect(scalarAsset).not.toContain("./chunks/");
  });

  test("the core response table refuses an answer that is no contracts export", () => {
    const [route] = API_ROUTE_DECLARATIONS;
    if (!route) throw new Error("no operations");
    expect(() =>
      renderResponseSchemas([
        {
          ...route,
          operationId: "getHealth",
          success: {
            status: 200,
            schema: named("FakeResponse", z.object({})),
          },
        },
      ]),
    ).toThrow("FakeResponse is no export of @werft-ai/contracts or ");
  });

  test("the core response table holds every 2xx JSON operation of the document, each as its component's schema", async () => {
    type Body = { content?: Record<string, { schema?: { $ref?: string } }> };
    const components = new Map(
      API_ROUTE_DECLARATIONS.flatMap(({ success }) =>
        "schema" in success
          ? [[componentOf(success.schema), schemaOf(success.schema)] as const]
          : [],
      ),
    );
    const table = (
      (await import(RESPONSE_SCHEMAS_OUTPUT_PATH)) as {
        responseSchemas: Record<string, unknown>;
      }
    ).responseSchemas;
    const expected = new Map<string, unknown>();
    for (const [key, { responses }] of operations()) {
      const [method, path] = key.split(" ");
      const operation = `${method?.toUpperCase()} ${path}`;
      if (operation === "GET /v1/openapi.json") continue;
      const success = Object.entries(responses).find(([status]) =>
        status.startsWith("2"),
      )?.[1] as Body | undefined;
      const schema = success?.content?.["application/json"]?.schema;
      if (!schema) continue;
      expect(schema.$ref, `${operation} answers with an inline schema`).toMatch(
        /^#\/components\/schemas\//,
      );
      expected.set(
        operation,
        components.get(
          (schema.$ref ?? "").replace("#/components/schemas/", ""),
        ),
      );
    }
    expect(Object.keys(table).sort()).toEqual([...expected.keys()].sort());
    for (const [operation, schema] of expected) {
      expect(table[operation], operation).toBe(schema);
    }
  });

  test("groups every operation under exactly one declared tag", () => {
    const document = buildOpenApiDocument();
    expect(document.tags).toEqual(OPENAPI_TAGS);
    const declared = new Set<string>(document.tags.map((tag) => tag.name));
    const used = new Set<string>();

    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, raw] of Object.entries(operations)) {
        const { tags } = raw as { tags?: string[] };
        expect(tags, `${method} ${path}`).toHaveLength(1);
        expect(declared.has(tags?.[0] ?? ""), `${method} ${path}`).toBe(true);
        if (tags?.[0]) used.add(tags[0]);
      }
    }

    expect([...used].sort()).toEqual([...declared].sort());
  });

  test("puts every declared tag in exactly one tag group", () => {
    const document = buildOpenApiDocument();
    expect(document["x-tagGroups"]).toEqual([
      { name: "Getting started", tags: ["Auth", "API keys"] },
      { name: "Agents", tags: ["Agents", "Slack callbacks"] },
      {
        name: "Sessions",
        tags: [
          "Sessions",
          "Messages & turns",
          "Events",
          "Pending requests",
          "Notices",
          "Session control",
          "Pushes & pull requests",
          "GitHub work",
        ],
      },
      {
        name: "Workspace management",
        tags: [
          "Members",
          "Teams",
          "Linked accounts",
          "Workspace settings",
          "GitHub callbacks",
          "Audit log",
          "Achievements",
        ],
      },
      { name: "Administration", tags: ["Owner", "Recovery"] },
      {
        name: "Operations",
        tags: ["Installation settings", "Health", "Limits & receipts"],
      },
    ]);
    const grouped = document["x-tagGroups"].flatMap((group) => group.tags);
    expect([...grouped].sort()).toEqual(
      OPENAPI_TAGS.map((tag) => tag.name).sort(),
    );
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  test("files each operation under the tag of its audience", () => {
    const tagOf = (method: string, path: string) =>
      operation(method, path).tags?.[0];
    expect(tagOf("get", "/v1/connections")).toBe("Agents");
    for (const [method, path] of [
      ["get", "/v1/workspace/sessions"],
      ["post", "/v1/workspace/sessions/{id}/terminate"],
      ["post", "/v1/workspace/sessions/{id}/recovery-decisions"],
      ["post", "/v1/workspace/sessions/{id}/execution-revocation"],
      ["post", "/v1/workspace/sessions/{id}/execution-restore"],
      ["get", "/v1/workspace/session-cleanups"],
      ["post", "/v1/workspace/session-cleanups/{session_id}/restore"],
      ["post", "/v1/sessions/{id}/audit-read"],
      ["post", "/v1/sessions/{id}/turns/{turn_id}/audit-tool-calls"],
      ["get", "/v1/workspace/frozen-sessions"],
      ["post", "/v1/workspace/sessions/{id}/pull-requests/close"],
    ] as const) {
      expect(tagOf(method, path), `${method} ${path}`).toBe("Owner");
    }
    expect(
      tagOf("post", "/v1/workspaces/{id}/members/{userId}/password-reset"),
    ).toBe("Members");
    expect(tagOf("post", "/v1/invites/accept")).toBe("Auth");
    const document = buildOpenApiDocument();
    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, raw] of Object.entries(operations)) {
        const tag = (raw as { tags?: string[] }).tags?.[0];
        if (
          path.startsWith("/v1/installation/settings/") ||
          path === "/v1/installation-config" ||
          path.startsWith("/v1/lost-checkpoint-notices") ||
          path === "/v1/installation-status" ||
          path === "/v1/slack-settings" ||
          path.startsWith("/v1/github-webhook-settings")
        ) {
          expect(tag, `${method} ${path}`).toBe("Installation settings");
        } else if (/^\/v1\/slack\/(events|interactions)\//.test(path)) {
          expect(tag, `${method} ${path}`).toBe("Slack callbacks");
        } else if (
          /^\/v1\/achievement-(categories|types|rules)\b/.test(path) ||
          path.endsWith("/achievement-judge")
        ) {
          expect(tag, `${method} ${path}`).toBe("Achievements");
        }
      }
    }
  });

  test("the introduction names every operation that takes no credential", () => {
    const document = buildOpenApiDocument();
    const sentence =
      /These take no credential:[^\n]*/.exec(
        document.info.description ?? "",
      )?.[0] ?? "";
    const named = new Set(
      [...sentence.matchAll(/`(\/[^`\s]*)`/g)].map((match) => match[1]),
    );
    const open = Object.entries(document.paths).flatMap(([path, operations]) =>
      Object.values(operations).some(
        (raw) => (raw as { security?: unknown[] }).security?.length === 0,
      )
        ? [path]
        : [],
    );
    expect(open.length).toBeGreaterThan(0);
    expect([...named].sort()).toEqual([...open].sort());
  });

  const SETS_SESSION_COOKIE = new Set([
    "/v1/auth/login",
    "/v1/auth/providers/{id}/start",
    "/v1/auth/providers/{id}/invite/start",
    "/v1/auth/oidc/callback",
    "/v1/invites/accept",
  ]);
  test("every cookie-authenticated mutation documents the CSRF header and 403", () => {
    const document = buildOpenApiDocument();
    const checked: string[] = [];
    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, raw] of Object.entries(operations)) {
        const operation = raw as {
          security: Array<Record<string, string[]>>;
          parameters: Array<{ name: string; in: string; required: boolean }>;
          responses: Record<string, unknown>;
        };
        const cookie = operation.security.some((s) => "cookieSession" in s);
        const header = operation.parameters.find(
          (p) => p.in === "header" && p.name === "X-Requested-With",
        );
        if (SETS_SESSION_COOKIE.has(path)) {
          // These set a cookie, so every caller sends the header.
          expect(header?.required, path).toBe(true);
          expect(operation.responses, path).toHaveProperty("403");
        } else if (method !== "get" && cookie) {
          checked.push(`${method} ${path}`);
          expect(header?.required, path).toBe(false);
          expect(operation.responses, path).toHaveProperty("403");
        } else {
          expect(header, `${method} ${path}`).toBeUndefined();
        }
      }
    }
    expect(checked).toContain("post /v1/sessions");
    expect(checked).toContain("post /v1/auth/logout");
    expect(checked).toContain("patch /v1/agents/{id}");
    expect(checked).toContain("patch /v1/members/{user_id}");
    expect(checked).toContain("delete /v1/invites/{id}");
    expect(checked).not.toContain("post /v1/auth/login");
  });

  test("refers to its schemas as $ref components", () => {
    const document = buildOpenApiDocument();
    const rendered = renderOpenApiDocument();
    for (const name of [
      "ApiErrorResponse",
      "SessionDetail",
      "SessionDurability",
      "SseEvent",
      "Receipt",
      "PostSessionAnswerRequest",
    ]) {
      expect(rendered).toContain(`"#/components/schemas/${name}"`);
    }
    expect(rendered).not.toContain('"$schema"');
    expect(JSON.stringify(document.paths["/v1/sessions"]?.post)).toContain(
      "Idempotency-Key",
    );
    expect(
      JSON.stringify(document.paths["/v1/sessions/{id}/events"]?.get),
    ).toContain("text/event-stream");
  });

  test("every operation declares the shared 500 response", () => {
    const document = buildOpenApiDocument();
    expect(document.components.responses.InternalError).toBeDefined();
    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, raw] of Object.entries(operations)) {
        const { responses } = raw as { responses: Record<string, unknown> };
        expect(responses["500"], `${method} ${path}`).toEqual({
          $ref: "#/components/responses/InternalError",
        });
      }
    }
  });

  test("documents the shared session filters and routine provenance", () => {
    const document = buildOpenApiDocument();
    for (const path of ["/v1/sessions", "/v1/sessions/counts"]) {
      const parameters = (
        document.paths[path]?.get as { parameters: unknown[] }
      ).parameters;
      for (const name of ["status", "admission_state"]) {
        expect(parameters).toContainEqual(
          expect.objectContaining({
            name,
            in: "query",
            schema: expect.objectContaining({
              type: "string",
              pattern: expect.any(String),
            }),
          }),
        );
      }
    }
    expect(document.components.schemas.SessionSummary).toHaveProperty(
      "properties.routine_source",
    );
    expect(document.components.schemas.SessionDetail).toHaveProperty(
      "properties.routine_source",
    );
  });

  test("narrows every operation error response to its expected codes", () => {
    const document = buildOpenApiDocument();
    const known = new Set<string>(API_ERROR_CODE_VALUES);
    for (const [path, operations] of Object.entries(document.paths)) {
      for (const [method, raw] of Object.entries(operations)) {
        const { responses } = raw as {
          responses: Record<
            string,
            {
              $ref?: string;
              content?: {
                "application/json"?: {
                  schema?: {
                    allOf?: Array<{
                      properties?: {
                        error?: {
                          properties?: { code?: { enum?: string[] } };
                        };
                      };
                    }>;
                  };
                };
              };
            }
          >;
        };
        for (const [status, response] of Object.entries(responses)) {
          if (Number(status) < 400 || status === "500") continue;
          const codes =
            response.content?.["application/json"]?.schema?.allOf?.[1]
              ?.properties?.error?.properties?.code?.enum;
          expect(codes?.length, `${method} ${path} ${status}`).toBeGreaterThan(
            0,
          );
          for (const code of codes ?? []) {
            expect(known.has(code), `${method} ${path} ${status} ${code}`).toBe(
              true,
            );
          }
        }
      }
    }
    const bootstrap = document.paths["/v1/auth/bootstrap"]?.post as
      | { responses: Record<string, unknown> }
      | undefined;
    expect(bootstrap?.responses["409"]).toEqual(
      expect.objectContaining({
        description: expect.stringMatching(
          /^- `BOOTSTRAP_DONE`: An owner already exists/,
        ),
      }),
    );
  });

  test("every error response says when each of its codes happens", () => {
    for (const [key, { responses }] of operations()) {
      for (const [status, response] of Object.entries(responses)) {
        if (Number(status) < 400 || response.$ref) continue;
        const lines = response.description?.split("\n") ?? [];
        const codes = (
          response as {
            content: {
              "application/json": {
                schema: {
                  allOf: [
                    unknown,
                    {
                      properties: {
                        error: { properties: { code: { enum: string[] } } };
                      };
                    },
                  ];
                };
              };
            };
          }
        ).content["application/json"].schema.allOf[1].properties.error
          .properties.code.enum;
        expect(lines, `${key} ${status}`).toHaveLength(codes.length);
        codes.forEach((code, index) => {
          expect(lines[index], `${key} ${status}`).toMatch(
            new RegExp(`^- \`${code}\`: \\S.{20,}`),
          );
        });
      }
    }
  });

  test("403 tells a CSRF refusal from a missing scope", () => {
    const create = operation("post", "/v1/sessions").responses["403"];
    expect(create?.description).toContain("CSRF: a cookie-authenticated");
    expect(create?.description).toContain(
      "Scope: the credential does not hold `sessions:write`",
    );
    const read = operation("get", "/v1/sessions/{id}").responses["403"];
    expect(read?.description).not.toContain("CSRF");
    expect(read?.description).toContain("`sessions:read`");
    const login = operation("post", "/v1/auth/login").responses["403"];
    expect(login?.description).toContain("every caller must send the header");
    expect(login?.description).not.toContain("Scope:");
    // A cookie-only operation answers with the credential cause, never a scope.
    const rename = operation("patch", "/v1/sessions/{id}").responses["403"];
    expect(rename?.description).toContain(
      "a signed-in web session is required (`details.reason_code` `web_session_required`)",
    );
    expect(rename?.description).not.toContain("Scope:");
  });

  test("a cookie-only operation's scope is one the member role's session holds", () => {
    // The 403 text omits the scope of a cookie-only operation on that premise.
    // Owner holds every scope, so only a narrower role can fail this.
    const memberScopes: readonly string[] = scopesForRole("member");
    for (const route of ROUTES) {
      const scope = operation(route.method, route.path)["x-scope"];
      if (scope && route.auth === "session") {
        expect(memberScopes, route.operationId).toContain(scope);
      }
    }
  });

  test("413 names the `message` limit only where the body has a `message`", () => {
    const document = buildOpenApiDocument();
    const schemas = document.components.schemas as Record<
      string,
      { properties?: Record<string, unknown> }
    >;
    const withMessage: string[] = [];
    let checked = 0;
    for (const [key, method] of Object.entries(document.paths).flatMap(
      ([path, methods]) =>
        Object.entries(methods).map(
          ([verb, raw]) =>
            [
              `${verb} ${path}`,
              raw as {
                requestBody?: {
                  content: Record<string, { schema?: { $ref?: string } }>;
                };
                responses: Record<string, { description?: string }>;
              },
            ] as const,
        ),
    )) {
      const description = method.responses["413"]?.description;
      if (description === undefined) continue;
      checked += 1;
      const ref = method.requestBody?.content["application/json"]?.schema?.$ref;
      const body = ref ? schemas[ref.replace("#/components/schemas/", "")] : {};
      const hasMessage = body?.properties?.message !== undefined;
      expect(description.includes("`message`"), key).toBe(hasMessage);
      expect(description, key).toContain("larger than 64 KiB");
      if (hasMessage) withMessage.push(key);
    }
    expect(checked).toBeGreaterThan(withMessage.length);
    expect(withMessage.sort()).toEqual([
      "post /v1/sessions",
      "post /v1/sessions/{id}/carry",
      "post /v1/sessions/{id}/continue",
      "post /v1/sessions/{id}/messages",
    ]);
  });

  test("an error's sentence names `expected_revision` and `Idempotency-Key` only to a caller who sends them", () => {
    const schemas = buildOpenApiDocument().components.schemas as Record<
      string,
      unknown
    >;
    const seen = { revision: [0, 0], key: [0, 0] };
    for (const [name, operation] of operations()) {
      const { parameters, requestBody, responses } = operation as unknown as {
        parameters?: { name?: string }[];
        requestBody?: {
          content: Record<string, { schema?: { $ref?: string } }>;
        };
        responses: Record<string, { description?: string }>;
      };
      const ref = requestBody?.content["application/json"]?.schema?.$ref;
      const body = ref ? schemas[ref.replace("#/components/schemas/", "")] : {};
      const sendsRevision = JSON.stringify(body).includes(
        '"expected_revision":',
      );
      const sendsKey =
        parameters?.some((one) => one.name === "Idempotency-Key") === true;
      const conflict = responses["409"]?.description;
      if (conflict?.includes("`REVISION_CONFLICT`")) {
        expect(
          conflict.includes("`expected_revision` is not the current"),
          name,
        ).toBe(sendsRevision);
        seen.revision[Number(sendsRevision)] += 1;
      }
      for (const status of ["408", "503"]) {
        const said = responses[status]?.description;
        if (!said?.match(/`(REQUEST_TIMEOUT|BACKEND_UNAVAILABLE)`/)) continue;
        expect(said.includes("the same `Idempotency-Key`"), name).toBe(
          sendsKey,
        );
        seen.key[Number(sendsKey)] += 1;
      }
    }
    expect(Math.min(...seen.revision, ...seen.key)).toBeGreaterThan(0);
  });

  test("404 says a missing and another owner's resource answer the same", () => {
    for (const [key, { responses }] of operations()) {
      if (!responses["404"]) continue;
      expect(responses["404"].description, key).toContain(
        "belongs to another owner. All three answer the same",
      );
    }
  });

  test("every operation states its scope and Idempotency-Key from the declaration", () => {
    for (const route of ROUTES) {
      const { description, security, parameters, ...rest } = operation(
        route.method,
        route.path,
      );
      const scope = rest["x-scope"];
      if (scope && route.auth === "session") {
        // A scope beside `auth: "session"` is the signed-in role's check.
        const cookieOnly = route.screenPending
          ? SCREEN_PENDING_AUTH
          : "console only (cookie session); not for external callers";
        expect(description, route.operationId).toContain(
          `**Auth:** ${cookieOnly}; scope \`${scope}\`.`,
        );
        expect(description, route.operationId).not.toContain(
          "(API key or cookie session)",
        );
        expect(security).toEqual([{ cookieSession: [] }]);
      } else if (scope) {
        expect(description, route.operationId).toContain(
          `**Scope:** \`${scope}\``,
        );
        expect(security).toEqual([
          { bearerApiKey: [scope] },
          { cookieSession: [scope] },
        ]);
      } else {
        expect(description, route.operationId).toContain("**Auth:**");
      }
      const key = parameters.find((p) => p.name === "Idempotency-Key");
      if (route.method !== "get") {
        expect(description, route.operationId).toContain(
          `**Idempotency-Key:** ${key ? "required" : "ignored"}.`,
        );
      } else {
        expect(description, route.operationId).not.toContain(
          "Idempotency-Key:",
        );
      }
      if (key) {
        expect(key.description, route.operationId).toContain(
          "1–255 characters",
        );
      }
    }
    expect(operation("post", "/v1/auth/logout").description).toContain(
      "**Auth:** console only (cookie session); not for external callers",
    );
    expect(
      operations()
        .filter(([, op]) => op.description.includes("screen in preparation"))
        .map(([key]) => key)
        .sort(),
    ).toEqual(SCREEN_PENDING_OPERATIONS);
    for (const key of SCREEN_PENDING_OPERATIONS) {
      const [method, path] = key.split(" ") as [string, string];
      expect(operation(method, path).description, key).toContain(
        `**Auth:** ${SCREEN_PENDING_AUTH}; `,
      );
    }
    expect(
      operation("get", "/v1/sessions/{id}/events").parameters.find(
        (p) => p.name === "Last-Event-ID",
      )?.description,
    ).toContain("Replay resumes strictly after it");
  });

  test("shared rules live in info and the security schemes", () => {
    const document = buildOpenApiDocument();
    const info = document.info.description ?? "";
    for (const text of [
      ...SESSION_SCOPE_VALUES,
      "member` all but `sessions:recover`",
      "holds exactly the scopes it was issued with",
      "Idempotency-Key",
      "ApiErrorResponse",
      "Retry-After",
      "X-Request-Id",
      "apps/control-host/src/api/definitions",
    ]) {
      expect(info).toContain(text);
    }
    expect(info).not.toContain("Generated from the Zod contracts");
    for (const scheme of Object.values(document.components.securitySchemes)) {
      expect(scheme.description.length).toBeGreaterThan(40);
    }
    for (const [key, { responses }] of operations()) {
      for (const [status, response] of Object.entries(responses)) {
        if (response.$ref) continue;
        expect(response.headers, `${key} ${status}`).toHaveProperty(
          "X-Request-Id",
        );
        const retryAfter =
          status === "429" ||
          (status === "503" && !response.description?.includes("NOT_READY"));
        expect(
          response.headers?.["Retry-After"] !== undefined,
          `${key} ${status}`,
        ).toBe(retryAfter);
      }
    }
  });

  test("every example parses with the schema it illustrates", () => {
    let parsed = 0;
    for (const route of ROUTES) {
      if (route.requestExample !== undefined) {
        if (!route.body) throw new Error(`${route.operationId} has no body`);
        schemaOf(route.body).parse(route.requestExample);
        parsed += 1;
      }
      const success = route.success;
      if ("schema" in success && success.example !== undefined) {
        schemaOf(success.schema).parse(success.example);
        parsed += 1;
      }
    }
    expect(parsed).toBeGreaterThan(0);
  });

  test("every public /v1 operation is documented, or still on the allowlist", () => {
    const complete = (route: RouteDeclaration) =>
      Boolean(route.description) &&
      (route.body === undefined || route.requestExample !== undefined) &&
      // A retired route lists no success to describe.
      Boolean(route.success.description) &&
      (!("schema" in route.success) || route.success.example !== undefined);
    const incomplete = ROUTES.filter(
      (route) => route.path.startsWith("/v1") && !complete(route),
    ).map((route) => route.operationId);
    expect(incomplete.sort()).toEqual([...UNDOCUMENTED_OPERATIONS].sort());
  });

  test("widening the receipt target keeps every alpha response valid", () => {
    const receipt = buildOpenApiDocument().components.schemas.Receipt as {
      required: string[];
      properties: {
        target_ref: { anyOf: { required: string[] }[] };
      };
    };
    // A client written against alpha still validates: the session shape is a
    // branch of the union, and the new actor field is not required.
    expect(receipt.properties.target_ref.anyOf[0]?.required).toEqual([
      "session_id",
      "turn_id",
      "request_id",
    ]);
    expect(receipt.properties.target_ref.anyOf[1]?.required).toEqual([
      "resource",
      "workspace_id",
    ]);
    expect(receipt.required).not.toContain("actor");
  });

  test("a session names its agent, with no field for its settings but a preview's; its repository_id is optional and judged by the ceiling", () => {
    const request = buildOpenApiDocument().components.schemas
      .CreateSessionRequest as {
      required: string[];
      properties: Record<string, { description?: string }>;
    };
    expect(request.properties).toHaveProperty("agent_id");
    expect(request.properties.settings_id?.description).toContain("preview");
    expect(request.properties).not.toHaveProperty("agent_release_id");
    expect(request.required).not.toContain("repository_id");
    expect(request.properties.repository_id?.description).toContain(
      "workspace ceiling",
    );
  });
});
