import { expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript";
import { assembledSource } from "../testing/assembled-source.ts";

/** The text of each `option` given to every call of `callee` in the file. */
function given(file: string, callee: string, option: string) {
  const path = join(import.meta.dir, file);
  const source = ts.createSourceFile(
    path,
    assembledSource(path),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: Array<string | null> = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === callee
    ) {
      const [options] = node.arguments;
      const property =
        options !== undefined && ts.isObjectLiteralExpression(options)
          ? options.properties.find(
              (one): one is ts.PropertyAssignment =>
                ts.isPropertyAssignment(one) &&
                ts.isIdentifier(one.name) &&
                one.name.text === option,
            )
          : undefined;
      found.push(property?.initializer.getText(source) ?? null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// Each side refuses the other only through these reads: egress routes given
// an empty list, or settings given no allowed addresses, let a package
// download host and an allowed address overlap.
test("[보안] the egress routes read the saved package download hosts and the settings read every allowed address", () => {
  // server.ts leaves the list out, so the routes read the saved one.
  expect(
    given("./server.ts", "egressDestinationRoutes", "redirectHosts"),
  ).toEqual([null]);
  expect(
    given(
      "./egress/egress-destination-routes.ts",
      "createEgressDestinationService",
      "redirectHosts",
    ),
  ).toEqual(["deps.redirectHosts ?? (() => savedRedirectHosts(deps.db))"]);
  // The settings read the allowed addresses through their own store.
  expect(
    given("./server.ts", "createInstallationConfigAdmin", "store"),
  ).toEqual(["installationConfigStore"]);
});
