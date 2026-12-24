import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

function parse(path: URL) {
  return ts.createSourceFile(
    path.pathname,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
}

/** The calls to `callee`, as the text of their arguments. */
function callsOf(source: ts.SourceFile, callee: string) {
  const calls: string[][] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === callee)
      calls.push(node.arguments.map((arg) => arg.getText(source)));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

/** What the variable `name` is initialised by a call to. */
function initialisersOf(source: ts.SourceFile, name: string) {
  const callees: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer !== undefined &&
      ts.isCallExpression(node.initializer)
    )
      callees.push(node.initializer.expression.getText(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return callees;
}

// The console and Slack share start rules only if the route uses the
// starter built over the Slack press; a route left out answers 404 and one
// given anything else starts tasks on its own terms.
test("the console's [Start] route is given the Slack starter's console press", () => {
  const server = parse(new URL("./server.ts", import.meta.url));
  const stage = parse(new URL("../wiring/slack-api.ts", import.meta.url));
  expect(callsOf(server, "slackPresses.proposalStartRoutes")).toEqual([
    ["router"],
  ]);
  expect(initialisersOf(server, "slackPresses")).toEqual(["wireSlackPresses"]);
  expect(callsOf(stage, "registerTaskProposalStartRoutes")).toEqual([
    ["router", "proposalStart", "proposalList"],
  ]);
  expect(initialisersOf(stage, "proposalStart")).toEqual([
    "consoleTaskProposalStart",
  ]);
  expect(initialisersOf(stage, "proposalList")).toEqual([
    "createTaskProposalListService",
  ]);
});
