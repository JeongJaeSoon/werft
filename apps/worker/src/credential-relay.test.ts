import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { startReadingUpstream } from "@werft-ai/testkit/fakes/reading-upstream";
import { CredentialRelay } from "./credential-relay.ts";

const MIB = 1024 * 1024;

test("a push past what a server takes by default goes on whole, without waiting for its end", async () => {
  const proxy = startReadingUpstream();
  const relay = new CredentialRelay(proxy.url);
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
            if (sent === 1) await proxy.started;
            if (sent === 160) return controller.close();
            sent += 1;
            controller.enqueue(block);
          },
        }),
      },
    );
    expect(await answer.text()).toBe("taken");
    expect(proxy.bytesRead()).toBe(160 * MIB);
  } finally {
    relay.stop();
    await proxy.stop();
  }
}, 30_000);
