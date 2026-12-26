import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import {
  failedBeforeRequest,
  unanswered,
  upstreamExchange,
  wroteNothing,
} from "@werft-ai/system/upstream-http";

/** A server that answers every connection with the bytes it is given. */
function raw(
  answer: (socket: Socket, request: string) => void,
): Promise<{ port: number; requests: string[] }> {
  const requests: string[] = [];
  const server = createServer((socket) => {
    let seen = "";
    socket.on("data", (chunk) => {
      seen += chunk.toString("latin1");
      const end = seen.indexOf("\r\n\r\n");
      if (end < 0) return;
      const length = /content-length: (\d+)/i.exec(seen)?.[1];
      if (seen.length < end + 4 + Number(length ?? 0)) return;
      requests.push(seen);
      answer(socket, seen);
    });
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : 0,
        requests,
      });
    });
  });
}

// Read by hand: `expect(response.text()).rejects` crashes Bun 1.3.11's test
// runner (segfault) when the body stream errors.
async function failureOf(response: Response): Promise<string> {
  try {
    await response.text();
    return "no failure";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function call(port: number, init: { method?: string; body?: string } = {}) {
  return upstreamExchange(
    { address: "127.0.0.1", port, tls: null },
    {
      method: init.method ?? "POST",
      target: "/v1/messages?beta=true",
      headers: [
        ["host", "upstream.test"],
        ["content-length", "999"],
        ["x-api-key", "k"],
      ],
      body: init.body === undefined ? null : Buffer.from(init.body),
      signal: AbortSignal.timeout(5_000),
    },
  );
}

describe("upstreamExchange", () => {
  test("writes one framed request and reads a sized body", async () => {
    const up = await raw((socket) =>
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 5\r\nx-a: 1\r\n\r\nhello"),
    );
    const response = await call(up.port, { body: "{}" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-a")).toBe("1");
    expect(await response.text()).toBe("hello");
    const [request] = up.requests;
    expect(request).toStartWith("POST /v1/messages?beta=true HTTP/1.1\r\n");
    // Its own framing, not the caller's stale length.
    expect(request).toContain("content-length: 2\r\n");
    expect(request).not.toContain("999");
    expect(request).toContain("connection: close\r\n");
    expect(request).toEndWith("\r\n\r\n{}");
  });

  test("a body larger than one write slice arrives whole and in order", async () => {
    const up = await raw((socket) =>
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok"),
    );
    const large = Array.from({ length: 300_000 }, (_, i) =>
      String.fromCharCode(97 + (i % 26)),
    ).join("");
    const response = await call(up.port, { body: large });
    expect(await response.text()).toBe("ok");
    const [request] = up.requests;
    expect(request).toContain(`content-length: ${large.length}\r\n`);
    expect(request?.endsWith(`\r\n\r\n${large}`)).toBe(true);
  });

  test("a stream of no known length goes chunked, and an empty piece of it does not end it", async () => {
    const up = await raw((socket, request) => {
      if (!request.endsWith("\r\n0\r\n\r\n")) return;
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
    });
    const pieces = ["abc", "", "0123456789abcdef"];
    const response = await upstreamExchange(
      { address: "127.0.0.1", port: up.port, tls: null },
      {
        method: "POST",
        target: "/git-receive-pack",
        headers: [["host", "upstream.test"]],
        body: {
          stream: new ReadableStream({
            pull(controller) {
              const piece = pieces.shift();
              if (piece === undefined) controller.close();
              else controller.enqueue(Buffer.from(piece));
            },
          }),
          length: null,
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
    expect(await response.text()).toBe("ok");
    const request = up.requests.at(-1);
    expect(request).toContain("transfer-encoding: chunked\r\n");
    expect(request).not.toContain("content-length");
    expect(request).toEndWith(
      "\r\n\r\n3\r\nabc\r\n10\r\n0123456789abcdef\r\n0\r\n\r\n",
    );
  });

  test("decodes a chunked body across writes and skips an interim head", async () => {
    const up = await raw((socket) => {
      socket.write("HTTP/1.1 100 Continue\r\n\r\n");
      socket.write("HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r");
      setTimeout(() => socket.end("\nabc\r\n2;x=y\r\nde\r\n0\r\n\r\n"), 10);
    });
    const response = await call(up.port);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("abcde");
  });

  test("reads to the close when there is neither length nor chunking", async () => {
    const up = await raw((socket) =>
      socket.end("HTTP/1.1 200 OK\r\n\r\nuntil the end"),
    );
    expect(await (await call(up.port)).text()).toBe("until the end");
  });

  test("a body cut short errors the stream, not ends it", async () => {
    const up = await raw((socket) =>
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\nshort"),
    );
    expect(await failureOf(await call(up.port))).toContain(
      "ended before its length",
    );
    const chunked = await raw((socket) =>
      socket.end("HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\nzz\r\n"),
    );
    expect(await failureOf(await call(chunked.port))).toContain(
      "malformed chunked body",
    );
  });

  test("a streamed body that fails once the upstream has answered leaves the answer whole", async () => {
    const server = createServer((socket) => {
      socket.once("data", () => {
        socket.write("HTTP/1.1 200 OK\r\ncontent-length: 5\r\n\r\nhel");
        setTimeout(() => socket.end("lo"), 300);
      });
      socket.on("error", () => {});
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        setTimeout(() => controller.error(new Error("body stalled")), 100);
      },
    });
    const response = await upstreamExchange(
      { address: "127.0.0.1", port, tls: null },
      {
        method: "PUT",
        target: "/bucket/key",
        headers: [["host", "upstream.test"]],
        body: { stream, length: 10 },
        signal: AbortSignal.timeout(5_000),
      },
    );
    expect(response.status).toBe(200);
    // Read by hand, as in `failureOf`: the text, or what failed it.
    const text = await response.text().catch((error: Error) => error.message);
    expect(text).toBe("hello");
  });

  test("a head that is malformed, unbounded or never comes is refused", async () => {
    const junk = await raw((socket) => socket.end("SMTP ready\r\n\r\n"));
    await expect(call(junk.port)).rejects.toThrow("malformed response head");
    const huge = await raw((socket) =>
      socket.end(`HTTP/1.1 200 OK\r\nx: ${"a".repeat(70 * 1024)}\r\n\r\n`),
    );
    await expect(call(huge.port)).rejects.toThrow("exceeded 64 KiB");
    const silent = await raw((socket) => socket.end());
    await expect(call(silent.port)).rejects.toThrow("closed before");
  });

  test("an abort mid-body ends the stream with the reason", async () => {
    const up = await raw((socket) =>
      socket.write(
        "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n1\r\na\r\n",
      ),
    );
    const controller = new AbortController();
    const response = await upstreamExchange(
      { address: "127.0.0.1", port: up.port, tls: null },
      {
        method: "GET",
        target: "/",
        headers: [["host", "upstream.test"]],
        body: null,
        signal: controller.signal,
      },
    );
    const reader = response.body?.getReader();
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("a");
    controller.abort(new Error("grant ended"));
    await expect(reader?.read()).rejects.toThrow("grant ended");
  });
});

describe("what a failed exchange had written", () => {
  function cancelled(
    port: number,
    tls: { serverName: string } | null,
    signal: AbortSignal,
  ): Promise<unknown> {
    return upstreamExchange(
      { address: "127.0.0.1", port, tls },
      {
        method: "POST",
        target: "/v1/messages",
        headers: [["host", "upstream.test"]],
        body: Buffer.from("{}"),
        signal,
      },
    ).catch((error: unknown) => error);
  }

  test("a call cancelled before it came in wrote nothing, and is no reason to dial again", async () => {
    const error = await cancelled(9, null, AbortSignal.abort());
    expect(wroteNothing(error)).toBe(true);
    expect(failedBeforeRequest(error)).toBe(false);
  });

  test("a call cancelled during the TLS handshake wrote nothing", async () => {
    // Takes the connection and never answers the client's hello.
    const sockets: Socket[] = [];
    const stalled = createServer((socket) => sockets.push(socket));
    servers.push(stalled);
    const port = await new Promise<number>((resolve) =>
      stalled.listen(0, "127.0.0.1", () => {
        const address = stalled.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      }),
    );
    const cut = new AbortController();
    const failing = cancelled(
      port,
      { serverName: "upstream.test" },
      cut.signal,
    );
    while (sockets.length === 0) await Bun.sleep(10);
    cut.abort(new Error("cut in the handshake"));
    const error = await failing;
    for (const socket of sockets) socket.destroy();
    expect(wroteNothing(error)).toBe(true);
    expect(failedBeforeRequest(error)).toBe(false);
  });

  test("a call cancelled once its request was written may have been billed", async () => {
    const up = await raw(() => {});
    const cut = new AbortController();
    const failing = cancelled(up.port, null, cut.signal);
    while (up.requests.length === 0) await Bun.sleep(10);
    cut.abort(new Error("cut after the request"));
    expect(wroteNothing(await failing)).toBe(false);
  });
});

describe("what is asked once the connection stands", () => {
  /** A server that counts its connections and the bytes each sent it. */
  function counting(): Promise<{
    port: number;
    connections: () => number;
    bytes: () => number;
  }> {
    let connections = 0;
    let bytes = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.on("error", () => {});
      socket.on("data", (chunk) => {
        bytes += Buffer.byteLength(chunk);
        socket.end("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
      });
    });
    servers.push(server);
    return new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve({
          port: typeof address === "object" && address ? address.port : 0,
          connections: () => connections,
          bytes: () => bytes,
        });
      });
    });
  }
  const asked = (
    port: number,
    beforeRequest: () => Promise<void>,
    signal = AbortSignal.timeout(5_000),
    body: Parameters<typeof upstreamExchange>[1]["body"] = Buffer.from("{}"),
  ) =>
    upstreamExchange(
      { address: "127.0.0.1", port, tls: null, beforeRequest },
      {
        method: "POST",
        target: "/mcp",
        headers: [
          ["host", "upstream.test"],
          ["authorization", "Bearer k"],
        ],
        body,
        signal,
      },
    );
  const until = async (done: () => boolean) => {
    const deadline = Date.now() + 3_000;
    while (!done()) {
      if (Date.now() > deadline) throw new Error("not reached in 3s");
      await Bun.sleep(5);
    }
  };

  test("it is asked with the connection up and no byte written, and the request goes out once it passes", async () => {
    const up = await counting();
    let pass: () => void = () => {};
    const seenAtAsk: { connections: number; bytes: number }[] = [];
    const exchange = asked(up.port, async () => {
      await until(() => up.connections() === 1);
      seenAtAsk.push({ connections: up.connections(), bytes: up.bytes() });
      await new Promise<void>((resolve) => {
        pass = resolve;
      });
    });
    await until(() => seenAtAsk.length === 1);
    await Bun.sleep(30);
    expect(up.bytes()).toBe(0);
    pass();
    expect(await (await exchange).text()).toBe("ok");
    expect(seenAtAsk).toEqual([{ connections: 1, bytes: 0 }]);
    expect(up.bytes()).toBeGreaterThan(0);
  });

  test("refused there, the exchange ends with that refusal and nothing written", async () => {
    const up = await counting();
    const refusal = new Error("the address is the installation's own");
    let failure: unknown = null;
    try {
      await asked(up.port, async () => {
        throw refusal;
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBe(refusal);
    expect(wroteNothing(failure)).toBe(true);
    // Not a failure to connect: nothing says to dial again.
    expect(failedBeforeRequest(failure)).toBe(false);
    await Bun.sleep(30);
    expect(up.connections()).toBe(1);
    expect(up.bytes()).toBe(0);
  });

  test("a connection that never stands is asked nothing", async () => {
    // A port nothing listens on: taken, then let go.
    const gone = await counting();
    await new Promise<void>((closed) => {
      const server = servers.pop();
      server?.close(() => closed());
    });
    let asks = 0;
    let failure: unknown = null;
    try {
      await asked(gone.port, async () => {
        asks += 1;
      });
    } catch (error) {
      failure = error;
    }
    expect(failedBeforeRequest(failure)).toBe(true);
    expect(asks).toBe(0);
  });

  test("an exchange that ended while it was asked writes nothing and reads none of its body, though the answer then passes", async () => {
    const up = await counting();
    const stop = new AbortController();
    let pass: () => void = () => {};
    let asking = false;
    let read = 0;
    const exchange = asked(
      up.port,
      () =>
        new Promise<void>((resolve) => {
          asking = true;
          pass = resolve;
        }),
      stop.signal,
      {
        stream: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              read += 1;
              controller.enqueue(new TextEncoder().encode("{}"));
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
        length: 2,
      },
    );
    let failure: unknown = null;
    exchange.catch((error: unknown) => {
      failure = error;
    });
    await until(() => asking);
    stop.abort(new Error("the worker hung up"));
    await until(() => failure !== null);
    pass();
    await Bun.sleep(30);
    expect(wroteNothing(failure)).toBe(true);
    expect(up.bytes()).toBe(0);
    expect(read).toBe(0);
  });
});

describe("unanswered", () => {
  const withCode = (code: string) =>
    Object.assign(new Error(`write ${code}`), { code });

  // EPIPE is what Node raises when the upstream closes while the request body
  // is still being written; Bun reports that as ECONNRESET, so no socket test
  // here can make it.
  test("a connection that failed or was cut before any response head has no answer", () => {
    for (const code of [
      "ECONNREFUSED",
      "ENOTFOUND",
      "EAI_AGAIN",
      "ETIMEDOUT",
      "EHOSTUNREACH",
      "ENETUNREACH",
      "ECONNRESET",
      "EPIPE",
    ]) {
      expect([code, unanswered(withCode(code))]).toEqual([code, true]);
    }
  });

  test("the exchange's deadline before a head has no answer", () => {
    const late = Object.assign(new Error("late"), { name: "TimeoutError" });
    expect(unanswered(late)).toBe(true);
  });

  test("anything else is not taken for no answer", () => {
    expect([
      unanswered(new Error("upstream sent a malformed response")),
      unanswered(withCode("EACCES")),
      unanswered("ECONNRESET"),
      unanswered(null),
    ]).toEqual([false, false, false, false]);
  });
});
