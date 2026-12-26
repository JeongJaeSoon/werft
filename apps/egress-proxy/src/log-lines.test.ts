import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { startLogLines } from "./log-lines.ts";
import { createProxyLogger, proxyIdentity } from "./logger.ts";

test("the proxy's lines reach the authorizer's listener under its token, as they are on stdout", async () => {
  const token = randomBytes(16).toString("hex");
  const asked: { path: string; authorization: string | null; body: string }[] =
    [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      asked.push({
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        body: await request.text(),
      });
      return new Response(null, { status: 204 });
    },
  });
  try {
    const written: string[] = [];
    const lines = startLogLines({
      authorizerUrl: `http://127.0.0.1:${server.port}/authorize`,
      token,
      local: createProxyLogger("info", () => {}),
    });
    const logger = createProxyLogger(
      "info",
      (line) => written.push(line),
      proxyIdentity({ WERFT_VERSION: "1.2.3" }),
      "json",
      (record) => lines.write(record),
    );
    logger.debug("below its level");
    logger.warn("Connection refused", { authorization: `Bearer ${token}` });
    await lines.close(2_000);
    expect(asked).toEqual([
      {
        path: "/egress-logs",
        authorization: `Bearer ${token}`,
        body: `${written[0]}\n`,
      },
    ]);
    expect(asked[0]?.body).not.toContain(token);
  } finally {
    await server.stop(true);
  }
});
