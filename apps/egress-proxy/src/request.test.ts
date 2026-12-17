import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createBodyFramer, parseRequestHead } from "./request.ts";
import {
  type FramedCase,
  framedCases,
  type KeepAliveCase,
  keepAliveCases,
  latin1,
  text,
} from "./test-support/http-framing.ts";

function head(...lines: string[]): string {
  return lines.join("\r\n");
}

describe("parseRequestHead", () => {
  test("CONNECT carries the authority", () => {
    expect(
      parseRequestHead(
        head("CONNECT api.example.com:443 HTTP/1.1", "host: api.example.com"),
      ),
    ).toEqual({
      host: "api.example.com",
      kind: "connect",
      port: 443,
      proxyAuthorization: expect.any(Function),
    });
  });

  test("a CONNECT without a port is refused", () => {
    expect(
      parseRequestHead(head("CONNECT api.example.com HTTP/1.1")),
    ).toMatchObject({ kind: "invalid", status: 400 });
  });

  test("absolute-form is rewritten to origin-form with a fresh Host", () => {
    const parsed = parseRequestHead(
      head(
        "POST http://gateway.test:3000/v1/claim?x=1 HTTP/1.1",
        "Host: proxy-was-told-something-else",
        "Content-Length: 4",
        "Proxy-Connection: keep-alive",
        "Connection: keep-alive",
        "User-Agent: worker",
      ),
    );
    expect(parsed).toMatchObject({
      host: "gateway.test",
      kind: "forward",
      port: 3000,
    });
    if (parsed.kind !== "forward") throw new Error("expected a forward");
    expect(parsed.head).toBe(
      head(
        "POST /v1/claim?x=1 HTTP/1.1",
        "host: gateway.test:3000",
        "content-length: 4",
        "user-agent: worker",
        "",
        "",
      ),
    );
  });

  test("a forward request carries its methods, its path and the path as written", () => {
    expect(
      parseRequestHead(
        head(
          "POST http://a.test/v1/../admin/%2e?q=/x HTTP/1.1",
          "X-HTTP-Method-Override: GET",
          "X-Method-Override:  DELETE ",
        ),
      ),
    ).toMatchObject({
      kind: "forward",
      methods: ["POST", "GET", "DELETE"],
      path: "/admin/",
      rawPath: "/v1/../admin/%2e",
    });
    for (const [target, path, rawPath] of [
      ["http://a.test", "/", "/"],
      ["http://a.test?x=1", "/", "/"],
      ["http://a.test:8080/a//b#f", "/a//b", "/a//b"],
      ["http://a.test\\..\\b", "/b", "\\..\\b"],
    ]) {
      expect(parseRequestHead(head(`GET ${target} HTTP/1.1`))).toMatchObject({
        kind: "forward",
        methods: ["GET"],
        path,
        rawPath,
      });
    }
  });

  test("an absolute URL with no port defaults to 80", () => {
    expect(parseRequestHead(head("GET http://a.test/ HTTP/1.1"))).toMatchObject(
      { host: "a.test", port: 80 },
    );
  });

  test("https absolute-form is refused; that is what CONNECT is for", () => {
    expect(
      parseRequestHead(head("GET https://a.test/ HTTP/1.1")),
    ).toMatchObject({ kind: "invalid", status: 400 });
  });

  test("only /healthz is answered in origin-form", () => {
    expect(parseRequestHead(head("GET /healthz HTTP/1.1"))).toEqual({
      kind: "health",
    });
    expect(parseRequestHead(head("GET /other HTTP/1.1"))).toMatchObject({
      kind: "invalid",
      status: 400,
    });
  });

  test("conflicting or duplicated body framing is refused", () => {
    expect(
      parseRequestHead(
        head(
          "POST http://a.test/ HTTP/1.1",
          "Content-Length: 4",
          "Content-Length: 5",
        ),
      ),
    ).toMatchObject({ kind: "invalid", status: 400 });
    expect(
      parseRequestHead(
        head(
          "POST http://a.test/ HTTP/1.1",
          "Content-Length: 4",
          "Transfer-Encoding: chunked",
        ),
      ),
    ).toMatchObject({ kind: "invalid", status: 400 });
  });

  test("Proxy-Authorization, Proxy-Authenticate and Upgrade are not forwarded", () => {
    const parsed = parseRequestHead(
      head(
        "GET http://a.test/p HTTP/1.1",
        "Proxy-Authorization: Basic c2Vzc2lvbjpyb3V0ZQ==",
        "Proxy-Authenticate: Basic",
        "Upgrade: websocket",
        "X-Keep: yes",
      ),
    );
    if (parsed.kind !== "forward") throw new Error("expected a forward");
    expect(parsed.head).toBe(
      "GET /p HTTP/1.1\r\nhost: a.test\r\nx-keep: yes\r\n\r\n",
    );
    expect(parsed.proxyAuthorization()).toBe("Basic c2Vzc2lvbjpyb3V0ZQ==");
  });

  test("an obs-folded header is refused rather than re-joined", () => {
    expect(
      parseRequestHead(
        head("GET http://a.test/ HTTP/1.1", "X-Thing: one", "  two"),
      ),
    ).toMatchObject({ kind: "invalid", status: 400 });
  });

  test("a non-HTTP/1 request line is refused", () => {
    expect(parseRequestHead(head("GET http://a.test/ HTTP/2"))).toMatchObject({
      kind: "invalid",
      status: 505,
    });
    expect(parseRequestHead(head("nonsense"))).toMatchObject({
      kind: "invalid",
      status: 400,
    });
  });

  test("only an HTTP/1.1 client that says keep-alive, and never close, keeps the connection", () => {
    const keepAlive = (version: string, ...lines: string[]) => {
      const parsed = parseRequestHead(
        head(`GET http://a.test/ ${version}`, ...lines),
      );
      if (parsed.kind !== "forward") throw new Error("expected a forward");
      return parsed.keepAlive;
    };
    expect(keepAlive("HTTP/1.1", "Connection: keep-alive")).toBe(true);
    expect(keepAlive("HTTP/1.1", "Connection: Upgrade, Keep-Alive")).toBe(true);
    // Bun's fetch and node:http send both.
    expect(
      keepAlive(
        "HTTP/1.1",
        "Proxy-Connection: Keep-Alive",
        "Connection: keep-alive",
      ),
    ).toBe(true);
    // HTTP/1.1 defaults to persistent, but curl and git honour close.
    expect(keepAlive("HTTP/1.1")).toBe(false);
    expect(keepAlive("HTTP/1.0", "Connection: keep-alive")).toBe(false);
    expect(keepAlive("HTTP/1.1", "Connection: keep-alive, close")).toBe(false);
    expect(
      keepAlive("HTTP/1.1", "Connection: keep-alive", "Connection: CLOSE"),
    ).toBe(false);
    expect(
      keepAlive(
        "HTTP/1.1",
        "Connection: keep-alive",
        "Proxy-Connection: close",
      ),
    ).toBe(false);
  });

  test("keep-alive is an HTTP/1.1 Connection that says keep-alive, with close in neither Connection nor Proxy-Connection, however the fields are written", () => {
    const keepAliveOf = ({ version, lines }: KeepAliveCase) => {
      const parsed = parseRequestHead(
        head(`GET http://a.test/ ${version}`, ...lines),
      );
      if (parsed.kind !== "forward") throw new Error("expected a forward");
      return parsed.keepAlive;
    };
    const example = (
      version: KeepAliveCase["version"],
      lines: string[],
      keepAlive: boolean,
    ): [KeepAliveCase] => [{ keepAlive, lines, version }];
    assertProperty(
      fc.property(keepAliveCases, (c) => {
        expect(keepAliveOf(c)).toBe(c.keepAlive);
      }),
      {
        examples: [
          example("HTTP/1.1", ["Connection: keep-alive"], true),
          example("HTTP/1.1", ["Connection: Upgrade, Keep-Alive"], true),
          // Bun's fetch and node:http send both.
          example(
            "HTTP/1.1",
            ["Proxy-Connection: Keep-Alive", "Connection: keep-alive"],
            true,
          ),
          // HTTP/1.1 defaults to persistent, but curl and git honour close.
          example("HTTP/1.1", [], false),
          example("HTTP/1.0", ["Connection: keep-alive"], false),
          example("HTTP/1.1", ["Connection: keep-alive, close"], false),
          example(
            "HTTP/1.1",
            ["Connection: keep-alive", "Connection: CLOSE"],
            false,
          ),
          example(
            "HTTP/1.1",
            ["Connection: keep-alive", "Proxy-Connection: close"],
            false,
          ),
        ],
      },
    );
  });

  test("a field that could hide another line from a peer reading LF as an end of line is refused", () => {
    for (const field of [
      // Bare LF: a lenient upstream sees a Transfer-Encoding we never framed by.
      "X-Test: value\nTransfer-Encoding: chunked",
      "X-Test: value\rTransfer-Encoding: chunked",
      "X-Test: nul\u0000",
      // Whitespace before the colon (RFC 9112 §5.1).
      "Content-Length : 4",
      "Bad Name: x",
    ]) {
      expect(
        parseRequestHead(
          head("POST http://a.test/ HTTP/1.1", field, "Content-Length: 4"),
        ),
      ).toMatchObject({ kind: "invalid", status: 400 });
    }
    // The method is forwarded as it came, so it has to be a token.
    expect(
      parseRequestHead(
        head("GET\nTransfer-Encoding:chunked http://a.test/ HTTP/1.1"),
      ),
    ).toMatchObject({ kind: "invalid", status: 400 });
    // Tabs and obs-text are field content, not lines.
    expect(
      parseRequestHead(
        head("GET http://a.test/ HTTP/1.1", "X-Test: a\tb", "X-Name: café"),
      ),
    ).toMatchObject({ kind: "forward" });
  });
});

