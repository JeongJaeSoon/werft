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
const ONE_ITEM =
  "puts one item of a list, named in the path, and leaves the others";

/** What is rightly replaced whole, and why. */
const WHOLE: Record<string, string> = {
  putGitHubApp: SECRET,
  putWorkspaceGitHubApp: SECRET,
  putGitHubOAuthClientSecret: SECRET,
  putApiConnectionKey: SECRET,
  putAgentApiConnectionKey: SECRET,
  putWorkspaceMcpOAuthClient: SECRET,
  putWorkspaceSkillAttachment: ONE_ITEM,
  putAgentSkillAttachment: ONE_ITEM,
  setSettingsConnectionModelBilling:
    "sets the billing of the one model it names",
  saveAgentSettings:
    "makes a settings version and changes none; activating it says what was seen",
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

const isWhole = (schema: Schema) => schema.type === "array";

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
    if (itemsSeen || properties.some(([name]) => SEEN.test(name)))
      return "seen";
    const named = properties.filter(
      ([name, { deprecated }]) => !deprecated && !BESIDE.test(name),
    );
    // Beside other values the channel is the place they are changed at.
    const set =
      named.length === 1
        ? named
        : named.filter(([name]) => name !== "channel_id");
    if (set.length === 0) return null;
    if (set.every(([name]) => LISTED.test(name))) return "list";
    const required = new Set(shape.required);
    if (
      set.every(
        ([name, property]) =>
          !required.has(name) && property.default === undefined,
      )
    )
      return "changed values";
    const [only, ...others] = set;
    return only !== undefined &&
      others.length === 0 &&
      !isWhole(resolved(only[1], schemas))
      ? "one value"
      : null;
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
      { Thing: { type: "object", properties: { revision: {} } } },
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
  ]).toEqual([null, null, null, null, null, null]);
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
    wayOfBody({ $ref: "#/components/schemas/Thing" }),
  ]).toEqual(["changed values", "list", "list", "one value", "seen", "seen"]);
});
