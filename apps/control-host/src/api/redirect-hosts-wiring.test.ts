import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Each side refuses the other only through these reads: a server.ts that
// hands the egress routes an empty list, or the settings no allowed
// addresses, lets a package download host and an allowed address overlap.
test("[보안] the egress routes read the saved package download hosts and the settings read every allowed address", () => {
  const path = new URL("./server.ts", import.meta.url);
  const source = ts.createSourceFile(
    "server.ts",
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const given = (callee: string, option: string): Array<string | null> => {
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
  };
  expect(given("egressDestinationRoutes", "redirectHosts")).toEqual([
    '() => installationConfig.get("packages_redirect_hosts")',
  ]);
  expect(given("createInstallationConfigAdmin", "allowedAddresses")).toEqual([
    "() =>\n    createPostgresEgressDestinationStore(db).allowedAddresses()",
  ]);
});
