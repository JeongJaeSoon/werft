import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { startLogLines } from "./log-lines.ts";
import { createProxyLogger, proxyIdentity } from "./logger.ts";

test("the proxy's lines reach the authorizer's listener under its token, as they are on stdout", async () => {
  const token = randomBytes(16).toString("hex");
  const asked: { path: string; authorization: string | null; body: string }[] =
    [];
  const authorizer = startFakeEgressAuthorizer(({ path, headers, body }) => {
    asked.push({ path, authorization: headers.get("authorization"), body });
    return new Response(null, { status: 204 });
  });
  try {
    const written: string[] = [];
    const lines = startLogLines({
      authorizerUrl: `${authorizer.url}/authorize`,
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
    authorizer.stop();
  }
});
