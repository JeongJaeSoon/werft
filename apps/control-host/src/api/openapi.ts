import { createRoute, OpenAPIHono, type RouteConfig } from "@hono/zod-openapi";
import {
  type ApiErrorCode,
  type SessionScope,
  TIME_ZONE_HEADER,
  UPLOAD_NAME_HEADER,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import { z } from "zod";
import { NESTED_COMPONENTS } from "./definitions/components.ts";
import {
  type ApiDefinition,
  type ApiSchema,
  componentOf,
  schemaOf,
} from "./definitions/define.ts";
import { API } from "./definitions/index.ts";
import {
  PATH_PARAMETER_DESCRIPTIONS,
  QUERY_PARAMETER_DESCRIPTIONS,
} from "./definitions/parameters.ts";
import { OPENAPI_VERSION } from "./definitions/shared.ts";
import { OPENAPI_TAG_GROUPS, OPENAPI_TAGS } from "./definitions/tags.ts";
import {
  API_INFO_DESCRIPTION,
  accessNote,
  type ErrorContext,
  errorResponseDescription,
  IDEMPOTENCY_KEY_DESCRIPTION,
  LAST_EVENT_ID_DESCRIPTION,
  RESPONSE_HEADERS,
  SECURITY_SCHEME_DESCRIPTIONS,
} from "./openapi-docs.ts";

export type ApiOperationId = keyof typeof API;

export type RouteDeclaration = ApiDefinition & { operationId: ApiOperationId };

export const API_ROUTE_DECLARATIONS: readonly RouteDeclaration[] =
  Object.entries<ApiDefinition>(API).map(([operationId, definition]) => ({
    ...definition,
    operationId: operationId as ApiOperationId,
  }));

type Components = Record<string, z.ZodType>;

function addComponent(components: Components, schema: ApiSchema) {
  const name = componentOf(schema);
  const found = schemaOf(schema);
  if (components[name] !== undefined && components[name] !== found)
    throw new Error(`Two schemas are named ${name}: name one with named()`);
  components[name] = found;
}

// Request schemas are rendered as input (defaults optional); responses as output.
const requestComponents: Components = {};
const responseComponents: Components = {};
for (const schema of NESTED_COMPONENTS)
  addComponent(responseComponents, schema);
for (const { query, body, success } of API_ROUTE_DECLARATIONS) {
  if (query) addComponent(requestComponents, query);
  if (body) addComponent(requestComponents, body);
  if ("schema" in success) {
    addComponent(responseComponents, success.schema);
    if (success.ndjson) addComponent(responseComponents, success.ndjson);
  }
}

const COMMON_ERROR_CODES: Partial<Record<number, readonly ApiErrorCode[]>> = {
  400: ["BAD_REQUEST"],
  401: ["UNAUTHORIZED"],
  403: ["FORBIDDEN"],
  404: ["NOT_FOUND"],
  408: ["REQUEST_TIMEOUT"],
  410: ["CURSOR_EXPIRED"],
  413: ["PAYLOAD_TOO_LARGE"],
  422: ["UNSUPPORTED_CAPABILITY"],
  429: ["RATE_LIMITED"],
  500: ["INTERNAL_ERROR"],
  503: ["BACKEND_UNAVAILABLE"],
};

/**
 * The session scope each operation demands, as the API enforces it before
 * reading a body or a resource. Routes without a scope are the
 * probes, the public auth routes and cookie-only logout.
 */
export const DOCUMENTED_ROUTE_SCOPES: ReadonlyArray<{
  method: Uppercase<RouteDeclaration["method"]>;
  path: string;
  scope: SessionScope;
  checkedBy: "api" | "service";
}> = API_ROUTE_DECLARATIONS.flatMap((route) => {
  const scope = scopeOf(route);
  return scope
    ? [
        {
          method: route.method.toUpperCase() as Uppercase<
            RouteDeclaration["method"]
          >,
          path: route.path,
          scope,
          checkedBy: route.scopeCheckedBy ?? "api",
        },
      ]
    : [];
});

export const API_ROUTE_SCOPES = DOCUMENTED_ROUTE_SCOPES.filter(
  (route) => route.checkedBy === "api",
).map(({ method, path, scope }) => ({ method, path, scope }));

type JsonSchema = Record<string, unknown>;

function scopeOf(route: RouteDeclaration): SessionScope | undefined {
  return route.scope ? `sessions:${route.scope}` : undefined;
}

function securityFor(route: RouteDeclaration): Array<Record<string, string[]>> {
  if (route.auth === "public") return [];
  if (route.auth === "session") return [{ cookieSession: [] }];
  const scope = scopeOf(route);
  return scope ? [{ bearerApiKey: [scope] }, { cookieSession: [scope] }] : [];
}

function takesIdempotencyKey(route: RouteDeclaration): boolean {
  return route.method !== "get" && route.idempotent !== false;
}

function errorContext(route: RouteDeclaration): ErrorContext {
  return {
    scope: scopeOf(route),
    scopeCheckedBy: route.scopeCheckedBy ?? "api",
    auth: route.auth ?? "any",
    screenPending: route.screenPending === true,
    csrf:
      route.csrf === "always"
        ? "always"
        : takesCookieMutation(route)
          ? "cookie"
          : "none",
    idempotencyKey: takesIdempotencyKey(route),
    lastEventId: route.lastEventId === true,
    body: route.body !== undefined,
    message: bodyTakes(route, "message"),
    expectedRevision: bodyTakes(route, "expected_revision"),
    query: route.query !== undefined,
  };
}

function bodyTakes({ body }: RouteDeclaration, field: string): boolean {
  const takes = (schema: unknown): boolean =>
    schema instanceof z.ZodObject
      ? field in schema.shape
      : schema instanceof z.ZodUnion && schema.options.some(takes);
  return body !== undefined && takes(schemaOf(body));
}

// The /v1 middleware refuses a cookie-authenticated mutation without the
// CSRF header (403), so every such operation documents both; bearer calls
// never send it, hence `required: false`.
function takesCookieMutation(route: RouteDeclaration): boolean {
  return (
    route.method !== "get" &&
    securityFor(route).some((scheme) => "cookieSession" in scheme)
  );
}

function ref(component: string) {
  return { $ref: `#/components/schemas/${component}` };
}

function jsonContent(schema: ApiSchema, example?: unknown) {
  return {
    "application/json": {
      schema: ref(componentOf(schema)),
      ...(example === undefined ? {} : { example }),
    },
  };
}

function errorCodesFor(
  route: RouteDeclaration,
  status: number,
): readonly ApiErrorCode[] {
  const codes = route.errorCodes?.[status] ?? COMMON_ERROR_CODES[status];
  if (!codes || codes.length === 0) {
    throw new Error(
      `No ApiErrorResponse.code values registered for ${route.method.toUpperCase()} ${route.path} ${status}`,
    );
  }
  return codes;
}

// Retry-After rides on every 429 and on a storage 503 (app.ts), not on the
// readiness probe's NOT_READY.
function responseHeaders(retryAfter = false) {
  return {
    "X-Request-Id": { $ref: "#/components/headers/RequestId" },
    ...(retryAfter
      ? { "Retry-After": { $ref: "#/components/headers/RetryAfter" } }
      : {}),
  };
}

function errorContent(codes: readonly ApiErrorCode[]) {
  return {
    "application/json": {
      schema: {
        allOf: [
          ref("ApiErrorResponse"),
          {
            type: "object",
            properties: {
              error: {
                type: "object",
                properties: {
                  code: { type: "string", enum: codes },
                },
              },
            },
          },
        ],
      },
    },
  };
}

function pathParameterDescription(route: RouteDeclaration, name: string) {
  const segments = route.path.split("/");
  const before = segments[segments.indexOf(`{${name}}`) - 1];
  return (
    route.parameters?.[name] ??
    PATH_PARAMETER_DESCRIPTIONS[`${before}/{${name}}`]
  );
}

function queryParameters(route: RouteDeclaration, query: ApiSchema) {
  const schema = schemas[componentOf(query)] as JsonSchema;
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set((schema.required ?? []) as string[]);
  return Object.entries(properties).map(([name, property]) => {
    const description =
      property.description === undefined
        ? (route.parameters?.[name] ?? QUERY_PARAMETER_DESCRIPTIONS[name])
        : undefined;
    return {
      name,
      in: "query",
      required: required.has(name),
      ...(description === undefined ? {} : { description }),
      schema: property,
    };
  });
}

function pathParameters(route: RouteDeclaration) {
  const names = [...route.path.matchAll(/\{(\w+)\}/g)].map(
    ([, name = ""]) => name,
  );
  if (names.length === 0) return [];
  const properties = (route.params &&
    (z.toJSONSchema(route.params, { io: "input" }) as JsonSchema).properties) as
    | Record<string, JsonSchema>
    | undefined;
  return names.map((name) => {
    const property = properties?.[name];
    if (!property)
      throw new Error(`${route.operationId}: params has no ${name}`);
    const description =
      property.description === undefined
        ? pathParameterDescription(route, name)
        : undefined;
    return {
      name,
      in: "path",
      required: true,
      ...(description === undefined ? {} : { description }),
      schema: property,
    };
  });
}

function buildSchemas(): Record<string, JsonSchema> {
  const schemas: Record<string, JsonSchema> = {};
  for (const [io, components] of [
    ["input", requestComponents],
    ["output", responseComponents],
  ] as const) {
    const registry = z.registry<{ id: string }>();
    for (const [id, schema] of Object.entries(components)) {
      registry.add(schema, { id });
    }
    const generated = z.toJSONSchema(registry, {
      io,
      uri: (id) => `#/components/schemas/${id}`,
      unrepresentable: "throw",
    }).schemas as Record<string, JsonSchema>;
    for (const [id, generatedSchema] of Object.entries(generated)) {
      const { $schema: _schema, $id: _id, ...schema } = generatedSchema;
      if (id in schemas && !Bun.deepEquals(schemas[id], schema))
        throw new Error(
          `${id} reads differently when sent and when answered: name one with named()`,
        );
      schemas[id] = schema;
    }
  }
  return schemas;
}

const schemas = buildSchemas();

export type ApiRouteConfig = RouteConfig & {
  path: string;
  getRoutingPath(): string;
};

function createApiRouteConfig(route: RouteDeclaration): ApiRouteConfig {
  const parameters: unknown[] = pathParameters(route);
  if (route.query) parameters.push(...queryParameters(route, route.query));
  if (takesIdempotencyKey(route)) {
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      required: true,
      description: IDEMPOTENCY_KEY_DESCRIPTION,
      schema: { type: "string", minLength: 1, maxLength: 255 },
    });
  }
  if (route.ifMatch !== undefined) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: true,
      description: `The \`${route.ifMatch}\` last read, as a number (an entity tag's quotes are allowed). A different one answers \`412 VERSION_MISMATCH\`; none answers \`428 PRECONDITION_REQUIRED\`.`,
      schema: { type: "string", minLength: 1 },
    });
  }
  if (route.ifMatchSent !== undefined) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: false,
      description: route.ifMatchSent,
      schema: { type: "string", minLength: 1 },
    });
  }
  if (route.upload) {
    parameters.push({
      name: UPLOAD_NAME_HEADER,
      in: "header",
      required: true,
      description:
        "The file's name, percent-encoded as UTF-8 (`encodeURIComponent`).",
      schema: { type: "string", minLength: 1 },
    });
  }
  if (route.timeZone) {
    parameters.push({
      name: TIME_ZONE_HEADER,
      in: "header",
      required: false,
      description:
        typeof route.timeZone === "string"
          ? route.timeZone
          : 'The IANA name of the time zone the sender is in, such as `Asia/Seoul`; the console sends the browser\'s. "Today" and "tomorrow" in the message are read in it. Without it, or with a name that is not known, the message is taken all the same and its days are counted in the time zone of the sender\'s Slack profile, or in UTC.',
      schema: { type: "string" },
    });
  }
  if (route.lastEventId) {
    parameters.push({
      name: "Last-Event-ID",
      in: "header",
      required: false,
      description: LAST_EVENT_ID_DESCRIPTION,
      schema: { type: "string", minLength: 1 },
    });
  }
  const csrf = route.csrf === "always" || takesCookieMutation(route);
  if (csrf) {
    parameters.push({
      name: "X-Requested-With",
      in: "header",
      required: route.csrf === "always",
      description:
        route.csrf === "always"
          ? "Always required: the literal `werft-web`."
          : "Required with a cookie session: the literal `werft-web`.",
      schema: { type: "string", enum: ["werft-web"] },
    });
  }
  const success = route.success;
  const responses: Record<string, unknown> = {
    [success.status]:
      success.status === 204
        ? {
            description: success.description ?? "No content",
            headers: responseHeaders(),
          }
        : "download" in success
          ? {
              description: success.description,
              headers: {
                ...responseHeaders(),
                "Content-Disposition": {
                  description:
                    "Always `attachment`, with the file's name as `filename*` (RFC 6266, UTF-8) and an ASCII `filename` fallback.",
                  schema: { type: "string" },
                },
                ...(success.download === true && {
                  "Content-Length": {
                    description: "The file's size in bytes.",
                    schema: { type: "integer" },
                  },
                }),
              },
              content: Object.fromEntries(
                [
                  success.download === true
                    ? "application/octet-stream"
                    : success.download,
                ].map((contentMediaType) => [
                  contentMediaType,
                  { schema: { type: "string", contentMediaType } },
                ]),
              ),
            }
          : "image" in success
            ? {
                description: success.description,
                headers: responseHeaders(),
                content: Object.fromEntries(
                  success.image.map((contentMediaType) => [
                    contentMediaType,
                    { schema: { type: "string", contentMediaType } },
                  ]),
                ),
              }
            : {
                description:
                  success.description ??
                  (success.sse ? "Event stream" : "Success"),
                headers: responseHeaders(),
                content: success.sse
                  ? {
                      "text/event-stream": {
                        schema: ref(componentOf(success.schema)),
                        ...(success.example === undefined
                          ? {}
                          : { example: success.example }),
                      },
                    }
                  : {
                      ...jsonContent(success.schema, success.example),
                      ...(success.ndjson === undefined
                        ? {}
                        : {
                            "application/x-ndjson": {
                              schema: ref(componentOf(success.ndjson)),
                            },
                          }),
                    },
              },
  };
  const errors = new Set<number>(route.errors);
  if (csrf || route.scope) errors.add(403);
  if (route.method !== "get") errors.add(408);
  const context = errorContext(route);
  for (const status of [...errors].sort((a, b) => a - b)) {
    const codes = errorCodesFor(route, status);
    responses[status] = {
      description: errorResponseDescription(codes, context, route.errorNotes),
      headers: responseHeaders(
        status === 429 ||
          (status === 503 && codes.includes("BACKEND_UNAVAILABLE")),
      ),
      content: errorContent(codes),
    };
  }
  responses[500] = { $ref: "#/components/responses/InternalError" };

  return createRoute({
    method: route.method,
    path: route.path,
    operationId: route.operationId,
    tags: [route.tag],
    summary: route.summary,
    description: [
      route.description,
      accessNote(errorContext(route), route.method),
    ]
      .filter(Boolean)
      .join("\n\n"),
    ...(route.scope ? { "x-scope": scopeOf(route) } : {}),
    ...(route.deprecated ? { deprecated: true } : {}),
    security: securityFor(route),
    parameters,
    ...(route.body
      ? {
          request: {
            body: {
              required: true,
              content: route.form
                ? {
                    "application/x-www-form-urlencoded": {
                      schema: ref(componentOf(route.body)),
                      ...(route.requestExample === undefined
                        ? {}
                        : { example: route.requestExample }),
                    },
                  }
                : jsonContent(route.body, route.requestExample),
            },
          },
        }
      : {}),
    ...(route.upload
      ? {
          request: {
            body: {
              required: true,
              content: {
                "application/octet-stream": {
                  schema: {
                    type: "string",
                    contentMediaType: "application/octet-stream",
                  },
                },
              },
            },
          },
        }
      : {}),
    responses,
  } as RouteConfig & { path: string }) as ApiRouteConfig;
}

