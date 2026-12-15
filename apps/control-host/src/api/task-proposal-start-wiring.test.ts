import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The console's [Start] is only D5's press when server.ts hands its route the
// starter built over the Slack press; a route left out answers 404 and one
// given anything else starts tasks on its own terms.
test("the console's [Start] route is given the D5 starter's console press", () => {
  const path = new URL("./server.ts", import.meta.url);
  const source = ts.createSourceFile(
    "server.ts",
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const registered: string[][] = [];
  const starters: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "registerTaskProposalStartRoutes"
    ) {
      registered.push(node.arguments.map((arg) => arg.getText(source)));
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "taskProposalStarts" &&
      node.initializer !== undefined &&
      ts.isCallExpression(node.initializer)
    ) {
      starters.push(node.initializer.expression.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(registered).toEqual([["router", "taskProposalStarts"]]);
  expect(starters).toEqual(["consoleTaskProposalStart"]);
});
