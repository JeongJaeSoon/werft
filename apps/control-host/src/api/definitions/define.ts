import type { ApiErrorCode } from "@werft-ai/contracts";
import * as contracts from "@werft-ai/contracts";
import * as environments from "@werft-ai/contracts/environments";
import * as executionQueue from "@werft-ai/contracts/execution-queue";
import * as followUpsApi from "@werft-ai/contracts/follow-ups-api";
import * as packageSecurity from "@werft-ai/contracts/package-security";
import * as taskProposalsApi from "@werft-ai/contracts/task-proposals-api";
import * as watchesApi from "@werft-ai/contracts/watches-api";
import type { z } from "zod";
import type { ApiTagName } from "./tags.ts";

/** A schema under a name of its own in the document: see `named`. */
type NamedSchema<T extends z.ZodType = z.ZodType> = {
  component: string;
  schema: T;
};
export type ApiSchema = z.ZodType | NamedSchema;

/**
 * One operation of the API. The document, the console's types and, for a
 * handler served with `serve`, the request checks all come from it.
 */
export type ApiDefinition = {
  method: "get" | "post" | "put" | "patch" | "delete";
  path: string;
  // Required when `path` has parameters.
  params?: z.ZodObject;
  // What a path or query parameter is for, by its name, where neither its
  // schema nor parameters.ts says so.
  parameters?: Readonly<Record<string, string>>;
  tag: ApiTagName;
  summary: string;
  description?: string;
  scope?: "read" | "write" | "approve" | "control" | "recover";
  // Who may call: `scope` routes take an API key or a cookie session,
  // `auth: "session"` routes only a cookie session (a `scope` beside it is the
  // signed-in role's check, never a key's), `auth: "public"` routes sit
  // outside the auth middleware. Default: scope present →
  // both credentials; absent → public probe.
  auth?: "public" | "session";
  // A cookie-only route that no console screen calls yet.
  screenPending?: true;
  // A public route that sets the session cookie needs the CSRF header from
  // every caller (login CSRF), not only from cookie principals.
  csrf?: "always";
  query?: ApiSchema;
  body?: ApiSchema;
  // The handler reads the body itself, once the caller may make the change: a
  // caller who may not is refused whatever the body holds.
  bodyAfterAccess?: true;
  form?: true;
  // The body is one file's bytes, its name in `UPLOAD_NAME_HEADER`.
  upload?: true;
  // Takes `TIME_ZONE_HEADER`: what it queues counts its days in that zone, or
  // what this says of it.
  timeZone?: true | string;
  // Parsed with the body schema by openapi.test.ts.
  requestExample?: unknown;
  success:
    | {
        status: 200 | 201 | 202;
        schema: ApiSchema;
        sse?: boolean;
        // Also answered as `application/x-ndjson` (on `Accept`), one line of
        // this schema each.
        ndjson?: ApiSchema;
        description?: string;
        // Parsed with `schema` by openapi.test.ts.
        example?: unknown;
      }
    // A file download: the body is the file's bytes, not JSON. `text/csv` is
    // written as it is read, so its size is not told first.
    | { status: 200; download: true | "text/csv"; description: string }
    // A picture a page draws: the body is its bytes, in one of these formats.
    | { status: 200; image: readonly string[]; description: string }
    | { status: 204; description?: string };
  errors: readonly number[];
  errorCodes?: Partial<Record<number, readonly ApiErrorCode[]>>;
  // Appended to ERROR_CODE_WHEN's sentence where a code is narrower here.
  errorNotes?: Partial<Record<ApiErrorCode, string>>;
  lastEventId?: boolean;
  // Optimistic concurrency: `If-Match` names the version the caller read, the
  // resource's `revision`.
  ifMatch?: "revision";
  // An `If-Match` checked only when it is sent, described in these words.
  ifMatchSent?: string;
  // The service checks `scope` itself, so it can record the refusal; the
  // /v1 scope table leaves the route alone. The document still shows it.
  scopeCheckedBy?: "service";
  // Most POSTs are commands and take Idempotency-Key; auth endpoints do not.
  idempotent?: false;
  // Kept only to answer old callers until it is removed.
  deprecated?: true;
};

/** The operations of one feature, each under its operation id. */
export function defineApi<const T extends Record<string, ApiDefinition>>(
  api: T,
): T {
  return api;
}

/**
 * Names a schema in the document. Without it the name is the contracts
 * export's, `createTeamRequestSchema` as `CreateTeamRequest`.
 */
export function named<T extends z.ZodType>(
  component: string,
  schema: T,
): NamedSchema<T> {
  return { component, schema };
}

const CONTRACT_ENTRIES = {
  "@werft-ai/contracts": contracts,
  "@werft-ai/contracts/environments": environments,
  "@werft-ai/contracts/execution-queue": executionQueue,
  "@werft-ai/contracts/follow-ups-api": followUpsApi,
  "@werft-ai/contracts/package-security": packageSecurity,
  "@werft-ai/contracts/task-proposals-api": taskProposalsApi,
  "@werft-ai/contracts/watches-api": watchesApi,
};

const contractExports = new Map<unknown, { entry: string; name: string }>();
for (const [entry, module] of Object.entries(CONTRACT_ENTRIES))
  for (const [name, value] of Object.entries(module))
    if (name.endsWith("Schema") && !contractExports.has(value))
      contractExports.set(value, { entry, name });

/** Where contracts exports the schema, for the table packages/core reads. */
export function contractExportOf(schema: ApiSchema) {
  const found = contractExports.get(schemaOf(schema));
  if (!found)
    throw new Error(
      `${"component" in schema ? schema.component : "A schema of an operation"} is no export of ${Object.keys(CONTRACT_ENTRIES).join(" or ")}`,
    );
  return found;
}

export function schemaOf(schema: ApiSchema): z.ZodType {
  return "component" in schema ? schema.schema : schema;
}

/** The schema's component name in the document. */
export function componentOf(schema: ApiSchema): string {
  if ("component" in schema) return schema.component;
  const { name } = contractExportOf(schema);
  return `${name.charAt(0).toUpperCase()}${name.slice(1, -"Schema".length)}`;
}
