import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// createConversationRuntimeTurns treats earlierReads as optional, so a
// server.ts without it still starts: a re-run turn then never hears which read
// tools an earlier attempt already used.
test("the conversation turns are given the read-tool store's earlier reads", () => {
  const path = new URL("./server.ts", import.meta.url);
  const source = ts.createSourceFile(
    "server.ts",
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const reads: Array<string | null> = [];
  const stores: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "createConversationRuntimeTurns"
    ) {
      const [options] = node.arguments;
      const found =
        options !== undefined && ts.isObjectLiteralExpression(options)
          ? options.properties.find(
              (property): property is ts.PropertyAssignment =>
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === "earlierReads",
            )
          : undefined;
      reads.push(found?.initializer.getText(source) ?? null);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "conversationReadToolStore" &&
      node.initializer !== undefined
    ) {
      stores.push(node.initializer.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(reads).toEqual(["conversationReadToolStore.earlierReads"]);
  expect(stores).toEqual(["createPostgresConversationReadToolStore(db)"]);
});
