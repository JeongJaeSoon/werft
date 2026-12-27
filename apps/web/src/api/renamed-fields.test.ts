import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createApiClient } from "./client.ts";
import { FREE_KEYED, RENAMED_FIELDS, RENAMED_IN } from "./renamed-fields.ts";

type Schema = {
  $ref?: string;
  description?: string;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  items?: Schema;
  additionalProperties?: boolean | Schema;
  properties?: Record<string, Schema>;
};
type Operation = {
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
};
type Document = {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

const document: Document = await Bun.file(
  join(import.meta.dir, "../../../../docs/openapi.json"),
).json();

const FORMER = /^Same as `(\w+)`\. Removed in the next release\.$/;

/**
 * An operation of this release alone: the API of the release before has no
 * such path to answer from, and its `settings` was `release` there, a pair
 * that would clash with `settings_save`.
 */
const NEW_OPERATION = "POST /v1/agents/{id}/settings";

interface Field {
  readonly operation: string;
  readonly name: string;
  /** The present name, where this field is a former one. */
  readonly now: string | undefined;
  /** Under a field a person may name the keys of. */
  readonly free: boolean;
}

/** Every field of every successful answer in the published document. */
function answeredFields() {
  const fields: Field[] = [];
  /** Objects with keys of any name outside FREE_KEYED. */
  const open: string[] = [];
  const walk = (
    operation: string,
    path: string,
    given: Schema,
    free: boolean,
    above: readonly Schema[],
  ): void => {
    const name = given.$ref?.split("/").at(-1);
    const schema =
      name === undefined ? given : document.components.schemas[name];
    if (schema === undefined || above.includes(schema)) return;
    const next = [...above, schema];
    const into = (child: Schema, at: string, isFree = free) =>
      walk(operation, at, child, isFree, next);
    for (const branch of [
      ...(schema.anyOf ?? []),
      ...(schema.oneOf ?? []),
      ...(schema.allOf ?? []),
    ])
      into(branch, path);
    if (schema.items) into(schema.items, `${path}[]`);
    if (schema.additionalProperties) {
      if (!free) open.push(`${operation} ${path}`);
      if (typeof schema.additionalProperties === "object")
        into(schema.additionalProperties, `${path}.*`);
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      const now = FORMER.exec(child.description ?? "")?.[1];
      fields.push({ operation, name: key, now, free });
      into(child, `${path}.${key}`, free || FREE_KEYED.has(key));
    }
  };
  for (const [path, methods] of Object.entries(document.paths))
    for (const [method, { responses }] of Object.entries(methods))
      for (const [status, response] of Object.entries(responses ?? {})) {
        const schema = response.content?.["application/json"]?.schema;
        if (status.startsWith("2") && schema)
          walk(`${method.toUpperCase()} ${path}`, "", schema, false, []);
      }
  return { fields, open };
}

describe("the list of renamed fields", () => {
  const { fields, open } = answeredFields();
  const renamed = fields.filter(
    ({ now, operation }) => now !== undefined && operation !== NEW_OPERATION,
  );

  test("is every field the document says has a former name, and no other", () => {
    const pairs = new Map(renamed.map(({ name, now }) => [now ?? "", name]));
    expect(Object.fromEntries([...pairs].sort())).toEqual(RENAMED_FIELDS);
    // One present name never stands for two former ones.
    expect(new Set(renamed.map(({ name, now }) => `${now} ${name}`)).size).toBe(
      pairs.size,
    );
  });

  test("names every operation that answers with one, and no other", () => {
    expect(
      [...new Set(renamed.map((field) => field.operation))].sort(),
    ).toEqual([...RENAMED_IN].sort());
  });

  test("holds no former name one of those answers still uses as its own", () => {
    const formers = new Set(Object.values(RENAMED_FIELDS));
    expect(
      fields.filter(
        ({ operation, name, now, free }) =>
          RENAMED_IN.has(operation) &&
          !free &&
          now === undefined &&
          formers.has(name),
      ),
    ).toEqual([]);
  });

  test("leaves out no renamed field and no open key by what it never looks into", () => {
    expect(renamed.filter(({ free }) => free)).toEqual([]);
    expect(
      open.filter((at) => RENAMED_IN.has(at.split(" ", 2).join(" "))),
    ).toEqual([]);
  });
});

describe("an answer of the release before", () => {
  const id = crypto.randomUUID();
  const clientFor = (body: string, status = 200) =>
    createApiClient({
      baseUrl: "https://console.test",
      validate: "off",
      fetch: async () =>
        new Response(body, {
          status,
          headers: {
            "content-type": "application/json",
            "content-length": String(body.length),
          },
        }),
    });
  const agent = async (answer: unknown, status?: number) => {
    const { data, error } = await clientFor(JSON.stringify(answer), status).GET(
      "/v1/agents/{id}",
      { params: { path: { id } } },
    );
    return (data ?? error) as unknown;
  };

  test("reads under the present names, at any depth, null included", async () => {
    expect(
      await agent({
        agent: { active_release_id: null },
        releases: [{ id: "a" }],
        active_release: null,
      }),
    ).toMatchObject({
      agent: { active_settings_id: null },
      settings_history: [{ id: "a" }],
      active_settings: null,
    });
  });

  test("never overrides a present name", async () => {
    const answer = {
      agent: { active_settings_id: "now", active_release_id: "before" },
    };
    expect(await agent(answer)).toEqual(answer);
  });

  test("keeps a tool named like a former field as it is", async () => {
    const card = {
      capabilities: { tool_policy: { per_tool: { release: "ask" } } },
    };
    expect(await agent({ versions: [{ card }] })).toEqual({
      versions: [{ card }],
    });
  });

  test("of an error, or of another operation, is left as it is", async () => {
    const answer = { release_id: "a" };
    expect(await agent(answer, 409)).toEqual(answer);
    const { data } = await clientFor(JSON.stringify(answer)).GET("/v1/auth/me");
    expect(data as unknown).toEqual(answer);
  });
});
