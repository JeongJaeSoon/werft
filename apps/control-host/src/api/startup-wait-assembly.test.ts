import { expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript";
import { assembledFeatures } from "../testing/assembled-source.ts";

// Until server.ts opens the public listener, the startup probe is refused
// and nothing has been logged about waiting. An await of a feature it adds
// before then that does not go through startupWait can hold the start without a line, which
// is how an unreachable object store once kept the api silent until the
// probe restarted it.
test("server.ts awaits a dependency before it listens only through startupWait", () => {
  const LISTENS = "const server = serveApiApp(app,";
  const features = assembledFeatures(join(import.meta.dir, "server.ts"));
  const listening = features.findIndex(({ text }) => text.includes(LISTENS));
  expect(listening).toBeGreaterThan(0);

  const awaited: string[] = [];
  const visit = (node: ts.Node) => {
    // A function body runs when it is called, not while the module starts.
    if (ts.isFunctionLike(node)) return;
    if (ts.isAwaitExpression(node)) {
      const call = node.expression;
      awaited.push(
        ts.isCallExpression(call) ? call.expression.getText() : call.getText(),
      );
    }
    ts.forEachChild(node, visit);
  };
  for (const { name, path, text } of features.slice(0, listening + 1)) {
    const feature = ts
      .createSourceFile(path, text, ts.ScriptTarget.Latest, true)
      .statements.filter(ts.isFunctionDeclaration)
      .find((statement) => statement.name?.text === name);
    if (feature?.body === undefined) throw new Error(`no body of ${name}`);
    for (const statement of feature.body.statements) {
      if (statement.getText().startsWith(LISTENS)) break;
      visit(statement);
    }
  }

  console.log("awaited before the api listens:", awaited);
  // `import` is the tracing adapter, loaded from disk when tracing is on.
  expect(awaited.filter((callee) => callee !== "import")).toEqual([
    "startupWait",
    "startupWait",
    "startupWait",
    "startupWait",
    "startupWait",
    // Its own calls to the object store go through startupWait
    // (deletion-records.test.ts).
    "deletionRecordsAtStart",
    // Uses of the key the "key service" wait has just opened.
    "wireSignIn",
  ]);
});
