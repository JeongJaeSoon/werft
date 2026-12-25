import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { CredentialRelay } from "./credential-relay.ts";

const MIB = 1024 * 1024;

test("a push past what a server takes by default goes on whole, without waiting for its end", async () => {
  let read = 0;
  const started = Promise.withResolvers<void>();
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    async fetch(request) {
      for await (const part of request.body ?? []) {
        read += part.byteLength;
        started.resolve();
      }
      return new Response("taken");
    },
  });
  const relay = new CredentialRelay(proxy.url.href);
  try {
    const origin = relay.originFor(randomBytes(32).toString("base64url"));
    const block = new Uint8Array(MIB);
    let sent = 0;
    const answer = await fetch(
      `${origin}/repository/app/.git/git-receive-pack`,
      {
        method: "POST",
        body: new ReadableStream({
          async pull(controller) {
            if (sent === 1) await started.promise;
            if (sent === 160) return controller.close();
            sent += 1;
            controller.enqueue(block);
          },
        }),
      },
    );
    expect(await answer.text()).toBe("taken");
    expect(read).toBe(160 * MIB);
  } finally {
    relay.stop();
    await proxy.stop(true);
  }
}, 30_000);
