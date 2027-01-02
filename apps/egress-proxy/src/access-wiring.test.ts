import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// `main` takes its environment alone, so no test can send a request of its
// proxy to an address a workspace allows: what it hands over is read instead.
// Without either line of a pair nothing is counted or recorded, or a stopping
// proxy says nothing of what it never sent.
const source = ts.createSourceFile(
  "main.ts",
  readFileSync(new URL("./main.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);

/** What `main.ts` hands `callee` in its options, and what its stop does in order. */
function wiringOf(callee: string): { handed: string[]; stopped: string[] } {
  const handed: string[] = [];
  const stopped: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === callee
    ) {
      for (const options of node.arguments) {
        if (!ts.isObjectLiteralExpression(options)) continue;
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
  return { handed, stopped };
}

test("both proxies are given the access counts, and stopping waits for them", () => {
  for (const callee of ["startEgressProxy", "startCredentialProxy"]) {
    const { handed, stopped } = wiringOf(callee);
    expect(handed).toContain("...(access === null ? {} : { access })");
    expect(stopped).toContain("await access?.stop();");
  }
});

test("the credential routes are given the model calls' reporter, and stopping waits for the calls it cut", () => {
  const { handed, stopped } = wiringOf("listenerOptions");
  expect(handed).toContain(
    "...(modelCalls === null ? {} : { reportModelCall: modelCalls })",
  );
  const drained = stopped.findIndex((one) =>
    one.startsWith("await drainThenStop("),
  );
  const told = stopped.indexOf(
    "await modelCalls.settled(MODEL_CALLS_CLOSE_MS);",
  );
  expect(drained).toBeGreaterThanOrEqual(0);
  expect(told).toBeGreaterThan(drained);
  expect(stopped.indexOf("modelCalls.stop();")).toBeGreaterThan(told);
});
