import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  Agent,
  createServer,
  type IncomingMessage,
  type Server,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { HttpRequest } from "@smithy/core/protocols";
import { BoundedNodeHttpHandler, S3_REQUEST_BOUNDS } from "./s3.ts";

/**
 * What this pins down: the response guard listens for `data` on the socket,
 * and a keep-alive socket outlives the response. Under Bun 1.4 the body no
 * longer points at its socket once the response is over, so a listener taken
 * off "the body's socket" at that point is taken off nothing and stays on the
 * pooled socket, one more for every request it serves. Take the socket from
 * the handler's own hand and every test here goes red.
 */
describe("the S3 response guard on a keep-alive socket", () => {
  let server: Server;
  let agent: Agent;
  let handler: BoundedNodeHttpHandler;
  let port = 0;

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (request.url === "/cut") {
        // Headers and a first chunk, then the connection drops.
        response.writeHead(200, { "content-length": "100" });
        response.write("0123456789");
        setTimeout(() => request.socket.destroy(), 20);
        return;
      }
      if (request.url === "/hang") {
        response.writeHead(200, { "content-length": "100" });
        response.write("0123456789");
        return;
      }
      response.writeHead(200, { "content-length": "5" });
      response.end("hello");
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    port = (server.address() as AddressInfo).port;
    agent = new Agent({ keepAlive: true, maxSockets: 1 });
    handler = new BoundedNodeHttpHandler({
      ...S3_REQUEST_BOUNDS,
      httpAgent: agent,
    });
  });

  afterAll(() => {
    agent.destroy();
    server.closeAllConnections();
    server.close();
  });

  async function send(path: string): Promise<{
    body: IncomingMessage;
    socket: Socket;
    listenersAtHeaders: number;
  }> {
    const { response } = await handler.handle(
      new HttpRequest({
        headers: {},
        hostname: "127.0.0.1",
        method: "GET",
        path,
        port,
        protocol: "http:",
      }),
    );
    const body = response.body as IncomingMessage;
    return {
      body,
      listenersAtHeaders: body.socket.listenerCount("data"),
      socket: body.socket,
    };
  }

  function over(body: IncomingMessage): Promise<void> {
    return new Promise((resolve) => {
      body.on("error", () => undefined);
      body.once("close", resolve);
    });
  }

  test("does not add a data listener to the socket for every request it serves", async () => {
    const sockets = new Set<Socket>();
    const counts: number[] = [];

    for (let request = 0; request < 20; request += 1) {
      const { body, socket } = await send("/");
      sockets.add(socket);
      const finished = over(body);
      body.resume();
      await finished;
      counts.push(socket.listenerCount("data"));
    }

    // One socket served all of them, or the count below says nothing.
    expect(sockets.size).toBe(1);
    expect(counts.at(-1)).toBe(counts[0]);
  });

  test("takes its listener off the socket when the peer drops the response", async () => {
    const { body, socket, listenersAtHeaders } = await send("/cut");
    const finished = over(body);
    body.resume();
    await finished;

    expect(socket.listenerCount("data")).toBeLessThan(listenersAtHeaders);
  });

  test("takes its listener off the socket when the reader gives the response up", async () => {
    const { body, socket, listenersAtHeaders } = await send("/hang");
    const finished = over(body);
    body.destroy();
    await finished;

    expect(socket.listenerCount("data")).toBeLessThan(listenersAtHeaders);
  });
});
