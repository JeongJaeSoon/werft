import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";

// fake-workers.ts runs its API at top level (it needs a database), so the
// assembly is read from the source: the API's Bun.serve must serve through the
// product's createShutdown(...).front, the thing that puts `connection:
// keep-alive` on every answer. Without it the egress proxy opens a new
// upstream connection per request and the run exhausts the Mac's ports.
const script = join(import.meta.dir, "..", "scripts/seat-load/fake-workers.ts");

function serveFetchesOf(source: ts.SourceFile): ts.Expression[] {
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === "Bun.serve"
    ) {
      const options = node.arguments[0];
      if (options && ts.isObjectLiteralExpression(options)) {
        for (const property of options.properties) {
          if (
            ts.isPropertyAssignment(property) &&
            property.name.getText(source) === "fetch"
          ) {
            found.push(property.initializer);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("the seat-load API serves through the product's shutdown front", async () => {
  const source = ts.createSourceFile(
    script,
    await readFile(script, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const imported = source.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text ===
        "../../apps/control-host/src/api/shutdown.ts" &&
      statement.importClause?.namedBindings !== undefined &&
      ts.isNamedImports(statement.importClause.namedBindings) &&
      statement.importClause.namedBindings.elements.some(
        (element) => element.name.text === "createShutdown",
      ),
  );
  expect(imported).toBe(true);

  const fronted = serveFetchesOf(source).filter((fetch) => {
    if (!ts.isCallExpression(fetch)) return false;
    const callee = fetch.expression;
    return (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "front" &&
      ts.isCallExpression(callee.expression) &&
      callee.expression.expression.getText(source) === "createShutdown"
    );
  });
  // The API listener is the one Bun.serve that carries `app.fetch`.
  const apiServes = serveFetchesOf(source).filter((fetch) =>
    fetch.getText(source).includes("app.fetch"),
  );
  expect(apiServes).toHaveLength(1);
  expect(fronted).toContain(apiServes[0] as ts.Expression);
});
