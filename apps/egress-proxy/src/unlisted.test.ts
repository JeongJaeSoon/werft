import { describe, expect, test } from "bun:test";
import { agentError } from "@werft-ai/contracts/agent-error";
import type { ForwardAllow } from "./forward-allow.ts";
import type { ProxyLogger } from "./logger.ts";
import { NOT_ALLOWLISTED } from "./policy.ts";
import { createUnlisted } from "./unlisted.ts";

function unlistedAsking(reason = "not_listed") {
  const asked: string[] = [];
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const logger: ProxyLogger = { debug: log, error: log, info: log, warn: log };
  const forwardAllow = {
    async ask(question) {
      asked.push(question.client);
      return { kind: "deny", reason };
    },
  } as Pick<ForwardAllow, "ask"> as ForwardAllow;
  const unlisted = createUnlisted({
    logger,
    resolve: async () => [],
    forwardAllow,
  });
  const ask = (client: string) =>
    unlisted(
      {
        kind: "connect",
        host: "api.example.com",
        port: 443,
        proxyAuthorization: () => undefined,
      },
      { allowed: false, failure: "denied", reason: NOT_ALLOWLISTED },
      `egress-trace-${crypto.randomUUID()}`,
      agentError("ADDRESS_NOT_ALLOWED", { fill: { host: "api.example.com" } }),
      client,
      () => 1_000,
    );
  return { ask, asked, lines };
}

describe("a destination off the lists", () => {
  test("a connection with no peer address is not asked about and opens nothing", async () => {
    const { ask, asked, lines } = unlistedAsking();
    for (const client of ["", undefined as unknown as string]) {
      expect(await ask(client)).toMatchObject({ kind: "reply", status: 503 });
    }
    expect(asked).toEqual([]);
    expect(lines).toContain("Forward allow list not asked: no peer address");
    expect((await ask("172.30.4.7")).kind).toBe("reply");
    expect(asked).toEqual(["172.30.4.7"]);
  });

  test.each([
    ["credential_route", "address_own_route"],
    ["not_listed", "address_not_allowed"],
    ["stale", "address_not_allowed"],
  ])("refused as %s, it is told %s", async (reason, code) => {
    const answer = await unlistedAsking(reason).ask("172.30.4.7");
    if (answer.kind !== "reply") throw new Error("it was opened");
    expect(answer).toMatchObject({ status: 403, error: { code } });
    expect(answer.message.includes("do not allow a connection")).toBe(
      code !== "address_own_route",
    );
  });
});