describe("a request read inside a connection whose TLS the proxy ended", () => {
  const authority = {
    host: "api.example.com",
    port: 443,
    proxyAuthorization: () => "the CONNECT's",
  };
  const read = (...lines: string[]) =>
    parseRequestHead(head(...lines), authority);

  test("an origin-form request is for the authority, with its methods, its path and the path as written", () => {
    const request = read(
      "POST /v1/../items?page=2#top HTTP/1.1",
      "Host: API.example.com",
      "X-HTTP-Method-Override: DELETE",
      "Proxy-Authorization: Basic inside",
      "Connection: keep-alive",
      "Content-Length: 0",
    );
    if (request.kind !== "forward") throw new Error(request.kind);
    expect(request.inspected).toBe(true);
    expect([request.host, request.port]).toEqual(["api.example.com", 443]);
    expect(request.methods).toEqual(["POST", "DELETE"]);
    expect(request.path).toBe("/items");
    expect(request.rawPath).toBe("/v1/../items");
    expect(request.keepAlive).toBe(true);
    expect(request.upgrade).toBeUndefined();
    // The CONNECT's credentials, never a field sent inside the TLS.
    expect(request.proxyAuthorization()).toBe("the CONNECT's");
    // What is sent is what the URL parser made of the target.
    expect(request.head).toBe(
      "POST /items?page=2 HTTP/1.1\r\nhost: api.example.com\r\nx-http-method-override: DELETE\r\ncontent-length: 0\r\n\r\n",
    );
  });

  test("the host field may name the port, and no other host or port", () => {
    expect(read("GET / HTTP/1.1", "host: api.example.com:443").kind).toBe(
      "forward",
    );
    for (const host of [
      "other.example.com",
      "api.example.com:8443",
      "api.example.com.",
      "api.example.com@other.example.com",
    ]) {
      expect(read("GET / HTTP/1.1", `host: ${host}`)).toEqual({
        kind: "invalid",
        status: 403,
        reason: "egress denied: the host field is not the CONNECT authority",
      });
    }
  });

  test("no host field, or two, is refused", () => {
    for (const request of [
      read("GET / HTTP/1.1"),
      read("GET / HTTP/1.1", "host: api.example.com", "host: api.example.com"),
    ]) {
      expect(request).toEqual({
        kind: "invalid",
        status: 400,
        reason: "one host field is required",
      });
    }
  });

  test("a target that is no path stays with the authority or is refused", () => {
    for (const line of [
      "GET https://other.example.com/ HTTP/1.1",
      "GET other.example.com/ HTTP/1.1",
      "OPTIONS * HTTP/1.1",
      "CONNECT other.example.com:443 HTTP/1.1",
    ]) {
      expect(read(line, "host: api.example.com")).toEqual({
        kind: "invalid",
        status: 400,
        reason: "only origin-form requests are read here",
      });
    }
    // A path that reads like another authority is a path on this one.
    const request = read(
      "GET //other.example.com/x HTTP/1.1",
      "host: api.example.com",
    );
    if (request.kind !== "forward") throw new Error(request.kind);
    expect(request.host).toBe("api.example.com");
    expect(request.head).toStartWith(
      "GET //other.example.com/x HTTP/1.1\r\nhost: api.example.com\r\n",
    );
  });

  test("a request that asks to leave HTTP says so, and its upgrade is not sent on", () => {
    const request = read(
      "GET /socket HTTP/1.1",
      "host: api.example.com",
      "connection: Upgrade",
      "upgrade: websocket",
    );
    if (request.kind !== "forward") throw new Error(request.kind);
    expect(request.upgrade).toBe(true);
    expect(request.head).toBe(
      "GET /socket HTTP/1.1\r\nhost: api.example.com\r\n\r\n",
    );
  });

  test("a body's framing is held to as a plain request's is", () => {
    expect(
      read(
        "POST / HTTP/1.1",
        "host: api.example.com",
        "content-length: 1",
        "transfer-encoding: chunked",
      ),
    ).toEqual({
      kind: "invalid",
      status: 400,
      reason: "both transfer-encoding and content-length",
    });
  });

  test("a port other than 443 is named to the upstream", () => {
    const request = parseRequestHead(
      head("GET / HTTP/1.1", "host: api.example.com:8443"),
      { ...authority, port: 8443 },
    );
    if (request.kind !== "forward") throw new Error(request.kind);
    expect(request.head).toBe(
      "GET / HTTP/1.1\r\nhost: api.example.com:8443\r\n\r\n",
    );
  });
});

