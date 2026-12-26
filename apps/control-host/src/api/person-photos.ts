import { photoUrlOf } from "@werft-ai/platform";
import type { MiddlewareHandler } from "hono";
import type { ApiEnvironment } from "./app.ts";
import { type ApiOperationId, buildOpenApiDocument } from "./openapi.ts";

type Schema = {
  $ref?: string;
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
};
type Operation = {
  operationId: ApiOperationId;
  responses?: Record<string, { content?: Record<string, { schema: Schema }> }>;
};
type Visit = (path: string[], properties: Record<string, Schema>) => void;

/** Calls `visit` for every object a 2xx JSON answer of the API may hold. */
export function visitAnswerObjects(
  visit: (operationId: ApiOperationId, ...object: Parameters<Visit>) => void,
): void {
  const document = buildOpenApiDocument();
  const walk = (
    node: Schema,
    path: string[],
    seen: readonly string[],
    found: Visit,
  ): void => {
    if (node.$ref !== undefined) {
      if (seen.includes(node.$ref)) return;
      const target = node.$ref
        .slice(2)
        .split("/")
        .reduce(
          (at, key) => (at as Record<string, unknown>)[key],
          document as unknown,
        );
      walk(target as Schema, path, [...seen, node.$ref], found);
      return;
    }
    for (const one of [
      ...(node.anyOf ?? []),
      ...(node.oneOf ?? []),
      ...(node.allOf ?? []),
    ]) {
      walk(one, path, seen, found);
    }
    if (node.items) walk(node.items, [...path, "*"], seen, found);
    if (typeof node.additionalProperties === "object") {
      walk(node.additionalProperties, [...path, "*"], seen, found);
    }
    if (!node.properties) return;
    found(path, node.properties);
    for (const [key, child] of Object.entries(node.properties)) {
      walk(child, [...path, key], seen, found);
    }
  };
  const paths = document.paths as unknown as Record<
    string,
    Record<string, Operation>
  >;
  for (const { operationId, responses = {} } of Object.values(paths).flatMap(
    (methods) => Object.values(methods),
  )) {
    for (const [status, { content = {} }] of Object.entries(responses)) {
      const schema = content["application/json"]?.schema;
      if (!status.startsWith("2") || !schema) continue;
      walk(schema, [], [], (...object) => visit(operationId, ...object));
    }
  }
}

let paths: Map<ApiOperationId, string[]> | undefined;

/**
 * Where each operation's answer holds a person: every object whose schema
 * declares `photo_url`, as a dotted path; `*` is every item of a list.
 */
export function personPaths(): ReadonlyMap<ApiOperationId, readonly string[]> {
  if (!paths) {
    const found = new Map<ApiOperationId, Set<string>>();
    visitAnswerObjects((operationId, path, properties) => {
      if (!("photo_url" in properties)) return;
      const at = found.get(operationId) ?? new Set();
      found.set(operationId, at.add(path.join(".")));
    });
    paths = new Map([...found].map(([id, at]) => [id, [...at]]));
  }
  return paths;
}

type Json = Record<string, unknown>;

function objectsAt(node: unknown, path: readonly string[]): Json[] {
  if (typeof node !== "object" || node === null) return [];
  const [key, ...rest] = path;
  if (key === undefined) return [node as Json];
  if (key === "*") {
    return Object.values(node).flatMap((item) => objectsAt(item, rest));
  }
  return objectsAt((node as Json)[key], rest);
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The person an object names; null when it leaves out who, or their name. */
function namedPersonId(object: Json): string | null {
  const id = object.user_id ?? object.id ?? object.key;
  const name = object.display_name ?? object.name ?? object.label;
  return typeof id === "string" &&
    UUID.test(id) &&
    typeof name === "string" &&
    name !== ""
    ? id.toLowerCase()
    : null;
}

/** How long an answer that is ready waits for its photos. */
export const PHOTO_READ_MS = 1_000;

/** The versions of the photos of these people, of members of the workspace. */
export type PhotoVersions = (
  workspaceId: string,
  userIds: readonly string[],
) => Promise<ReadonlyMap<string, string>>;

/**
 * Puts `photo_url` beside the name of every person the answer names. A person
 * whose name the reader is not given gets none.
 */
export function withPersonPhotos(
  at: readonly string[],
): MiddlewareHandler<ApiEnvironment> {
  const split = at.map((path) => (path === "" ? [] : path.split(".")));
  return async (context, next) => {
    await next();
    const { res } = context;
    if (
      !res.ok ||
      !res.headers.get("content-type")?.startsWith("application/json")
    ) {
      return;
    }
    const body: unknown = await res.clone().json();
    const people = split
      .flatMap((path) => objectsAt(body, path))
      .flatMap((object) => {
        const userId = namedPersonId(object);
        return userId === null ? [] : [{ object, userId }];
      });
    if (people.length === 0) return;
    const versions = await context.get("photoVersions")(
      context.get("ownerId"),
      [...new Set(people.map(({ userId }) => userId))],
    );
    if (versions.size === 0) return;
    for (const { object, userId } of people) {
      Object.assign(object, photoUrlOf(userId, versions.get(userId) ?? null));
    }
    context.res = new Response(JSON.stringify(body), res);
  };
}
