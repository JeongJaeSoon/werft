import { afterEach, describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import ts from "typescript";
import { createProxyLogger } from "./logger.ts";
import { type EgressProxyServer, startEgressProxy } from "./proxy.ts";
import type { EgressProxyOptions } from "./proxy-options.ts";
import { awaited, later, unawaited } from "./unawaited.ts";

/** What a failure's message quotes, which no line may. */
const HELD = `held-${crypto.randomUUID()}`;
const failure = () => new TypeError(`could not send ${HELD}`);

function listening() {
  const lines: string[] = [];
  return {
    lines,
    logger: createProxyLogger("debug", (line) => lines.push(line)),
    failed: () =>
      lines
        .filter((line) => line.includes("Work in the proxy failed"))
        .map((line) => JSON.parse(line)),
  };
}

const until = async (done: () => boolean) => {
  const end = Date.now() + 2_000;
  while (!done() && Date.now() < end) await Bun.sleep(5);
};

describe("work nothing waits for", () => {
  test("ends what it was for and leaves one line with the failure's name and place, not its words", async () => {
    const { lines, logger, failed } = listening();
    let ended = 0;
    const end = () => {
      ended += 1;
    };
    unawaited(
      logger,
      "thrown",
      () => {
        throw failure();
      },
      end,
    );
    unawaited(logger, "rejected", () => Promise.reject(failure()), end);
    later(logger, "later", 1, end, async () => {
      throw failure();
    });
    unawaited(logger, "fine", async () => {}, end);
    await until(() => ended === 3);
    await Bun.sleep(5);
    expect(ended).toBe(3);
    expect(failed().map(({ level, fields }) => [level, fields.work])).toEqual([
      ["error", "thrown"],
      ["error", "rejected"],
      ["error", "later"],
    ]);
    for (const { fields } of failed()) {
      expect(fields).toMatchObject({
        error: "TypeError",
        at: expect.stringMatching(/^unawaited\.test\.ts:\d+:\d+$/),
      });
    }
    expect(lines.join("\n")).not.toContain(HELD);
  });

  test("ends it though the line cannot be written", async () => {
    let ended = false;
    const broken = createProxyLogger("info", () => {
      throw new Error("no stdout");
    });
    unawaited(
      broken,
      "x",
      () => Promise.reject(failure()),
      () => {
        ended = true;
      },
    );
    await until(() => ended);
    expect(ended).toBe(true);
    await Bun.sleep(5);
  });

  test("a send that fails is over for a drain, and never rejects", async () => {
    const { logger, failed } = listening();
    const sending = new Set<Promise<void>>();
    const send = awaited(logger, "report", sending, async () => {
      throw failure();
    });
    const sent = send();
    expect(sending.size).toBe(1);
    await sent;
    expect(sending.size).toBe(0);
    expect(failed()).toHaveLength(1);
  });
});

describe("a failure in one connection", () => {
  const stops: Array<() => void> = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  /** Sends `text`; what came back, once the proxy ended the connection. */
  async function ask(proxy: EgressProxyServer, text: string): Promise<string> {
    let heard = "";
    const { promise, resolve } = Promise.withResolvers<void>();
    await Bun.connect({
      hostname: "127.0.0.1",
      port: proxy.port,
      socket: {
        open: (socket) => void socket.write(text),
        data(_socket, chunk) {
          heard += new TextDecoder().decode(chunk);
        },
        close: () => resolve(),
        error: () => resolve(),
      },
    });
    const ended = await Promise.race([
      promise.then(() => true),
      Bun.sleep(3_000).then(() => false),
    ]);
    return ended ? heard : `still open: ${heard}`;
  }

  const get = (host: string) =>
    `GET http://${host}/${HELD} HTTP/1.1\r\nhost: ${host}\r\nx-key: ${HELD}\r\nconnection: close\r\n\r\n`;

  /** Answered without going anywhere, once it holds a slot. */
  const MALFORMED = "GET / HTTP/1.1\r\n\r\n";

  async function proxyWith(options: Partial<EgressProxyOptions>) {
    const told = listening();
    const proxy = await startEgressProxy({
      hostname: "127.0.0.1",
      port: 0,
      logger: told.logger,
      policy: { allow: [], allowPrivate: [] },
      selfAddresses: () => [],
      ...options,
    });
    stops.push(() => proxy.stop());
    return { ...told, proxy };
  }

  test("while its request is handed on: it is answered 502, and the slot it held serves the next", async () => {
    const { proxy, failed, lines } = await proxyWith({
      maxConnections: 1,
      forwardAllow: {
        markAt: () => {
          throw failure();
        },
        mark: () => {
          throw failure();
        },
      } as unknown as NonNullable<EgressProxyOptions["forwardAllow"]>,
      policy: {
        allow: [{ host: "listed.test", port: 80 }],
        allowPrivate: [],
      },
      resolve: async () => ["93.184.216.34"],
    });
    expect(await ask(proxy, get("listed.test"))).toStartWith("HTTP/1.1 502 ");
    // One slot in all, so this is served only if the failed one gave it back.
    expect(await ask(proxy, MALFORMED)).toStartWith("HTTP/1.1 400 ");
    expect(failed().map(({ fields }) => fields.work)).toEqual(["dispatch"]);
    expect(lines.join("\n")).not.toContain(HELD);
  });

  test("while it is let in: it is answered 502, and those before it stay", async () => {
    const told = listening();
    const { proxy } = await proxyWith({
      maxConnections: 1,
      logger: {
        ...told.logger,
        warn(message, fields) {
          if (message.startsWith("Refusing connection")) throw failure();
          told.logger.warn(message, fields);
        },
      },
    });
    let answered = "";
    const quiet = () =>
      Bun.connect({
        hostname: "127.0.0.1",
        port: proxy.port,
        socket: {
          data(_socket, chunk) {
            answered += new TextDecoder().decode(chunk);
          },
        },
      });
    const open = await quiet();
    await Bun.sleep(20);
    const waiting = await quiet();
    await Bun.sleep(20);
    expect(await ask(proxy, MALFORMED)).toStartWith("HTTP/1.1 502 ");
    expect(told.failed().map(({ fields }) => fields.work)).toEqual([
      "admission",
    ]);
    expect(told.lines.join("\n")).not.toContain(HELD);
    expect(answered).toBe("");
    open.write(MALFORMED);
    await until(() => answered !== "");
    expect(answered).toStartWith("HTTP/1.1 400 ");
    waiting.end();
  });
});

/** What waits for a promise itself: `awaited`'s sends never reject. */
const NEVER_REJECT = ["reportUsage", "toLedger"];

/** Where a promise is started and nothing takes its failure. */
function unwaited(files: string[], options: ts.CompilerOptions): string[] {
  const program = ts.createProgram(files, options);
  const checker = program.getTypeChecker();
  const isPromise = (type: ts.Type): boolean =>
    type.isUnion()
      ? type.types.some(isPromise)
      : type.getProperty("then") !== undefined;
  /** Its last word is a `catch`, or a `then` told of the failure too. */
  const taken = (node: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(node)) return taken(node.expression);
    if (!ts.isCallExpression(node)) return false;
    if (ts.isIdentifier(node.expression))
      return NEVER_REJECT.includes(node.expression.text);
    if (!ts.isPropertyAccessExpression(node.expression)) return false;
    const { name, expression } = node.expression;
    if (name.text === "finally") return taken(expression);
    return (
      name.text === "catch" ||
      (name.text === "then" && node.arguments.length === 2)
    );
  };
  const found: string[] = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (source === undefined) throw new Error(`${file} was not read`);
    const tell = (node: ts.Node) => {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${relative(import.meta.dir, file)}:${line + 1}`);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isExpressionStatement(node) || ts.isVoidExpression(node)) {
        const { expression } = node;
        // One put in a variable is that variable's to wait for.
        const kept =
          ts.isBinaryExpression(expression) &&
          expression.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          expression.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
        if (
          !kept &&
          !ts.isAwaitExpression(expression) &&
          isPromise(checker.getTypeAtLocation(expression)) &&
          !taken(expression)
        )
          tell(node);
      }
      // One handed to what drops its answer: a timer's or an event's callback.
      if (ts.isCallExpression(node)) {
        const called = checker.getResolvedSignature(node);
        node.arguments.forEach((given, at) => {
          const wanted = called?.parameters[at];
          if (wanted === undefined) return;
          const drops = checker
            .getNonNullableType(checker.getTypeOfSymbolAtLocation(wanted, node))
            .getCallSignatures()
            .some(
              (one) => (one.getReturnType().flags & ts.TypeFlags.Void) !== 0,
            );
          const promises = checker
            .getTypeAtLocation(given)
            .getCallSignatures()
            .some((one) => isPromise(one.getReturnType()));
          if (drops && promises) tell(given);
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

const { options } = ts.parseJsonConfigFileContent(
  ts.readConfigFile(join(import.meta.dir, "../tsconfig.json"), ts.sys.readFile)
    .config,
  ts.sys,
  join(import.meta.dir, ".."),
);

test("nothing in the proxy starts a promise without taking its failure: use unawaited.ts", async () => {
  const files = [
    ...new Bun.Glob("**/*.ts").scanSync({
      cwd: import.meta.dir,
      absolute: true,
    }),
  ].filter((file) => !/\.test\.ts$|\/(?:testing|test-support)\//.test(file));
  expect(files.length).toBeGreaterThan(50);
  expect(unwaited(files, options)).toEqual([]);
}, 60_000);

test("the check above sees each way of dropping one", async () => {
  const file = join(import.meta.dir, "testing/dropped-promises.ts");
  const marked = (await Bun.file(file).text())
    .split("\n")
    .flatMap((line, at) =>
      line.includes("// dropped")
        ? [`testing/dropped-promises.ts:${at + 1}`]
        : [],
    );
  expect(marked.length).toBeGreaterThan(4);
  expect(unwaited([file], options)).toEqual(marked);
}, 60_000);
