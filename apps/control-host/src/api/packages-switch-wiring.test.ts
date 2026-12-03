import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The worker gateway skips the agent's package switch when it is not given
// one, so a server.ts without it lets every session reach the public
// registries.
test("the worker gateway is given the session's package switch from the database", () => {
  const path = new URL("./server.ts", import.meta.url);
  const source = ts.createSourceFile(
    "server.ts",
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const switches: Array<string | null> = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "createWorkerGateway"
    ) {
      const [options] = node.arguments;
      const found =
        options !== undefined && ts.isObjectLiteralExpression(options)
          ? options.properties.find(
              (property): property is ts.PropertyAssignment =>
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === "packagesEnabled",
            )
          : undefined;
      switches.push(found?.initializer.getText(source) ?? null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(switches).toEqual([
    "(sessionId) => sessionPackagesEnabled(db, sessionId)",
  ]);
});
