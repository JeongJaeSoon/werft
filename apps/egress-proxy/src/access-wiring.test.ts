import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// `main` takes its environment alone, so no test can send a request of its
// proxy to an address a workspace allows: what it hands over is read instead.
// Without either line nothing is counted, or a stopping proxy says nothing of
// what it never sent.
test("the forward proxy is given the access counts, and stopping waits for them", () => {
  const source = ts.createSourceFile(
    "main.ts",
    readFileSync(new URL("./main.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const handed: string[] = [];
  const stopped: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === "startEgressProxy"
    ) {
      const [options] = node.arguments;
      if (options !== undefined && ts.isObjectLiteralExpression(options)) {
        handed.push(
          ...options.properties.map((property) => property.getText(source)),
        );
      }
    }
    if (ts.isMethodDeclaration(node) && node.name.getText(source) === "stop") {
      stopped.push(
        ...(node.body?.statements ?? []).map((one) => one.getText(source)),
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(handed).toContain("...(access === null ? {} : { access })");
  expect(stopped).toContain("await access?.stop();");
});
