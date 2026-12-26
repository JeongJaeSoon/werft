import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const path = new URL("./server.ts", import.meta.url);
const source = ts.createSourceFile(
  "server.ts",
  readFileSync(path, "utf8"),
  ts.ScriptTarget.Latest,
  true,
);

/** What server.ts gives as `option` at each call of `callee`; null for none. */
function given(callee: string, option: string): Array<string | null> {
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
              (property): property is ts.PropertyAssignment =>
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === option,
            )
          : undefined;
      found.push(property?.initializer.getText(source) ?? null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What each variable of the name in server.ts is made of. */
function madeOf(name: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer !== undefined
    ) {
      found.push(node.initializer.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// createConversationRuntimeTurns treats earlierReads as optional, so a
// server.ts without it still starts: a re-run turn then never hears which read
// tools an earlier attempt already used.
test("the conversation turns are given the read-tool store's earlier reads", () => {
  expect(given("createConversationRuntimeTurns", "earlierReads")).toEqual([
    "conversationReadToolStore.earlierReads",
  ]);
  expect(madeOf("conversationReadToolStore")).toEqual([
    "createPostgresConversationReadToolStore(db)",
  ]);
});

// Optional in both: without it the engine's words on hiding are in English.
test("a turn and a session are given how their person asks for a hide", () => {
  expect(given("createConversationRuntimeTurns", "hideAsk")).toEqual([
    "hideAsks.ofTurn",
  ]);
  expect(given("createWorkerGateway", "hideAsk")).toEqual([
    "hideAsks.ofSession",
  ]);
  expect(madeOf("hideAsks")).toEqual(["createPostgresHideAskReader(db)"]);
});
