import { expect, test } from "bun:test";

// A request that changes a setting says what it changes, so that what someone
// else saved meanwhile stays: with the values it changes and no other, with
// what it adds to a list and takes out of it, or with what its sender had
// seen. One that only says how the whole is to be is refused here.

type Schema = {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  additionalProperties?: boolean | Schema;
  default?: unknown;
  deprecated?: boolean;
};
type Operation = {
  operationId: string;
  parameters?: { name: string; in: string; required?: boolean }[];
  requestBody?: { content: Record<string, { schema: Schema }> };
};
type Document = {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

const document: Document = await Bun.file(
  new URL("../../../../docs/openapi.json", import.meta.url),
).json();

const SECRET = "a secret is put in whole: none is ever read back to change";

/** What is rightly replaced whole, and why. */
const WHOLE: Record<string, string> = {
  putGitHubApp: SECRET,
  putWorkspaceGitHubApp: SECRET,
  putGitHubOAuthClientSecret: SECRET,
  putApiConnectionKey: SECRET,
  putAgentApiConnectionKey: SECRET,
  putWorkspaceMcpOAuthClient: SECRET,
  updatePullRequest:
    "writes what one pull request says, once; it is text and no setting",
  saveAgentSettings:
    "makes a settings version and changes none; activating it says what was seen",
  updateAssistant:
    "one model: it is its connection's, and the two are picked together",
};

/** What was seen that is of the values named here and of no other. */
const SEEN_OF: Record<string, readonly string[]> = {
  "updateAgent.expected_revisions": ["card", "connection_id"],
};

/** What is written as more than one value and is picked at once, and why. */
const ONE_VALUE: Record<string, string> = {
  "updateAgent.character":
    "one picture: its kind and its color are picked together",
  "updateInstallationConfig.session_archiving":
    "one rule: what to do with idle sessions and after how many days",
};
/** POSTs that change a setting under another name than the ones below. */
const SETTING_POSTS = new Set([
  "createAchievementRuleVersion",
  "activateAgent",
]);
const SETS = /^(set|save|put|update|replace|edit|change)[A-Z]/;

/** What goes with a change and is no setting: it says why, or that one knows. */
const BESIDE = /^(reason|note|current_password|acknowledge_[a-z_]+)$/;
const SEEN = /^(expected_[a-z_]+|revision|version)$/;
const LISTED = /^(add|remove)_[a-z_]+$/;

const resolved = (
  schema: Schema,
  schemas: Document["components"]["schemas"],
) =>
  schema.$ref === undefined
    ? schema
    : (schemas[schema.$ref.split("/").at(-1) ?? ""] ?? {});

/** Every shape the body may take, each with the properties it takes. */
function shapesOf(
  schema: Schema,
  schemas: Document["components"]["schemas"],
): Schema[] {
  const own = resolved(schema, schemas);
  const several = own.anyOf ?? own.oneOf ?? own.allOf;
  return several === undefined
    ? [own]
    : several.flatMap((one) => shapesOf(one, schemas));
}

/** How many values it holds: a list or a map holds many. */
function valuesOf(
  schema: Schema,
  schemas: Document["components"]["schemas"],
): number {
  return Math.max(
    ...shapesOf(schema, schemas).map((shape) =>
      shape.items !== undefined ||
      [shape.type].flat().includes("array") ||
      typeof shape.additionalProperties === "object"
        ? Number.POSITIVE_INFINITY
        : shape.properties === undefined
          ? 1
          : Object.values(shape.properties).reduce(
              (sum, property) => sum + valuesOf(property, schemas),
              0,
            ),
    ),
  );
}

/** How a request says what it changes; null for one that does not. */
function wayOf(
  operation: Operation,
  schemas: Document["components"]["schemas"],
): "seen" | "list" | "one value" | "changed values" | null {
  if (
    operation.parameters?.some(
      ({ name, in: place, required }) =>
        place === "header" && name === "If-Match" && required,
    )
  )
    return "seen";
  const body = operation.requestBody?.content["application/json"]?.schema;
  if (body === undefined) return "one value";
  const ways = shapesOf(body, schemas).map((shape) => {
    const properties = Object.entries(shape.properties ?? {});
    const itemsSeen = properties.some(([, property]) =>
      Object.keys(
        resolved(property.items ?? {}, schemas).properties ?? {},
      ).some((name) => SEEN.test(name)),
    );
    // What was seen of one value says nothing of the others beside it.
    const seen = properties.flatMap(([name]) =>
      SEEN.test(name)
        ? (SEEN_OF[`${operation.operationId}.${name}`] ?? [
            name.replace(/^expected_/, ""),
          ])
        : [],
    );
    if (
      itemsSeen ||
      seen.some((name) => !Object.hasOwn(shape.properties ?? {}, name)) ||
      seen.includes("revision") ||
      seen.includes("version")
    )
      return "seen";
    const named = properties.filter(
      ([name, { deprecated }]) =>
        !deprecated &&
        !BESIDE.test(name) &&
        !SEEN.test(name) &&
        !seen.includes(name),
    );
    if (named.length === 0) return seen.length === 0 ? null : "seen";
    // Beside other values the channel is the place they are changed at.
    const set =
      named.length === 1
        ? named
        : named.filter(([name]) => name !== "channel_id");
    if (set.every(([name]) => LISTED.test(name))) return "list";
    if (
      set.some(
        ([name, property]) =>
          !LISTED.test(name) &&
          !Object.hasOwn(ONE_VALUE, `${operation.operationId}.${name}`) &&
          valuesOf(property, schemas) > 1,
      )
    )
      return null;
    const required = new Set(shape.required);
    if (
      set.every(
        ([name, property]) =>
          !required.has(name) && property.default === undefined,
      )
    )
      return "changed values";
    return set.length === 1 ? "one value" : null;
  });
  return ways.includes(null) ? null : (ways[0] ?? null);
}

const changes = Object.values(document.paths).flatMap((operations) =>
  Object.entries(operations).flatMap(([method, operation]) =>
    method === "put" ||
    method === "patch" ||
    (method === "post" &&
      (SETS.test(operation.operationId) ||
        SETTING_POSTS.has(operation.operationId)))
      ? [operation]
      : [],
  ),
);

test("every request that changes a setting names what it changes, or what its sender had seen", () => {
  expect(
    changes
      .filter(
        (operation) =>
          wayOf(operation, document.components.schemas) === null &&
          !Object.hasOwn(WHOLE, operation.operationId),
      )
      .map(({ operationId }) => operationId),
  ).toEqual([]);
});

test("what is replaced whole is still there, and still whole", () => {
  expect(
    Object.keys(WHOLE).filter((id) => {
      const operation = changes.find(({ operationId }) => operationId === id);
      return (
        operation === undefined ||
        wayOf(operation, document.components.schemas) !== null
      );
    }),
  ).toEqual([]);
});

test("a request that says only how the whole is to be is none of the three", () => {
  const wayOfBody = (schema: Schema) =>
    wayOf(
      {
        operationId: "putThing",
        requestBody: { content: { "application/json": { schema } } },
      },
      {
        Thing: { type: "object", properties: { revision: {} } },
        Rule: { type: "object", properties: { a: {}, b: {} } },
      },
    );
  const text = { type: "string" };
  const list = { type: "array", items: text };
  const object = (properties: Record<string, Schema>, ...required: string[]) =>
    wayOfBody({ type: "object", properties, required });

  expect([
    object({ name: text, role: text }, "name", "role"),
    object({ user_ids: list }, "user_ids"),
    // A value left out that takes a default is written over too.
    object({ name: text, hours: { ...text, default: "all" } }),
    object({ name: text, role: text, reason: text }, "name", "role"),
    object({ add_ids: list, name: text }, "name"),
    object({}),
    // Named or not, a list or several values under one name go in whole.
    object({ user_ids: list }),
    object({ limits: { type: "object", additionalProperties: text } }),
    object({ rule: { type: "object", properties: { a: text, b: text } } }),
    object({
      rule: {
        anyOf: [
          { type: "null" },
          { type: "object", properties: { a: text, b: text } },
        ],
      },
    }),
    object({ rule: { $ref: "#/components/schemas/Rule" } }, "rule"),
    // What was seen of one list says nothing of the other.
    object({ ids: list, expected_ids: list, hosts: list }),
  ]).toEqual(Array.from({ length: 12 }, () => null));
  expect(
    wayOfBody({
      anyOf: [
        { type: "object", properties: { enabled: text } },
        {
          type: "object",
          properties: { name: text, role: text },
          required: ["name", "role"],
        },
      ],
    }),
  ).toBeNull();

  expect([
    object({ name: text, role: text }),
    object({ add_ids: list, remove_ids: list }),
    object({
      add_ids: list,
      remove_ids: list,
      ids: { ...list, deprecated: true },
    }),
    object({ enabled: text, reason: text }, "enabled"),
    object({ ids: list, expected_ids: list }, "ids"),
    object({ ids: list, hosts: list, expected_rules: text }),
    object({ ids: list, expected_ids: list, name: text }),
    object({ rule: { type: "object", properties: { a: text } } }),
    wayOfBody({ $ref: "#/components/schemas/Thing" }),
  ]).toEqual([
    "changed values",
    "list",
    "list",
    "one value",
    "seen",
    "seen",
    "changed values",
    "changed values",
    "seen",
  ]);
});