describe("request body framing", () => {
  const bodyOf = (...lines: string[]) =>
    parseRequestHead(head("POST http://a.test/ HTTP/1.1", ...lines));

  test("the head says where the body ends, and no framing means no body", () => {
    expect(bodyOf("Content-Length: 12")).toMatchObject({
      body: { bytes: 12, kind: "length" },
    });
    expect(bodyOf("Transfer-Encoding: Chunked")).toMatchObject({
      body: { kind: "chunked" },
    });
    expect(bodyOf()).toMatchObject({ body: { bytes: 0, kind: "length" } });
  });

  test("two equal Content-Length lines are refused", () => {
    expect(bodyOf("Content-Length: 4", "Content-Length: 4")).toEqual({
      kind: "invalid",
      reason: "duplicate content-length",
      status: 400,
    });
  });

  test("chunked is the last transfer coding or the request is refused", () => {
    expect(bodyOf("Transfer-Encoding: chunked, gzip")).toEqual({
      kind: "invalid",
      reason: "only chunked transfer-encoding is proxied",
      status: 501,
    });
  });

  test.each([
    ["Content-Length: +4", 400],
    ["Content-Length: 4, 4", 400],
    ["Content-Length: 99999999999999999999", 400],
    ["Transfer-Encoding: gzip, chunked", 501],
  ])("%s is refused", (line, status) => {
    expect(bodyOf(line)).toMatchObject({ kind: "invalid", status });
  });

  test("a body ends where its framing says, however the bytes are cut, and every byte after it is dropped", () => {
    const chunked = (body: string, next: string, cuts: number[]) =>
      [{ body, cuts, framing: { kind: "chunked" }, next }] as [FramedCase];
    const length = (body: string, next: string, cuts: number[]) =>
      [
        { body, cuts, framing: { bytes: body.length, kind: "length" }, next },
      ] as [FramedCase];
    // A chunk with an extension, then a trailer.
    const body = "5;ext=1\r\nhello\r\n6\r\n world\r\n0\r\nx-sum: 1\r\n\r\n";
    const next = "GET http://b.test/ HTTP/1.1\r\n\r\n";
    assertProperty(
      fc.property(framedCases, ({ body, cuts, framing, next }) => {
        const all = body + next;
        const framer = createBodyFramer(framing);
        let start = 0;
        for (const end of [...[...cuts].sort((a, b) => a - b), all.length]) {
          const piece = framer.take(latin1(all.slice(start, end)));
          if ("error" in piece) throw new Error(piece.error);
          expect(text(piece.forward)).toBe(body.slice(start, end));
          expect(piece.dropped).toBe(
            Math.max(0, end - Math.max(start, body.length)),
          );
          expect(framer.complete).toBe(end >= body.length);
          start = end;
        }
      }),
      {
        examples: [
          // In the middle of a CRLF.
          chunked(body, next, [8]),
          // Inside a chunk-size line.
          chunked(body, next, [3]),
          // Between the last chunk and its trailer.
          chunked(body, next, [30]),
          chunked(body, next, [3, 8, 30, 41]),
          chunked("0\r\n\r\n", next, [1]),
          length("hello", "GET http://b.test/more", [3, 23]),
          length("", next, [0]),
        ],
      },
    );
  });

  test("a chunk-data terminator whose LF is wrong is an error", () => {
    const wrong = (bytes: string) =>
      createBodyFramer({ kind: "chunked" }).take(latin1(bytes));
    expect(wrong("2\r\nab\rX")).toEqual({
      error: "chunk data not followed by CRLF",
    });
    expect(wrong("2\r\nab\r\r")).toEqual({
      error: "chunk data not followed by CRLF",
    });
  });

  test("a chunk size of more than twelve hex digits is refused", () => {
    const sized = (digits: string) =>
      createBodyFramer({ kind: "chunked" }).take(latin1(`${digits}\r\nx`));
    expect(sized("1000000000000")).toEqual({ error: "malformed chunk size" });
    expect(sized("000000000001")).toEqual({
      dropped: 0,
      forward: latin1("000000000001\r\nx"),
    });
  });

  test("a chunk-size line ends in CRLF, and a bare LF is refused", () => {
    expect(
      createBodyFramer({ kind: "chunked" }).take(latin1("5\nhello\r\n")),
    ).toEqual({ error: "malformed chunk size" });
  });

  test.each([
    ["zz\r\n", "malformed chunk size"],
    ["2\r\nabXY", "chunk data not followed by CRLF"],
    [`${"1".repeat(5000)}`, "chunk line is too long"],
    [`0\r\n${"x-pad: a\r\n".repeat(2000)}`, "chunked trailer is too large"],
    // The next request dressed as a trailer.
    ["0\r\nGET /secret HTTP/1.1\r\n", "malformed chunked trailer field"],
    ["0\r\nx-sum: 1\r\n  folded\r\n", "malformed chunked trailer field"],
  ])("a malformed chunked body is an error: %#", (bytes, error) => {
    const framer = createBodyFramer({ kind: "chunked" });
    expect(framer.take(new TextEncoder().encode(bytes as string))).toEqual({
      error: error as string,
    });
  });
});
