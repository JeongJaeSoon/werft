import { expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript";
import { assembledSource } from "../testing/assembled-source.ts";

/** What each `createWorkerGateway` of server.ts is given as `option`. */
function givenAs(option: string): Array<string | null> {
  const source = ts.createSourceFile(
    "server.ts",
    assembledSource(join(import.meta.dir, "server.ts")),
    ts.ScriptTarget.Latest,
    true,
  );
  const given: Array<string | null> = [];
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
                property.name.text === option,
            )
          : undefined;
      given.push(found?.initializer.getText(source) ?? null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return given;
}

// The worker gateway writes no access log row when it is not given the
// writer, and a repository's or a public registry's grant then goes out
// with nothing kept of it.
test("the worker gateway is given the access log's writer over the database", () => {
  expect(givenAs("recordEgressAccess")).toEqual([
    "(access) => recordEgressAccess(db, access)",
  ]);
});

// The worker gateway skips the agent's package switch when it is not given
// one, so a server.ts without it lets every session reach the public
// registries.
test("the worker gateway is given the session's package switch from the database", () => {
  expect(givenAs("packagesSwitch")).toEqual([
    "(sessionId) => sessionPackagesSwitch(db, sessionId)",
  ]);
});
