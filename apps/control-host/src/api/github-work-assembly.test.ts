import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

// The services that write a session's words on GitHub are each built in one
// place, for the session API and, per grant, for the built-in `github` MCP
// server. Each must pass the shared redactor, or what a session writes would
// reach GitHub uncleaned. Every source is read, so one built elsewhere counts.
const BUILDERS = ["createGitHubWorkService", "createPullRequestService"];

test("each service that writes on GitHub is built once, with the shared redactor", () => {
  const root = new URL("../", import.meta.url).pathname;
  const redactors: Array<[string, string, string | null]> = [];
  for (const path of new Bun.Glob("**/*.ts").scanSync(root)) {
    if (path.endsWith(".test.ts")) continue;
    const text = readFileSync(root + path, "utf8");
    if (!BUILDERS.some((name) => text.includes(name))) continue;
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        BUILDERS.includes(node.expression.text)
      ) {
        const [options] = node.arguments;
        const redact =
          options !== undefined && ts.isObjectLiteralExpression(options)
            ? options.properties.find(
                (property): property is ts.PropertyAssignment =>
                  ts.isPropertyAssignment(property) &&
                  ts.isIdentifier(property.name) &&
                  property.name.text === "redact",
              )
            : undefined;
        redactors.push([
          node.expression.text,
          path,
          redact?.initializer.getText(source) ?? null,
        ]);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(redactors.sort()).toEqual([
    ["createGitHubWorkService", "wiring/github-work.ts", "sanitizeText"],
    ["createPullRequestService", "wiring/github-work.ts", "sanitizeText"],
  ]);
});
