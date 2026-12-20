import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The worker gateway writes no access log row when it is not given the
// writer, and a repository's or a public registry's grant then goes out
// with nothing kept of it.
test("the worker gateway is given the access log's writer over the database", () => {
  const path = new URL("./server.ts", import.meta.url);
  const source = ts.createSourceFile(
    "server.ts",
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const writers: Array<string | null> = [];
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
                property.name.text === "recordEgressAccess",
            )
          : undefined;
      writers.push(found?.initializer.getText(source) ?? null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(writers).toEqual(["(access) => recordEgressAccess(db, access)"]);
});
