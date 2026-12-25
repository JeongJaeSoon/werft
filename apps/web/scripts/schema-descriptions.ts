import { readFileSync } from "node:fs";
import type { BunPlugin } from "bun";
import ts from "typescript";
import type { Plugin } from "vite";

/**
 * The contracts describe their schemas for the API document alone, which the
 * server writes. The console reads none of it, so its bundle leaves the words
 * out: here, once, for Vite and for what measures the bundle.
 */
const CONTRACTS = /\/packages\/contracts\/src\/.+\.ts$/;

/** What `.meta()` may hold and still say nothing the console reads. */
const DOCUMENT_ONLY = new Set(["description", "deprecated"]);

/** `x.describe("…")`, or `x.meta({ … })` of document-only keys alone. */
function describesOnly(
  node: ts.Node,
): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression)
  ) {
    return false;
  }
  const [argument, ...more] = node.arguments;
  if (argument === undefined || more.length > 0) return false;
  const method = node.expression.name.text;
  if (method === "describe") return ts.isStringLiteralLike(argument);
  return (
    method === "meta" &&
    ts.isObjectLiteralExpression(argument) &&
    argument.properties.every(
      (property) =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        DOCUMENT_ONLY.has(property.name.text),
    )
  );
}

/**
 * The source without those calls. Blanks take their place, so every other
 * character stays at its line and column and needs no source map.
 */
export function withoutDescriptions(source: string): string {
  if (!/\.\s*(?:meta|describe)\s*\(/.test(source)) return source;
  const file = ts.createSourceFile("schema.ts", source, ts.ScriptTarget.Latest);
  let out = source;
  const visit = (node: ts.Node): void => {
    if (describesOnly(node)) {
      const from = node.expression.expression.end;
      out =
        out.slice(0, from) +
        out.slice(from, node.end).replace(/[^\r\n]/g, " ") +
        out.slice(node.end);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** For the dev server as for the build, so both run the same schemas. */
export function schemaDescriptions(): Plugin {
  return {
    name: "schema-descriptions",
    // Ahead of esbuild, on the source as written.
    enforce: "pre",
    transform: (code, id) =>
      CONTRACTS.test(id.split("?")[0] ?? id)
        ? { code: withoutDescriptions(code), map: null }
        : null,
  };
}

/** The same for `Bun.build`. */
export const bunSchemaDescriptions: BunPlugin = {
  name: "schema-descriptions",
  setup(build) {
    build.onLoad({ filter: CONTRACTS }, ({ path }) => ({
      contents: withoutDescriptions(readFileSync(path, "utf8")),
      loader: "ts",
    }));
  },
};
