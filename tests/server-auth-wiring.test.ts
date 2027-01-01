import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as ts from "typescript";
import { assembledSource } from "../apps/control-host/src/testing/assembled-source.ts";

// The production entry point hands the public auth routes the authorization
// policy. Without it a provider sign-in test can never finish: it fails
// closed, and no route test notices, since each builds its own deps. This
// reads what apps/control-host/src/api/server.ts puts together and fails when
// that hand-over is gone.

const SERVER = join(
  import.meta.dir,
  "..",
  "apps",
  "control-host",
  "src",
  "api",
  "server.ts",
);
const source = ts.createSourceFile(
  SERVER,
  assembledSource(SERVER),
  ts.ScriptTarget.Latest,
  true,
);

function all<T extends ts.Node>(
  node: ts.Node,
  match: (node: ts.Node) => node is T,
): T[] {
  const found: T[] = [];
  const visit = (child: ts.Node) => {
    if (match(child)) found.push(child);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

const callsOf = (name: string) =>
  all(source, ts.isCallExpression).filter(
    (call) => ts.isIdentifier(call.expression) && call.expression.text === name,
  );

/** The identifier a property of the literal is set to, or null. */
function propertyValue(
  literal: ts.ObjectLiteralExpression,
  name: string,
): string | null {
  for (const property of literal.properties) {
    if (
      ts.isShorthandPropertyAssignment(property) &&
      property.name.text === name
    ) {
      return property.name.text;
    }
    if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === name
    ) {
      return ts.isIdentifier(property.initializer)
        ? property.initializer.text
        : null;
    }
  }
  return null;
}

function objectLiteral(
  expression: ts.Expression | undefined,
): ts.ObjectLiteralExpression {
  if (expression && ts.isObjectLiteralExpression(expression)) {
    return expression;
  }
  if (expression && ts.isIdentifier(expression)) {
    const declaration = all(source, ts.isVariableDeclaration).find(
      (node) =>
        ts.isIdentifier(node.name) && node.name.text === expression.text,
    );
    if (
      declaration?.initializer &&
      ts.isObjectLiteralExpression(declaration.initializer)
    ) {
      return declaration.initializer;
    }
  }
  throw new Error(`no object literal behind ${expression?.getText()}`);
}

describe("the control-host entry point", () => {
  test("hands the public auth routes the authorization policy every other route uses", () => {
    const routes = callsOf("registerPublicAuthRoutes");
    expect(routes).toHaveLength(1);
    const auth = objectLiteral(routes[0]?.arguments[1]);
    const [app] = callsOf("createApiApp");
    const api = objectLiteral(app?.arguments[0]);
    expect(propertyValue(api, "authorization")).toBe("authorization");
    expect(propertyValue(auth, "authorization")).toBe("authorization");
  });
});
