import { readFileSync } from "node:fs";
import type { BunPlugin } from "bun";
import ts from "typescript";
import type { Plugin } from "vite";

/**
 * What the console's bundle leaves out of the contracts: here, once, for Vite
 * and for what measures the bundle. The words the schemas say of themselves
 * are for the API document alone, which the server writes, and a schema no
 * screen reads need not be downloaded. The server and the SDK run the sources
 * as they are written.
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

/**
 * The source with every call that builds a module's top-level value marked as
 * free of side effects. A bundler keeps a call it cannot vouch for even when
 * nothing reads the result, so without the mark one schema a screen imports
 * brings every other schema of its module, the request bodies among them.
 * The contracts only build values at their top level. A call made there for
 * what it does, with a result nothing reads, would be dropped from the console.
 */
function droppableWhenUnused(source: string): string {
  const file = ts.createSourceFile(
    "schema.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  // A set: every call of a chain starts where the chain does.
  const starts = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      starts.add(node.getStart(file));
    }
    ts.forEachChild(node, visit);
  };
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement)) visit(statement);
  }
  let out = "";
  let done = 0;
  for (const start of [...starts].sort((a, b) => a - b)) {
    out += `${source.slice(done, start)}/* @__PURE__ */ `;
    done = start;
  }
  return out + source.slice(done);
}

/** A contracts source as the console's bundle reads it. Its lines stay. */
const forConsole = (source: string) =>
  droppableWhenUnused(withoutDescriptions(source));

/** For the dev server as for the build, so both run the same schemas. */
export function schemaDescriptions(): Plugin {
  return {
    name: "schema-descriptions",
    // Ahead of esbuild, on the source as written.
    enforce: "pre",
    transform: (code, id) =>
      CONTRACTS.test(id.split("?")[0] ?? id)
        ? { code: forConsole(code), map: null }
        : null,
  };
}

/** The same for `Bun.build`. */
export const bunSchemaDescriptions: BunPlugin = {
  name: "schema-descriptions",
  setup(build) {
    build.onLoad({ filter: CONTRACTS }, ({ path }) => ({
      contents: forConsole(readFileSync(path, "utf8")),
      loader: "ts",
    }));
  },
};
