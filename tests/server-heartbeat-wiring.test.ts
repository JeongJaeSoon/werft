import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { assembledSource } from "../apps/control-host/src/testing/assembled-source.ts";

// A worker's heartbeat must never wait for a connection of the pool the rest
// of the api uses: it runs on connections of its own (createBeatPool), in the
// lane apiDatabases makes over them. Its database test sits in the db
// package and hands the unit of work a lane itself, so it cannot see which
// lane the entry point gives it. This reads what decides that, databases.ts
// and the features server.ts puts together, and fails when the heartbeat is
// handed another lane, or a lane over the main database or a pool that is not
// the beat pool.

const API = join(import.meta.dir, "..", "apps", "control-host", "src", "api");

const SERVER = join(API, "server.ts");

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

/**
 * What a part is made of, over all the features: each declaration of its name
 * but those that take it as it is (`const { beats } = parts`), and each other
 * value a feature gives on under the name, which would replace it for the
 * features after.
 */
function madeFrom(source: ts.Node, name: string): string[] {
  const made = declarations(source)
    .filter((declaration) => declaration.name === name)
    .map(({ from }) => from)
    .filter((from) => from !== `parts.${name}`);
  const given = all(source, ts.isFunctionDeclaration)
    .flatMap((fn) => [...(fn.body?.statements ?? [])])
    .filter(ts.isReturnStatement)
    .flatMap(({ expression }) =>
      expression && ts.isObjectLiteralExpression(expression)
        ? [propertyText(expression, name)]
        : [],
    )
    .filter((value) => value !== undefined && value !== name);
  return [...made, ...given.map(String)];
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
  const beats = madeFrom(server, "beats");
  if (beats.length !== 1 || beats[0] !== "databases.beats") {
    failures.push("beats not the lane apiDatabases returns");
  }
  const databases = madeFrom(server, "databases");
  if (databases.length !== 1 || !databases[0]?.startsWith("apiDatabases(")) {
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

/** What the 503 warning line reads its counts from, in apiDatabases. */
const PRESSURE_SOURCES = {
  pool_waiting: "pool.waitingCount",
  pool_total: "pool.totalCount",
  pool_idle: "pool.idleCount",
  heartbeat_waiting: "beats.waiting()",
} as const;

function pressureSourceFailures(text: string): string[] {
  const source = parse(text);
  const [fn] = all(source, ts.isFunctionDeclaration).filter(
    (declaration) => declaration.name?.text === "apiDatabases",
  );
  if (!fn) return ["no apiDatabases"];
  const [declaration] = all(fn, ts.isVariableDeclaration).filter(
    (candidate) => candidate.name.getText() === "storagePressure",
  );
  const [literal] = declaration?.initializer
    ? all(declaration.initializer, ts.isObjectLiteralExpression)
    : [];
  if (!literal) return ["no storagePressure counts"];
  return Object.entries(PRESSURE_SOURCES).flatMap(([key, expected]) =>
    propertyText(literal, key) === expected
      ? []
      : [`${key} not read from ${expected}`],
  );
}

/** What is wrong with how server.ts hands the 503 line its counts. */
function pressureWiringFailures(text: string): string[] {
  const server = parse(text);
  const failures: string[] = [];
  const pressure = madeFrom(server, "storagePressure");
  if (pressure.length !== 1 || pressure[0] !== "databases.storagePressure") {
    failures.push("storagePressure not the one apiDatabases returns");
  }
  const handsOn = (arg: ts.Node | undefined, listener: boolean) =>
    !!arg &&
    ts.isObjectLiteralExpression(arg) &&
    (propertyText(arg, "storagePressure") === "storagePressure" ||
      (listener &&
        arg.properties.some(
          (property) =>
            ts.isSpreadAssignment(property) &&
            property.expression.getText() === "listener",
        )));
  const shared = all(server, ts.isVariableDeclaration).find(
    (declaration) => declaration.name.getText() === "listener",
  )?.initializer;
  if (madeFrom(server, "listener").length !== 1 || !handsOn(shared, false))
    failures.push("listener without storagePressure");
  for (const name of ["createApiApp", "createInternalApiApp"]) {
    const calls = callsOf(server, name);
    if (calls.length !== 1 || !handsOn(calls[0]?.arguments[0], true)) {
      failures.push(`${name} not given storagePressure`);
    }
  }
  const authorizers = callsOf(server, "createEgressAuthorizer");
  if (
    authorizers.length !== 1 ||
    !handsOn(authorizers[0]?.arguments[0], false)
  ) {
    failures.push("createEgressAuthorizer not given storagePressure");
  }
  return failures;
}

/**
 * What is wrong with the queue server.ts hands the conversation runtime's
 * turns for beats. A beat is the runtime's sign of life, as a worker's
 * heartbeat is: it writes through the heartbeat database, and every other
 * write of the turns through the api's.
 */
function turnBeatFailures(text: string): string[] {
  const server = parse(text);
  const failures: string[] = [];
  const turns = callsOf(server, "createConversationRuntimeTurns");
  const options = turns[0]?.arguments[0];
  if (
    turns.length !== 1 ||
    !options ||
    !ts.isObjectLiteralExpression(options)
  ) {
    return ["not one conversation runtime turns with an options literal"];
  }
  if (propertyText(options, "queue") !== "conversationTurnQueue") {
    failures.push("turns not given the api's queue");
  }
  if (propertyText(options, "beats") !== "turnQueueOn(heartbeatDb)") {
    failures.push("turns not given a queue for beats on heartbeatDb");
  }
  const queue = madeFrom(server, "conversationTurnQueue");
  if (queue.length !== 1 || queue[0] !== "turnQueueOn(db)") {
    failures.push("the api's queue not on db");
  }
  const on = madeFrom(server, "turnQueueOn");
  if (
    on.length !== 1 ||
    on[0]?.replace(/\s+/g, " ") !==
      "(on: typeof db) => createPostgresConversationTurnQueue(on, secretKey)"
  ) {
    failures.push("turnQueueOn not a queue on the database it is given");
  }
  const heartbeatDb = madeFrom(server, "heartbeatDb");
  if (heartbeatDb.length !== 1 || heartbeatDb[0] !== "databases.heartbeatDb") {
    failures.push("heartbeatDb not the one apiDatabases returns");
  }
  return failures;
}

/** The text with one piece of it swapped; fails if it is not there once. */
function swapped(text: string, from: string, to: string): string {
  expect(text.split(from)).toHaveLength(2);
  return text.replace(from, to);
}

describe("the api's heartbeat connections", () => {
  test("the entry point hands the worker unit of work the lane apiDatabases makes", () => {
    expect(serverFailures(assembledSource(SERVER))).toEqual([]);
  });

  test("apiDatabases makes the lane over the beat pool, apart from the api pool it is given", () => {
    expect(databasesFailures(read("databases.ts"))).toEqual([]);
  });

  test("a lane the entry point makes itself is refused", () => {
    const server = assembledSource(SERVER);
    expect(
      serverFailures(
        swapped(
          server,
          "createPostgresWorkerUnitOfWork(db, { logger, beats, secretKey })",
          "createPostgresWorkerUnitOfWork(db, { logger, beats: heartbeatLane(db, {}), secretKey })",
        ),
      ),
    ).toEqual(["unit of work not given beats"]);
    expect(
      serverFailures(
        swapped(
          server,
          "const { db, heartbeatDb, beats, storagePressure, rollouts } = databases;",
          "const { db, heartbeatDb, storagePressure, rollouts } = databases;\nconst beats = heartbeatLane(db, { heartbeatDb });",
        ),
      ),
    ).toEqual(["beats not the lane apiDatabases returns"]);
  });

  test("a feature that takes another part as the lane, or gives on another under its name, is refused", () => {
    const server = assembledSource(SERVER);
    const refused = ["beats not the lane apiDatabases returns"];
    expect(
      serverFailures(
        swapped(
          server,
          "    databaseUrl,\n    beats,\n",
          "    databaseUrl,\n    rollouts: beats,\n",
        ),
      ),
    ).toEqual(refused);
    expect(
      serverFailures(
        swapped(
          server,
          "  return {\n    conversationCallStore,\n",
          "  return {\n    beats: heartbeatLane(db, {}),\n    conversationCallStore,\n",
        ),
      ),
    ).toEqual(refused);
  });

  test("the 503 line's counts come from the api pool and the heartbeat lane", () => {
    expect(pressureSourceFailures(read("databases.ts"))).toEqual([]);
  });

  test("the 503 line's counts reach the api, the internal api and the egress authorizer", () => {
    expect(pressureWiringFailures(assembledSource(SERVER))).toEqual([]);
  });

  test("counts read from the wrong pool or lane are refused", () => {
    const databases = read("databases.ts");
    expect(
      pressureSourceFailures(
        swapped(
          swapped(
            databases,
            "pool_waiting: pool.waitingCount",
            "pool_waiting: pool.idleCount",
          ),
          "pool_idle: pool.idleCount",
          "pool_idle: pool.waitingCount",
        ),
      ),
    ).toEqual([
      "pool_waiting not read from pool.waitingCount",
      "pool_idle not read from pool.idleCount",
    ]);
    expect(
      pressureSourceFailures(
        swapped(
          databases,
          "heartbeat_waiting: beats.waiting()",
          "heartbeat_waiting: 0",
        ),
      ),
    ).toEqual(["heartbeat_waiting not read from beats.waiting()"]);
  });

  test("a listener or egress authorizer without the counts is refused", () => {
    const server = assembledSource(SERVER);
    expect(
      pressureWiringFailures(
        swapped(
          server,
          "const listener = { logger, tracer, storagePressure };",
          "const listener = { logger, tracer };",
        ),
      ),
    ).toEqual(["listener without storagePressure"]);
    expect(
      pressureWiringFailures(
        swapped(
          server,
          "                          logger,\n                          storagePressure,\n",
          "                          logger,\n",
        ),
      ),
    ).toEqual(["createEgressAuthorizer not given storagePressure"]);
  });

  test("the entry point hands the conversation runtime's turns a queue for beats on the heartbeat database, and the api's queue for the rest", () => {
    expect(turnBeatFailures(assembledSource(SERVER))).toEqual([]);
  });

  test("turns whose feature takes the api's database as the heartbeat database are refused", () => {
    expect(
      turnBeatFailures(
        swapped(
          assembledSource(SERVER),
          "    heartbeatDb,\n    conversationTurnNotifier,\n    consoleOrigin,\n",
          "    db: heartbeatDb,\n    conversationTurnNotifier,\n    consoleOrigin,\n",
        ),
      ),
    ).toEqual(["heartbeatDb not the one apiDatabases returns"]);
  });

  test("turns given no queue for beats, one on the api's database, or a queue that ignores the database it is given, are refused", () => {
    const server = assembledSource(SERVER);
    const beats = "  beats: turnQueueOn(heartbeatDb),\n";
    const refused = ["turns not given a queue for beats on heartbeatDb"];
    expect(turnBeatFailures(swapped(server, beats, ""))).toEqual(refused);
    expect(
      turnBeatFailures(swapped(server, beats, "  beats: turnQueueOn(db),\n")),
    ).toEqual(refused);
    expect(
      turnBeatFailures(
        swapped(
          server,
          "createPostgresConversationTurnQueue(on, secretKey)",
          "createPostgresConversationTurnQueue(db, secretKey)",
        ),
      ),
    ).toEqual(["turnQueueOn not a queue on the database it is given"]);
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
