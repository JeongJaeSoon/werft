// Test fixtures only: the smallest request an operation's schema takes.
import { randomUUID } from "node:crypto";
import { buildOpenApiDocument } from "../api/openapi.ts";

type Schema = {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  default?: unknown;
  format?: string;
  pattern?: string;
  minLength?: number;
  minimum?: number;
  exclusiveMinimum?: number;
  minItems?: number;
  items?: Schema;
  required?: string[];
  properties?: Record<string, Schema>;
  allOf?: Schema[];
  anyOf?: Schema[];
  oneOf?: Schema[];
};
type Parameter = {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  schema?: Schema;
};
export type Operation = {
  id: string;
  method: string;
  path: string;
  description: string;
  parameters: Parameter[];
  body?: { type: string; schema: Schema };
};

const document = buildOpenApiDocument() as unknown as {
  components: { schemas: Record<string, Schema> };
  paths: Record<
    string,
    Record<
      string,
      {
        operationId: string;
        summary?: string;
        description?: string;
        parameters?: Parameter[];
        requestBody?: { content: Record<string, { schema: Schema }> };
      }
    >
  >;
};

export const OPERATIONS = new Map(
  Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, one]): [string, Operation] => {
      const [body] = Object.entries(one.requestBody?.content ?? {});
      return [
        one.operationId,
        {
          id: one.operationId,
          method: method.toUpperCase(),
          path,
          description: `${one.summary ?? ""}\n${one.description ?? ""}`,
          parameters: one.parameters ?? [],
          ...(body && { body: { type: body[0], schema: body[1].schema } }),
        },
      ];
    }),
  ),
);

/** One for every pattern a string of the API is held to. */
const WORDS = [
  "aaaaaaaa",
  "A",
  "1",
  "C0123456789",
  "2099-01-01",
  "09:00",
  "a.yml",
  "0".repeat(40),
  "r1.a",
  "https://github.com/example/example",
];

/** A value the schema takes, with what it requires and nothing more. */
export function sample(schema: Schema): unknown {
  if (schema.$ref) {
    const name = schema.$ref.split("/").at(-1) as string;
    return sample(document.components.schemas[name] as Schema);
  }
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  const choices = schema.oneOf ?? schema.anyOf;
  if (choices?.some(({ type }) => type === "null")) return null;
  const choice = choices?.[0];
  const parts = [...(schema.allOf ?? []), ...(choice ? [choice] : [])];
  const type = [schema.type].flat()[0];
  if (parts.length > 0 && type !== "object") {
    const values = parts.map(sample);
    return values.every((one) => typeof one === "object" && one !== null)
      ? Object.assign({}, ...values)
      : values[0];
  }
  switch (type) {
    case "object":
      return Object.assign(
        Object.fromEntries(
          (schema.required ?? []).map((name) => [
            name,
            sample(schema.properties?.[name] ?? {}),
          ]),
        ),
        ...parts.map(sample),
      );
    case "array":
      return Array.from({ length: schema.minItems ?? 0 }, () =>
        sample(schema.items ?? {}),
      );
    case "string":
      if (schema.format === "uuid") return randomUUID();
      if (schema.format === "date-time") return new Date().toISOString();
      if (schema.format === "date")
        return new Date().toISOString().slice(0, 10);
      if (schema.format === "email") return `${randomUUID()}@example.invalid`;
      if (schema.format === "uri") return "https://example.com/";
      if (schema.pattern) {
        const pattern = new RegExp(schema.pattern);
        const word = WORDS.find((one) => pattern.test(one));
        if (!word) throw new Error(`WORDS has none that is ${schema.pattern}`);
        return word;
      }
      return "a".repeat(Math.max(schema.minLength ?? 1, 1));
    case "integer":
    case "number":
      return Math.max(schema.minimum ?? (schema.exclusiveMinimum ?? 0) + 1, 1);
    case "boolean":
      return true;
    default:
      return null;
  }
}
