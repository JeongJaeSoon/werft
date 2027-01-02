import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript";
import { assembledSource } from "../testing/assembled-source.ts";

/**
 * The API's composition hands both ways out to a server registered as public
 * the judge that tells it again at use: control-host's own requests (the
 * pinned client asks for the installation's own addresses after each name is
 * answered) and a session's tool grant (judged before the credential is
 * read). Without either, a stored public server whose name now answers with
 * one of the installation's own addresses is sent to.
 */
const server = assembledSource(join(import.meta.dir, "server.ts"));

function properties(source: string, name: string): ts.Expression[] {
  const file = ts.createSourceFile(
    "server.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name
    ) {
      found.push(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function member(node: ts.Expression | undefined, name: string) {
  if (node === undefined || !ts.isObjectLiteralExpression(node)) return;
  for (const one of node.properties) {
    if (
      ts.isPropertyAssignment(one) &&
      ts.isIdentifier(one.name) &&
      one.name.text === name
    ) {
      return one.initializer;
    }
  }
}

function callOf(node: ts.Expression | undefined, callee: string) {
  return node !== undefined &&
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === callee
    ? node
    : undefined;
}

/** Whether control-host's client for public servers judges at each request. */
function publicRemoteJudged(source: string): boolean {
  const remotes = properties(source, "publicRemote");
  if (remotes.length !== 1) return false;
  const http = callOf(member(remotes[0], "http"), "outboundUnder");
  const own = member(member(http?.arguments[0], "registeredPublic"), "own");
  return (
    own !== undefined && ts.isIdentifier(own) && own.text === "installationOwn"
  );
}

/** Whether a session's grant to a public server is judged first. */
function grantJudged(source: string): boolean {
  const tools = properties(source, "workspaceMcp").filter(
    (one) => member(one, "publicUpstream") !== undefined,
  );
  if (tools.length !== 1) return false;
  return judgedByConnection(member(tools[0], "publicUpstream"));
}

/**
 * Whether a session's model call, a title, a judgment or a conversation call
 * is judged first: the gateway's own gate, beside its private one. So is the
 * gate of a repository's preparation.
 */
function modelGrantJudged(source: string): boolean {
  const gates = properties(source, "publicUpstream").filter((gate) => {
    const owner = gate.parent.parent;
    return (
      ts.isObjectLiteralExpression(owner) &&
      member(owner, "privateUpstream") !== undefined
    );
  });
  return gates.length === 2 && gates.every(judgedByConnection);
}

/**
 * Whether control-host's model list read of a public connection, and of one
 * from before its network was written down, holds off the installation's
 * own addresses.
 */
function modelListJudged(source: string): boolean {
  const lists = properties(source, "publicHttp");
  if (lists.length !== 1) return false;
  const discovery = lists[0]?.parent.parent;
  if (discovery === undefined || !ts.isObjectLiteralExpression(discovery)) {
    return false;
  }
  const isOwn = (node: ts.Expression | undefined) =>
    node !== undefined &&
    ts.isIdentifier(node) &&
    node.text === "installationOwn";
  const pub = callOf(lists[0], "publicConnectionOutbound");
  const legacy = callOf(member(discovery, "http"), "publicConnectionOutbound");
  return isOwn(pub?.arguments[0]) && isOwn(legacy?.arguments[0]);
}

/**
 * Whether the hosts, while untold, are asked again on the watch's timer: a
 * beat built on the health and the first judgment's ask, that judgment built
 * on the same health and the asking, and that beat on a timer.
 */
function hostsAskedOnBeat(source: string): boolean {
  const file = ts.createSourceFile(
    "server.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const judgments = new Set<string>();
  /** Each beat, by the judgment whose ask it runs. */
  const beats = new Map<string, string>();
  const timed = new Set<string>();
  const named = (node: ts.Expression | undefined, name: string) =>
    node !== undefined && ts.isIdentifier(node) && node.text === name;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const judgment = callOf(node.initializer, "createFirstJudgment");
      if (
        named(member(judgment?.arguments[0], "hosts"), "installationHosts") &&
        named(member(judgment?.arguments[0], "health"), "hostsHealth")
      ) {
        judgments.add(node.name.text);
      }
      const beat = callOf(node.initializer, "installationHostsBeat");
      const ask = beat?.arguments[1];
      if (
        named(beat?.arguments[0], "hostsHealth") &&
        ask !== undefined &&
        ts.isPropertyAccessExpression(ask) &&
        ask.name.text === "ask" &&
        ts.isIdentifier(ask.expression)
      ) {
        beats.set(node.name.text, ask.expression.text);
      }
    }
    if (
      ts.isCallExpression(node) &&
      named(node.expression, "setInterval") &&
      node.arguments[0] !== undefined &&
      ts.isArrowFunction(node.arguments[0])
    ) {
      let body = node.arguments[0].body;
      if (ts.isVoidExpression(body)) body = body.expression;
      if (ts.isCallExpression(body) && ts.isIdentifier(body.expression)) {
        timed.add(body.expression.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...beats].some(
    ([beat, judgment]) => timed.has(beat) && judgments.has(judgment),
  );
}

function judgedByConnection(gate: ts.Expression | undefined): boolean {
  const judge = callOf(member(gate, "judge"), "publicUpstreamJudge");
  const network = judge?.arguments[0];
  return (
    network !== undefined &&
    ts.isIdentifier(network) &&
    network.text === "connectionNetwork"
  );
}

describe("the installation's hosts, as server.ts watches them", () => {
  test("while untold they are asked again on the watch's beat", () => {
    expect(hostsAskedOnBeat(server)).toBe(true);
    for (const without of [
      server.replace(
        "setInterval(() => void hostsBeat(), 5_000)",
        "setInterval(() => hostsHealth.tick(), 5_000)",
      ),
      server.replace(
        "createFirstJudgment({\n    hosts: installationHosts,",
        "createFirstJudgment({\n    hosts: async () => null,",
      ),
      server.replace("firstJudgment.ask)", "async () => null)"),
    ]) {
      expect(without).not.toBe(server);
      expect(hostsAskedOnBeat(without)).toBe(false);
    }
  });
});

describe("a server registered as public, as server.ts wires it", () => {
  test("control-host's own requests to it are wired to the public-address judge", () => {
    expect(publicRemoteJudged(server)).toBe(true);
    // The control: the same composition without the judge is told apart.
    const without = server.replace(
      /\n\s*registeredPublic: \{ own: installationOwn \},/,
      "",
    );
    expect(without).not.toBe(server);
    expect(publicRemoteJudged(without)).toBe(false);
  });

  test("a session's tool grant to it is wired to the public-upstream judge", () => {
    expect(grantJudged(server)).toBe(true);
    const without = server.replace(
      /\n\s*publicUpstream: \{ judge: publicUpstreamJudge\(connectionNetwork\) \},/,
      "",
    );
    expect(without).not.toBe(server);
    expect(grantJudged(without)).toBe(false);
  });

  test("a session's model call is wired to the same judge, beside the private gate", () => {
    expect(modelGrantJudged(server)).toBe(true);
    const without = server.replace(
      /\n\s*publicUpstream: \{\n\s*judge: publicUpstreamJudge\(connectionNetwork\),/,
      '\n  publicUpstream: {\n    judge: () => async () => "public" as const,',
    );
    expect(without).not.toBe(server);
    expect(modelGrantJudged(without)).toBe(false);
    expect(grantJudged(without)).toBe(true);
  });

  test("control-host's model list read of it is wired to the public-address judge, a row from before its network too", () => {
    expect(modelListJudged(server)).toBe(true);
    for (const without of [
      server.replace(
        "publicHttp: publicConnectionOutbound(installationOwn),",
        "",
      ),
      server.replace(
        " http: publicConnectionOutbound(installationOwn),",
        " http: publicConnectionOutbound(async () => null),",
      ),
    ]) {
      expect(without).not.toBe(server);
      expect(modelListJudged(without)).toBe(false);
    }
  });
});
