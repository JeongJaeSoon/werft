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
import {
  API_REFERENCE_OUTPUT_PATH,
  generatedOutputs,
  OPENAPI_OUTPUT_PATH,
  RESPONSE_SCHEMAS_OUTPUT_PATH,
  renderApiReferenceDocument,
  renderResponseSchemas,
  renderScalarAsset,
  SCALAR_ASSET_OUTPUT_PATH,
} from "../../scripts/generate-openapi.ts";
import {
  API_ROUTE_DECLARATIONS,
  type ApiOperationId,
  buildOpenApiDocument,
  OPENAPI_COMPONENT_SCHEMAS,
  OPENAPI_TAGS,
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
  "linkAgentIdentity",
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
  "setSlackGuest",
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
const SCREEN_PENDING_OPERATIONS = [
  "get /v1/workspace/sessions",
  "get /v1/agents/{id}/caller-limits",
  "post /v1/workspace/sessions/{id}/recovery-decisions",
  "put /v1/agents/{id}/caller-limits",
  "put /v1/workspace/mcp-servers/{id}/default-install",
  "put /v1/workspace/skills/{name}/default-install",
  "put /v1/workspaces/{id}/github-apps/{role}/webhook-secret",
  "put /v1/workspaces/{id}/slack/apps/{app_id}/secrets/{purpose}",
];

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
  test("is committed and matches the generator output", () => {
    expect(readFileSync(OPENAPI_OUTPUT_PATH, "utf8")).toBe(
      renderOpenApiDocument(),
    );
  });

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

  test("the generator covers JSON, HTML, Scalar and the core response table, and --check passes on a fresh tree", () => {
    expect(generatedOutputs().map((output) => output.path)).toEqual([
      OPENAPI_OUTPUT_PATH,
      API_REFERENCE_OUTPUT_PATH,
      SCALAR_ASSET_OUTPUT_PATH,
      RESPONSE_SCHEMAS_OUTPUT_PATH,
    ]);
    const check = Bun.spawnSync(
      [process.execPath, "scripts/generate-openapi.ts", "--check"],
      { cwd: join(import.meta.dir, "../.."), stderr: "pipe", stdout: "pipe" },
    );
    expect(check.stderr.toString()).toBe("");
    expect(check.exitCode).toBe(0);
  });

  test("the core response table refuses a component that is no contracts export", () => {
    const paths = {
      "/v1/fake": {
        get: {
          responses: {
            "200": {
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/FakeResponse" },
                },
              },
            },
          },
        },
      },
    };
    expect(() =>
      renderResponseSchemas(paths, { FakeResponse: { fake: true } }),
    ).toThrow(
      "GET /v1/fake answers with component FakeResponse, which is no export of @werft-ai/contracts or @werft-ai/contracts/execution-queue",
    );
  });

  test("the core response table holds every 2xx JSON operation of the document, each as its component's schema", async () => {
    type Body = { content?: Record<string, { schema?: { $ref?: string } }> };
    const components: Record<string, unknown> = OPENAPI_COMPONENT_SCHEMAS;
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
        components[(schema.$ref ?? "").replace("#/components/schemas/", "")],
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

  test("documents every api.md endpoint with $ref components", () => {
    const document = buildOpenApiDocument();
    expect(Object.keys(document.paths).sort()).toEqual(
      [
        "/healthz",
        "/readyz",
        "/v1",
        "/v1/workspace/audit-targets",
        "/v1/workspace/conversation-hide-requests",
        "/v1/workspace/conversation-hide-requests/{id}/refuse",
        "/v1/workspace/conversation-hiding-preview",
        "/v1/workspace/frozen-sessions",
        "/v1/workspace/hidden-conversations",
        "/v1/workspace/hidden-conversations/{id}",
        "/v1/workspace/hidden-conversations/{id}/deletion",
        "/v1/workspace/hidden-conversations/{id}/restore",
        "/v1/conversations/{conversation_id}/audit-read",
        "/v1/workspaces/{id}/audit-slack-text",
        "/v1/workspace/session-cleanups",
        "/v1/workspace/session-cleanups/{session_id}/restore",
        "/v1/workspace/sessions",
        "/v1/workspace/sessions/{id}/execution-restore",
        "/v1/workspace/sessions/{id}/execution-revocation",
        "/v1/workspace/sessions/{id}/pull-requests/close",
        "/v1/workspace/sessions/{id}/recovery-decisions",
        "/v1/workspace/sessions/{id}/terminate",
        "/v1/openapi.json",
        "/v1/pending-requests",
        "/v1/console/stream",
        "/v1/conversation-hide-requests",
        "/v1/conversation-hide-requests/{id}",
        "/v1/conversation-hiding",
        "/v1/audit/actors",
        "/v1/audit/events",
        "/v1/audit/events/counts",
        "/v1/auth/bootstrap",
        "/v1/auth/login",
        "/v1/auth/login-methods",
        "/v1/auth/logout",
        "/v1/auth/me",
        "/v1/auth/me/login-methods",
        "/v1/auth/me/login-methods/{id}",
        "/v1/auth/me/login-methods/{provider_id}/link/start",
        "/v1/auth/me/login-sessions",
        "/v1/auth/me/login-sessions/revoke-others",
        "/v1/auth/me/login-sessions/{id}",
        "/v1/auth/me/reauth/start",
        "/v1/auth/me/view-marks/{view}",
        "/v1/auth/oidc/callback",
        "/v1/auth/password-reset",
        "/v1/auth/password-reset/check",
        "/v1/auth/providers/{id}/invite/start",
        "/v1/auth/providers/{id}/start",
        "/v1/auth/setup-link/check",
        "/v1/login-providers",
        "/v1/login-providers/discover",
        "/v1/login-providers/join",
        "/v1/login-providers/{id}",
        "/v1/login-providers/{id}/client-secret",
        "/v1/login-providers/{id}/directory",
        "/v1/login-providers/{id}/directory/confirm",
        "/v1/login-providers/{id}/directory/google/finish",
        "/v1/login-providers/{id}/directory/google/start",
        "/v1/login-providers/{id}/directory/scim-token",
        "/v1/login-providers/{id}/disable",
        "/v1/login-providers/{id}/enable",
        "/v1/login-providers/{id}/refresh-discovery",
        "/v1/login-providers/{id}/test/start",
        "/v1/login-settings",
        "/v1/credential-lifetimes",
        "/v1/credential-lifetimes/existing-keys",
        "/v1/credential-lifetimes/existing-keys/apply",
        "/v1/connections",
        "/v1/execution-queue",
        "/v1/files",
        "/v1/github/webhook",
        "/v1/installation/settings/connections",
        "/v1/installation/settings/connections/{id}/credential",
        "/v1/installation/settings/connections/{id}/disable",
        "/v1/installation/settings/connections/{id}/enable",
        "/v1/installation/settings/connections/{id}/impact",
        "/v1/installation/settings/connections/{id}/model-billing",
        "/v1/installation/settings/connections/{id}/models",
        "/v1/installation/settings/connections/{id}/models/discover",
        "/v1/installation/settings/connections/{id}/retry",
        "/v1/installation/settings/export",
        "/v1/installation/settings/export/counts",
        "/v1/installation/settings/import",
        "/v1/installation/settings/todo",
        "/v1/installation/settings/model-prices",
        "/v1/installation/settings/repositories/{id}/credential",
        "/v1/limits",
        "/v1/linked-accounts",
        "/v1/linked-accounts/github/callback",
        "/v1/linked-accounts/github/start",
        "/v1/linked-accounts/mcp-servers",
        "/v1/linked-accounts/mcp-servers/{id}/disconnect",
        "/v1/linked-accounts/mcp-servers/{id}/oauth/complete",
        "/v1/linked-accounts/mcp-servers/{id}/tools/refresh",
        "/v1/linked-accounts/mcp-servers/{id}/tools/turn-on",
        "/v1/linked-accounts/mcp-servers/{id}/oauth/start",
        "/v1/linked-accounts/mcp-servers/{id}/token",
        "/v1/linked-accounts/slack/callback",
        "/v1/linked-accounts/slack/start",
        "/v1/linked-accounts/{id}",
        "/v1/receipts/{id}",
        "/v1/sessions",
        "/v1/sessions/counts",
        "/v1/overview",
        "/v1/conversation-replies",
        "/v1/timeline",
        "/v1/sessions/{id}",
        "/v1/sessions/{id}/achievement-judgments",
        "/v1/sessions/{id}/achievements",
        "/v1/sessions/{id}/answers",
        "/v1/sessions/{id}/audit-read",
        "/v1/sessions/{id}/carried-turns",
        "/v1/sessions/{id}/carry",
        "/v1/sessions/{id}/checkpoints",
        "/v1/sessions/{id}/close",
        "/v1/sessions/{id}/continue",
        "/v1/sessions/{id}/conversation",
        "/v1/sessions/{id}/egress-accesses",
        "/v1/sessions/{id}/egress-denials",
        "/v1/sessions/{id}/events",
        "/v1/sessions/{id}/files/{file_id}",
        "/v1/sessions/{id}/github/attribution",
        "/v1/sessions/{id}/github/pull-requests/{number}/reviews",
        "/v1/sessions/{id}/github/refusals",
        "/v1/sessions/{id}/github/workflow-dispatches",
        "/v1/sessions/{id}/github/workflow-runs/{run_id}",
        "/v1/sessions/{id}/github/workflow-runs/{run_id}/rerun",
        "/v1/sessions/{id}/handoffs",
        "/v1/sessions/{id}/interrupt",
        "/v1/sessions/{id}/launch-records",
        "/v1/sessions/{id}/messages",
        "/v1/sessions/{id}/outcomes",
        "/v1/sessions/{id}/outputs",
        "/v1/sessions/{id}/outputs/{path}",
        "/v1/sessions/{id}/pause",
        "/v1/sessions/{id}/pending-requests",
        "/v1/sessions/{id}/pushes",
        "/v1/sessions/{id}/pushes/{push_id}/end",
        "/v1/sessions/{id}/pull-requests",
        "/v1/sessions/{id}/pull-requests/{number}",
        "/v1/sessions/{id}/pull-requests/{number}/comments",
        "/v1/sessions/{id}/rearm",
        "/v1/sessions/{id}/recovery-decisions",
        "/v1/sessions/{id}/refused-addresses",
        "/v1/sessions/{id}/restart",
        "/v1/sessions/{id}/restarts",
        "/v1/sessions/{id}/resume",
        "/v1/sessions/{id}/share",
        "/v1/sessions/{id}/share/access",
        "/v1/sessions/{id}/terminate",
        "/v1/sessions/{id}/turns",
        "/v1/sessions/{id}/turns/{turn_id}",
        "/v1/sessions/{id}/turns/{turn_id}/audit-tool-calls",
        "/v1/sessions/{id}/turns/{turn_id}/continue",
        "/v1/sessions/{id}/turns/{turn_id}/tool-calls",
        "/v1/sessions/{id}/usage",
        "/v1/workspaces/{id}",
        "/v1/workspaces/{id}/audit-retention",
        "/v1/workspaces/{id}/channel-reading",
        "/v1/workspaces/{id}/shared-channels",
        "/v1/workspaces/{id}/slack-guest",
        "/v1/workspaces/{id}/memory-ceiling",
        "/v1/workspaces/{id}/new-agent-packages",
        "/v1/workspaces/{id}/web-fetch-preflight",
        "/v1/workspaces/{id}/web-search",
        "/v1/workspaces/{id}/public-web-read",
        "/v1/workspaces/{id}/slack/app-approvals",
        "/v1/workspaces/{id}/slack/apps",
        "/v1/workspaces/{id}/github-app",
        "/v1/workspaces/{id}/github-apps",
        "/v1/workspaces/{id}/github-apps/{role}",
        "/v1/workspaces/{id}/github-apps/{role}/webhook-secret",
        "/v1/workspaces/{id}/github-apps/{connectionId}/installations/start",
        "/v1/workspaces/{id}/github-apps/installations/complete",
        "/v1/workspaces/{id}/github-apps/author/manifest",
        "/v1/workspaces/{id}/github-apps/author/manifest/complete",
        "/v1/workspaces/{id}/github-repositories",
        "/v1/workspaces/{id}/github-repositories/{repositoryId}",
        "/v1/workspaces/{id}/github-repositories/{repositoryId}/app-pins",
        "/v1/workspaces/{id}/github-repositories/{repositoryId}/app-pins/{role}",
        "/v1/workspaces/{id}/github-settings",
        "/v1/workspaces/{id}/github-settings/oauth-client-secret",
        "/v1/workspaces/{id}/github-settings/user-link-app",
        "/v1/workspaces/{id}/github-setup-skip",
        "/v1/workspaces/{id}/github-packages",
        "/v1/workspaces/{id}/github-packages/token",
        "/v1/workspaces/{id}/github-packages/allowlist",
        "/v1/workspaces/{id}/slack/config-token",
        "/v1/workspaces/{id}/slack/overdue-purges",
        "/v1/workspaces/{id}/slack/system-app",
        "/v1/workspaces/{id}/slack/system-app/install",
        "/v1/workspaces/{id}/slack/system-app/install/complete",
        "/v1/workspaces/{id}/slack/system-app/test-notice",
        "/v1/workspaces/{id}/slack/apps/{app_id}",
        "/v1/workspaces/{id}/slack/apps/{app_id}/cleanup",
        "/v1/workspaces/{id}/slack/apps/{app_id}/secrets/{purpose}",
        "/v1/workspaces/{id}/members/{userId}/password-reset",
        "/v1/workspaces/{id}/primary-owner",
        "/v1/agents/{id}/departed-requester-sessions",
        "/v1/task-proposals",
        "/v1/task-proposals/{proposal_id}/skip",
        "/v1/agents",
        "/v1/assistant",
        "/v1/assistant/routines",
        "/v1/assistant/routines/{id}",
        "/v1/assistant/routines/{id}/start",
        "/v1/assistant/routines/{id}/pause",
        "/v1/agents/counts",
        "/v1/agents/shadow-day-results",
        "/v1/agents/{id}",
        "/v1/agents/{id}/settings",
        "/v1/agents/{id}/skills",
        "/v1/agents/{id}/skills/{name}",
        "/v1/agents/{id}/slack-bindings",
        "/v1/agents/{id}/slack-bindings/{binding_id}",
        "/v1/agents/{id}/slack-bindings/{binding_id}/approve",
        "/v1/agents/{id}/slack-bindings/{binding_id}/reject",
        "/v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop",
        "/v1/agents/{id}/slack-bindings/{binding_id}/reenable",
        "/v1/agents/{id}/slack/app",
        "/v1/agents/{id}/slack/app/approval/start",
        "/v1/agents/{id}/slack/app/bots",
        "/v1/agents/{id}/slack/app/events/recheck",
        "/v1/agents/{id}/slack/app/manifest",
        "/v1/agents/{id}/slack/app/settings",
        "/v1/agents/{id}/slack/conversation",
        "/v1/agents/{id}/slack/conversation/rollout",
        "/v1/agents/{id}/slack/proactive",
        "/v1/agents/{id}/github",
        "/v1/agents/{id}/github/enabled",
        "/v1/agents/{id}/github/repositories",
        "/v1/agents/{id}/github/repository-access",
        "/v1/agents/{id}/github/settings",
        "/v1/agents/{id}/api-connections",
        "/v1/agents/{id}/api-connections/{connection_id}",
        "/v1/agents/{id}/api-connections/{connection_id}/key",
        "/v1/agents/{id}/mcp/workspace-servers",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/tools",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/token",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/start",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/complete",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/tools/refresh",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/disconnect",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/default-folder",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/folder-choices",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/folders",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/impact",
        "/v1/agents/{id}/mcp/workspace-servers/{server_id}/service-account",
        "/v1/agents/{id}/github/activity",
        "/v1/agents/{id}/slack-channels",
        "/v1/agents/{id}/slack/channels",
        "/v1/agents/{id}/slack/install/start",
        "/v1/agents/{id}/slack/judgments",
        "/v1/agents/{id}/spoke-first",
        "/v1/agents/{id}/conversation-turns",
        "/v1/agents/{id}/conversation-turns/{turn_id}",
        "/v1/agents/{id}/follow-ups",
        "/v1/agents/{id}/follow-ups/{follow_up_id}/cancel",
        "/v1/watches",
        "/v1/waits/{wait_id}/cancel",
        "/v1/waits/{wait_id}/seen",
        "/v1/session-endings/{id}/seen",
        "/v1/account-asks/{id}/answer",
        "/v1/agents/{id}/task-proposals/{proposal_id}/start",
        "/v1/agents/{id}/memory/refusals",
        "/v1/agents/{id}/memory/revisions/{document_id}/{revision}/erase",
        "/v1/agents/{id}/memory/held",
        "/v1/agents/{id}/memory/held/{document_id}/{revision}",
        "/v1/agents/{id}/memory/files",
        "/v1/agents/{id}/memory/files/delete",
        "/v1/agents/{id}/memory/files/move",
        "/v1/agents/{id}/memory/files/move-back",
        "/v1/agents/{id}/memory/files/preview",
        "/v1/agents/{id}/memory/files/{document_id}",
        "/v1/agents/{id}/memory/files/{document_id}/delete-lines",
        "/v1/agents/{id}/memory/unplaced",
        "/v1/agents/{id}/memory/unplaced/{document_id}",
        "/v1/agents/{id}/memory/index",
        "/v1/agents/{id}/memory-access",
        "/v1/agents/{id}/slack/instructions-head",
        "/v1/slack-settings",
        "/v1/slack-settings/retry",
        "/v1/github-webhook-settings",
        "/v1/github-webhook-settings/retry",
        "/v1/installation-config",
        "/v1/monitoring",
        "/v1/monitoring/test",
        "/v1/monitoring/engines/{engine}",
        "/v1/monitoring/engines/{engine}/test",
        "/v1/lost-checkpoint-notices",
        "/v1/lost-checkpoint-notices/close",
        "/v1/conversation-runtime-tokens",
        "/v1/conversation-runtime-tokens/{token_id}",
        "/v1/conversation-runtime-tokens/{token_id}/revoke",
        "/v1/installation-status",
        "/v1/slack/events/{agent_id}",
        "/v1/slack/install/complete",
        "/v1/slack/interactions/{agent_id}",
        "/v1/api-keys",
        "/v1/api-keys/{id}",
        "/v1/agents/{id}/additional-teams",
        "/v1/agents/{id}/additional-teams/{team_id}",
        "/v1/agents/{id}/manager-candidates",
        "/v1/agents/{id}/managers",
        "/v1/agents/{id}/managers/{user_id}",
        "/v1/assigned-agents",
        "/v1/agent-budget-alerts",
        "/v1/repository-docker-notices",
        "/v1/agents-without-manager",
        "/v1/agents-without-manager/{id}/assignment",
        "/v1/usable-agents",
        "/v1/teams",
        "/v1/my-teams",
        "/v1/teams/{team_id}",
        "/v1/teams/{team_id}/managing-slack-channel",
        "/v1/teams/{team_id}/member-candidates",
        "/v1/teams/{team_id}/members",
        "/v1/teams/{team_id}/members/{user_id}",
        "/v1/teams/{team_id}/slack-channels",
        "/v1/agents/{id}/activate",
        "/v1/agents/{id}/dm/settings",
        "/v1/agents/{id}/dm/task-drafts/{turn_id}/start",
        "/v1/agents/{id}/emergency-stop",
        "/v1/agents/{id}/reenable",
        "/v1/workspaces/{id}/emergency-stop",
        "/v1/workspaces/{id}/reenable",
        "/v1/agents/{id}/budget-limit",
        "/v1/agent-budgets",
        "/v1/agents/{id}/routines",
        "/v1/agents/{id}/routine-digest",
        "/v1/agents/{id}/routines/preview",
        "/v1/routine-cards",
        "/v1/routine-cards/{id}/press",
        "/v1/routines/{id}",
        "/v1/routines/{id}/pause",
        "/v1/routines/{id}/resume",
        "/v1/routines/{id}/channels",
        "/v1/routines/{id}/instructions",
        "/v1/routines/{id}/run",
        "/v1/agents/{id}/dm/messages",
        "/v1/agents/{id}/dm/messages/{message_id}/mirror",
        "/v1/agents/{id}/dm/messages/{message_id}/move",
        "/v1/agents/{id}/dm/talk",
        "/v1/agents/{id}/dm/threads",
        "/v1/agents/{id}/dm/topics",
        "/v1/agents/{id}/dm/topics/{topic_id}",
        "/v1/agents/{id}/team-talk",
        "/v1/agents/{id}/team-talk/messages",
        "/v1/agents/{id}/team-talk/task-drafts/{turn_id}/start",
        "/v1/agents/{id}/team-talk/threads",
        "/v1/agents/{id}/usage",
        "/v1/agents/{id}/web-search",
        "/v1/agents/{id}/channel-search",
        "/v1/agents/{id}/public-web-read",
        "/v1/agents/{id}/caller-limits",
        "/v1/workspace/masking-repository",
        "/v1/workspace/masking-rules",
        "/v1/workspace/masking-rules/preview",
        "/v1/workspace/masking-rules/{id}",
        "/v1/workspace/egress-destinations",
        "/v1/workspace/egress-destinations/{id}",
        "/v1/workspace/egress-ca",
        "/v1/workspace/egress-ca/rotate",
        "/v1/workspace/image-packages",
        "/v1/agents/{id}/egress-destinations",
        "/v1/workspace/egress-accesses",
        "/v1/agents/{id}/egress-accesses",
        "/v1/workspace/egress-requests",
        "/v1/agents/{id}/egress-requests",
        "/v1/workspace/egress-requests/file",
        "/v1/agents/{id}/egress-requests/file",
        "/v1/workspace/egress-log",
        "/v1/agents/{id}/egress-log",
        "/v1/workspace/egress-denials",
        "/v1/agents/{id}/egress-denials",
        "/v1/agents/{id}/egress-allow-requests",
        "/v1/workspace/egress-allow-requests",
        "/v1/workspace/egress-allow-requests/{id}/decision",
        "/v1/workspace/egress-allow-requests/return-open",
        "/v1/workspace/mcp-servers",
        "/v1/workspace/permissions",
        "/v1/workspace/permissions/preview",
        "/v1/workspace/permissions/export",
        "/v1/workspace/mcp-servers/discover",
        "/v1/workspace/mcp-servers/{id}",
        "/v1/workspace/mcp-servers/{id}/connect",
        "/v1/workspace/mcp-servers/{id}/token",
        "/v1/workspace/mcp-servers/{id}/oauth-client",
        "/v1/workspace/mcp-servers/{id}/oauth/start",
        "/v1/workspace/mcp-servers/{id}/oauth/complete",
        "/v1/workspace/mcp-servers/{id}/disconnect",
        "/v1/workspace/mcp-servers/{id}/tools",
        "/v1/workspace/mcp-servers/{id}/tools/refresh",
        "/v1/workspace/package-security/alerts",
        "/v1/workspace/package-security/alerts/{id}/resolution",
        "/v1/workspace/package-security/allowances",
        "/v1/workspace/package-security/allowances/{id}",
        "/v1/workspace/package-security/block",
        "/v1/workspace/package-security/blocks",
        "/v1/workspace/package-security/install",
        "/v1/workspace/package-security/installs",
        "/v1/workspace/package-security/update",
        "/v1/workspace/package-security/update-sessions",
        "/v1/workspace/package-security/updates",
        "/v1/workspace/mcp-servers/{id}/default-install",
        "/v1/workspace/mcp-servers/{id}/default-folder",
        "/v1/workspace/mcp-servers/{id}/folder-choices",
        "/v1/workspace/mcp-servers/{id}/folders",
        "/v1/workspace/mcp-servers/{id}/icon",
        "/v1/workspace/mcp-servers/{id}/impact",
        "/v1/workspace/mcp-servers/{id}/service-account",
        "/v1/workspace/api-connections",
        "/v1/workspace/api-connections/{id}",
        "/v1/workspace/api-connections/{id}/key",
        "/v1/workspace/mcp-servers/{id}/accepted-auth-kinds",
        "/v1/workspace/mcp-servers/{id}/connection-layers",
        "/v1/workspace/skill-repositories",
        "/v1/workspace/skill-repositories/{id}",
        "/v1/workspace/skill-repositories/{id}/access",
        "/v1/workspace/skill-repositories/{id}/check",
        "/v1/workspace/skill-repositories/{id}/ref",
        "/v1/workspace/skill-repositories/{id}/skills/{skill_id}/switch",
        "/v1/workspace/skill-repositories/{id}/usage",
        "/v1/workspace/skills",
        "/v1/workspace/skills/versions/{id}/archive",
        "/v1/workspace/skills/versions/{id}/files",
        "/v1/workspace/skills/versions/{id}/review",
        "/v1/workspace/skills/{name}/attachment",
        "/v1/workspace/skills/{name}/default-install",
        "/v1/workspace/skills/{name}/revert",
        "/v1/agents/{id}/identities",
        "/v1/agents/{id}/identities/{identity_id}",
        "/v1/agents/{id}/managing-team",
        "/v1/agents/{id}/managing-team/change",
        "/v1/agents/{id}/managing-team/review",
        "/v1/invites",
        "/v1/invites/accept",
        "/v1/invites/{id}",
        "/v1/members",
        "/v1/members/{user_id}",
        "/v1/members/{user_id}/api-keys",
        "/v1/members/{user_id}/api-keys/{key_id}/revoke",
        "/v1/members/{user_id}/permissions",
        "/v1/members/{user_id}/photo",
        "/v1/members/{user_id}/departure",
        "/v1/members/{user_id}/disable",
        "/v1/members/{user_id}/enable",
        "/v1/members/{user_id}/token-revocations/{revocation_id}/confirm",
        "/v1/members/{user_id}/unblock",
        "/v1/users/{user_id}/disable",
        "/v1/users/{user_id}/enable",
        "/v1/achievement-categories",
        "/v1/achievement-categories/{id}",
        "/v1/achievement-categories/{id}/archive",
        "/v1/achievement-types",
        "/v1/achievement-types/{id}",
        "/v1/achievement-types/{id}/archive",
        "/v1/achievements/{id}/review",
        "/v1/achievement-rules",
        "/v1/achievement-rules/{family_id}/versions",
        "/v1/achievement-rules/{family_id}/disable",
        "/v1/achievement-rules/{family_id}/enable",
        "/v1/workspaces/{id}/achievement-judge",
        "/v1/usage/summary",
        "/v1/usage/outcomes",
        "/v1/usage/people",
        "/v1/usage/seat-time",
        "/v1/usage/sessions",
        "/v1/usage/agent-costs",
        "/v1/usage/achievements",
        "/v1/usage/series",
        "/v1/usage/breakdown",
        "/v1/usage/model-calls",
        "/v1/usage/model-calls/busy",
        "/v1/usage/model-calls/connections",
        "/v1/usage/model-calls/duration",
        "/v1/usage/model-calls/file",
        "/v1/usage/model-calls/find",
        "/v1/usage/model-calls/summary",
        "/v1/usage/model-calls/{id}",
        "/v1/usage/tools",
        "/v1/usage/tools/{name}/calls",
      ].sort(),
    );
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
      ROUTES.filter((r) => r.screenPending)
        .map((r) => `${r.method} ${r.path}`)
        .sort(),
    ).toEqual([...SCREEN_PENDING_OPERATIONS].sort());
    expect(
      operations()
        .filter(([, op]) => op.description.includes("screen in preparation"))
        .map(([key]) => key)
        .sort(),
    ).toEqual([...SCREEN_PENDING_OPERATIONS].sort());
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
      "apps/control-host/src/api/openapi.ts",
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
        expect(route.body, route.operationId).toBeDefined();
        OPENAPI_COMPONENT_SCHEMAS[route.body ?? "ApiErrorResponse"].parse(
          route.requestExample,
        );
        parsed += 1;
      }
      const success = route.success;
      if ("schema" in success && success.example !== undefined) {
        OPENAPI_COMPONENT_SCHEMAS[success.schema].parse(success.example);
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
