import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";

// A worker's heartbeat must never wait for a connection of the pool the rest
// of the api uses: it runs on connections of its own (createBeatPool). Its
// database test sits in the db package and hands the unit of work a beat
// database itself, so it cannot see which database the entry point gives it.
// This reads the two files that decide that and fails when the heartbeat is
// handed the main database, or a pool that is not the beat pool.

const API = join(import.meta.dir, "..", "apps", "control-host", "src", "api");

function parse(file: string): ts.SourceFile {
  const path = join(API, file);
  return ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
}

function all<T extends ts.Node>(
  node: ts.Node,
  match: (node: ts.Node) => node is T,
): T[] {
  const found: T[] = [];
  const visit = (child: ts.Node) => {
    if (match(child)) found.push(child);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

const calleeName = (call: ts.CallExpression) =>
  ts.isIdentifier(call.expression) ? call.expression.text : undefined;

const callsOf = (source: ts.SourceFile, name: string) =>
  all(source, ts.isCallExpression).filter((call) => calleeName(call) === name);

/** The text of the expression a property of the literal is set to. */
function propertyText(
  literal: ts.ObjectLiteralExpression,
  name: string,
): string | undefined {
  for (const property of literal.properties) {
    if (
      ts.isShorthandPropertyAssignment(property) &&
      property.name.text === name
    ) {
      return property.name.text;
    }
    if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === name
    ) {
      return property.initializer.getText();
    }
  }
  return undefined;
}

describe("the api's heartbeat connections", () => {
  test("the entry point hands the worker unit of work the heartbeat database apiDatabases opens, not the main one", () => {
    const server = parse("server.ts");
    const units = callsOf(server, "createPostgresWorkerUnitOfWork");
    expect(units).toHaveLength(1);
    const [main, options] = units[0]?.arguments ?? [];
    const given = options && ts.isObjectLiteralExpression(options);
    expect(given).toBe(true);
    if (!options || !ts.isObjectLiteralExpression(options)) return;
    expect(propertyText(options, "heartbeatDb")).toBe("heartbeatDb");
    expect(main?.getText()).toBe("db");

    // Both names come out of one apiDatabases result, side by side.
    const opened = all(server, ts.isVariableDeclaration).filter(
      (declaration) =>
        ts.isObjectBindingPattern(declaration.name) &&
        declaration.initializer?.getText() === "databases",
    );
    expect(opened).toHaveLength(1);
    const names = ts.isObjectBindingPattern(opened[0]?.name as ts.Node)
      ? (opened[0]?.name as ts.ObjectBindingPattern).elements.map((element) => [
          element.propertyName?.getText() ?? element.name.getText(),
          element.name.getText(),
        ])
      : [];
    expect(names).toContainEqual(["heartbeatDb", "heartbeatDb"]);
    expect(names).toContainEqual(["db", "db"]);
    const result = all(server, ts.isVariableDeclaration).find(
      (declaration) =>
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === "databases",
    );
    expect(
      result?.initializer && ts.isCallExpression(result.initializer)
        ? calleeName(result.initializer)
        : undefined,
    ).toBe("apiDatabases");
  });

  test("apiDatabases opens the heartbeat database on a pool createBeatPool makes, apart from the api pool it is given", () => {
    const databases = parse("databases.ts");
    const [apiDatabases] = all(databases, ts.isFunctionDeclaration).filter(
      (fn) => fn.name?.text === "apiDatabases",
    );
    const [returned] = all(
      apiDatabases as ts.FunctionDeclaration,
      ts.isReturnStatement,
    );
    const literal = returned?.expression;
    expect(literal && ts.isObjectLiteralExpression(literal)).toBe(true);
    if (!literal || !ts.isObjectLiteralExpression(literal)) return;
    expect(propertyText(literal, "heartbeatDb")).toBe(
      "open(createBeatPool(connectionString, logger))",
    );
    expect(propertyText(literal, "db")).toBe("open(pool)");
  });
});