const routeConfigs = new Map<ApiOperationId, ApiRouteConfig>(
  API_ROUTE_DECLARATIONS.map((route) => [
    route.operationId,
    createApiRouteConfig(route),
  ]),
);

export function apiRouteConfig(
  operationId: ApiOperationId,
  basePath = "",
): ApiRouteConfig {
  const route = routeConfigs.get(operationId);
  if (!route) throw new Error(`Unknown API operation ${operationId}`);
  if (!basePath) return route;
  if (route.path !== basePath && !route.path.startsWith(`${basePath}/`)) {
    throw new Error(`${route.path} is not under ${basePath}`);
  }
  const path = route.path.slice(basePath.length) || "/";
  return createRoute({ ...route, path }) as ApiRouteConfig;
}

export function buildOpenApiDocument() {
  const registry = new OpenAPIHono();
  for (const route of API_ROUTE_DECLARATIONS) {
    // A config found by operation id has no per-route type to infer from.
    registry.openapi(
      apiRouteConfig(route.operationId) as never,
      (() => new Response()) as never,
    );
  }
  const generated = registry.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "Werft API",
      version: OPENAPI_VERSION,
      description: API_INFO_DESCRIPTION,
    },
  });

  return {
    openapi: generated.openapi,
    info: generated.info,
    tags: OPENAPI_TAGS,
    "x-tagGroups": OPENAPI_TAG_GROUPS,
    components: {
      securitySchemes: {
        bearerApiKey: {
          type: "http",
          scheme: "bearer",
          description: SECURITY_SCHEME_DESCRIPTIONS.bearerApiKey,
        },
        cookieSession: {
          type: "apiKey",
          in: "cookie",
          name: WEB_SESSION_COOKIE_NAME,
          description: SECURITY_SCHEME_DESCRIPTIONS.cookieSession,
        },
      },
      headers: RESPONSE_HEADERS,
      schemas,
      responses: {
        InternalError: {
          description:
            "- `INTERNAL_ERROR`: An unexpected server failure. Report it with the `X-Request-Id`.",
          headers: responseHeaders(),
          content: errorContent(["INTERNAL_ERROR"]),
        },
      },
    },
    paths: generated.paths ?? {},
  };
}

export function renderOpenApiDocument(): string {
  return `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`;
}
