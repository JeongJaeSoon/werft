import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";

// A worker's heartbeat must never wait for a connection of the pool the rest
// of the api uses: it runs on connections of its own (createBeatPool), in the
// lane apiDatabases makes over them. Its database test sits in the db
// package and hands the unit of work a lane itself, so it cannot see which
// lane the entry point gives it. This reads the two files that decide that
// and fails when the heartbeat is handed another lane, or a lane over the
// main database or a pool that is not the beat pool.

const API = join(import.meta.dir, "..", "apps", "control-host", "src", "api");

const read = (file: string) => readFileSync(join(API, file), "utf8");

function parse(text: string): ts.SourceFile {
  return ts.createSourceFile("wiring.ts", text, ts.ScriptTarget.Latest, true);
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

const callsOf = (source: ts.Node, name: string) =>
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

/** Every name declared, with what it is bound from. */
function declarations(node: ts.Node): { name: string; from: string }[] {
  const found: { name: string; from: string }[] = [];
  for (const declaration of all(node, ts.isVariableDeclaration)) {
    const from = declaration.initializer?.getText() ?? "";
    if (ts.isIdentifier(declaration.name)) {
      found.push({ name: declaration.name.text, from });
    } else if (ts.isObjectBindingPattern(declaration.name)) {
      for (const element of declaration.name.elements) {
        const name = element.name.getText();
        const key = element.propertyName?.getText() ?? name;
        found.push({ name, from: `${from}.${key}` });
      }
    }
  }
  return found;
}

/** What is wrong with how server.ts hands the heartbeat its lane. */
function serverFailures(text: string): string[] {
  const server = parse(text);
  const failures: string[] = [];
  const units = callsOf(server, "createPostgresWorkerUnitOfWork");
  if (units.length !== 1) return ["not one worker unit of work"];
  const [main, options] = units[0]?.arguments ?? [];
  if (main?.getText() !== "db") failures.push("unit of work not on db");
  if (!options || !ts.isObjectLiteralExpression(options)) {
    return [...failures, "unit of work given no options literal"];
  }
  if (propertyText(options, "beats") !== "beats") {
    failures.push("unit of work not given beats");
  }
  const named = declarations(server);
  const beats = named.filter(({ name }) => name === "beats");
  if (beats.length !== 1 || beats[0]?.from !== "databases.beats") {
    failures.push("beats not the lane apiDatabases returns");
  }
  const databases = named.filter(({ name }) => name === "databases");
  const made = databases[0]?.from ?? "";
  if (databases.length !== 1 || !made.startsWith("apiDatabases(")) {
    failures.push("databases not from apiDatabases");
  }
  return failures;
}

/** What is wrong with the lane and pools apiDatabases makes. */
function databasesFailures(text: string): string[] {
  const source = parse(text);
  const [fn] = all(source, ts.isFunctionDeclaration).filter(
    (declaration) => declaration.name?.text === "apiDatabases",
  );
  if (!fn) return ["no apiDatabases"];
  const failures: string[] = [];
  const named = declarations(fn);
  const bound = (name: string) =>
    named.filter((declaration) => declaration.name === name);
  const db = bound("db");
  if (db.length !== 1 || db[0]?.from !== "open(pool)") {
    failures.push("db not open(pool)");
  }
  const heartbeatDb = bound("heartbeatDb");
  if (
    heartbeatDb.length !== 1 ||
    heartbeatDb[0]?.from !== "open(createBeatPool(connectionString, logger))"
  ) {
    failures.push("heartbeatDb not on the beat pool");
  }
  const lanes = callsOf(fn, "heartbeatLane");
  const lane = lanes[0];
  const laneOptions = lane?.arguments[1];
  if (
    lanes.length !== 1 ||
    bound("beats")[0]?.from !== lane?.getText() ||
    !laneOptions ||
    !ts.isObjectLiteralExpression(laneOptions) ||
    propertyText(laneOptions, "heartbeatDb") !== "heartbeatDb"
  ) {
    failures.push("beats not a lane over heartbeatDb");
  }
  const [returned] = all(fn, ts.isReturnStatement);
  const literal = returned?.expression;
  if (
    !literal ||
    !ts.isObjectLiteralExpression(literal) ||
    propertyText(literal, "beats") !== "beats" ||
    propertyText(literal, "db") !== "db" ||
    propertyText(literal, "heartbeatDb") !== "heartbeatDb"
  ) {
    failures.push("apiDatabases does not return db, heartbeatDb and beats");
  }
  return failures;
}

/** The file with one piece of it swapped; fails if the piece is not there. */
function swapped(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replace(from, to);
}

describe("the api's heartbeat connections", () => {
  test("the entry point hands the worker unit of work the lane apiDatabases makes", () => {
    expect(serverFailures(read("server.ts"))).toEqual([]);
  });

  test("apiDatabases makes the lane over the beat pool, apart from the api pool it is given", () => {
    expect(databasesFailures(read("databases.ts"))).toEqual([]);
  });

  test("a lane the entry point makes itself is refused", () => {
    const server = read("server.ts");
    expect(
      serverFailures(
        swapped(
          server,
          "createPostgresWorkerUnitOfWork(db, { logger, beats })",
          "createPostgresWorkerUnitOfWork(db, { logger, beats: heartbeatLane(db, {}) })",
        ),
      ),
    ).toEqual(["unit of work not given beats"]);
    expect(
      serverFailures(
        swapped(
          server,
          "const { db, heartbeatDb, beats, storagePressure } = databases;",
          "const { db, heartbeatDb, storagePressure } = databases;\nconst beats = heartbeatLane(db, { heartbeatDb });",
        ),
      ),
    ).toEqual(["beats not the lane apiDatabases returns"]);
  });

  test("a lane over the api pool, or a beat pool that is the api's, is refused", () => {
    const databases = read("databases.ts");
    const lane = "heartbeatLane(db, { heartbeatDb, logger })";
    expect(
      databasesFailures(
        swapped(databases, lane, "heartbeatLane(db, { logger })"),
      ),
    ).toEqual(["beats not a lane over heartbeatDb"]);
    expect(
      databasesFailures(
        swapped(
          databases,
          lane,
          "heartbeatLane(db, { heartbeatDb: db, logger })",
        ),
      ),
    ).toEqual(["beats not a lane over heartbeatDb"]);
    expect(
      databasesFailures(
        swapped(
          databases,
          "open(createBeatPool(connectionString, logger))",
          "open(pool)",
        ),
      ),
    ).toEqual(["heartbeatDb not on the beat pool"]);
  });
});
