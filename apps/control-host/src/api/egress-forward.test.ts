import { describe, expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import {
  type EgressForwardOutcome,
  type EgressForwardService,
  hashToken,
} from "@werft-ai/platform";
import {
  createEgressForwardHandler,
  EGRESS_FORWARD_PATH,
} from "./egress-forward.ts";

const proxyBearer = `pb-${crypto.randomUUID()}`;
const URL_OF = `http://authorizer.internal${EGRESS_FORWARD_PATH}`;

function setup(
  answer: () => Promise<EgressForwardOutcome> = async () => ({
    kind: "answer",
    answer: {
      decision: "allow",
      network: "public",
      deny: ["api.internal"],
      credential_hosts: ["llm.example.com"],
    },
  }),
  deadlineMs?: number,
) {
  const asked: Array<{ tokenHash: Uint8Array; host: string; port: number }> =
    [];
  const lines: string[] = [];
  const service: EgressForwardService = {
    answer: async (question) => {
      asked.push(question);
      return answer();
    },
  };
  const handler = createEgressForwardHandler({
    service,
    logger: createLogger({
      sinks: [{ write: (record) => void lines.push(JSON.stringify(record)) }],
    }),
    token: proxyBearer,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  return { asked, handler, lines };
}

const attemptToken = `wed_${crypto.randomUUID()}`;
const question = {
  token: attemptToken,
  host: "api.example.com",
  port: 443,
  client: "172.18.0.5",
};

const post = (body: unknown, auth = `Bearer ${proxyBearer}`) =>
  new Request(URL_OF, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("the proxy's question about a destination off its lists", () => {
  test("an allowed one is answered as the service judged it, by the token's hash", async () => {
    const { asked, handler, lines } = setup();
    const response = await handler(post(question));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      decision: "allow",
      network: "public",
      deny: ["api.internal"],
      credential_hosts: ["llm.example.com"],
    });
    expect(asked).toEqual([
      {
        tokenHash: hashToken(attemptToken),
        host: "api.example.com",
        port: 443,
      },
    ]);
    expect(lines.join("\n")).not.toContain(attemptToken);
    expect(lines.join("\n")).toContain('"answer_ms"');
  });

  test("a refusal is answered with its reason", async () => {
    const { handler } = setup(async () => ({
      kind: "answer",
      answer: { decision: "deny", reason: "credential_route" },
    }));
    const response = await handler(post(question));
    expect([response.status, await response.json()]).toEqual([
      200,
      { decision: "deny", reason: "credential_route" },
    ]);
  });

  test("only the proxy's bearer reaches it", async () => {
    const { asked, handler } = setup();
    for (const auth of ["", "Bearer wrong", `Basic ${proxyBearer}`]) {
      expect((await handler(post(question, auth))).status).toBe(401);
    }
    expect(asked).toEqual([]);
  });

  test("a question of any other shape is refused", async () => {
    const { asked, handler } = setup();
    for (const body of [
      "not json",
      { ...question, host: "api.example.com/path" },
      { ...question, host: "user@api.example.com" },
      { ...question, host: "API.example.com" },
      { ...question, port: 0 },
      { ...question, port: 65_536 },
      { ...question, token: "" },
      { ...question, client: "worker" },
      { ...question, extra: true },
      { token: attemptToken, host: "api.example.com", port: 443 },
    ]) {
      expect((await handler(post(body))).status).toBe(400);
    }
    expect(asked).toEqual([]);
  });

  test("a body over 4 KiB is refused unread", async () => {
    const { asked, handler } = setup();
    const response = await handler(
      post({ ...question, token: "t".repeat(5000) }),
    );
    expect(response.status).toBe(413);
    expect(asked).toEqual([]);
  });

  test("not judged, a store that fails, or a slow answer is 503 with retry-after", async () => {
    for (const answer of [
      async (): Promise<EgressForwardOutcome> => ({
        kind: "unavailable",
        reasonCode: "installation_hosts_pending",
      }),
      async (): Promise<EgressForwardOutcome> => {
        throw new Error("connection refused");
      },
      () => new Promise<EgressForwardOutcome>(() => {}),
    ]) {
      const { handler } = setup(answer, 20);
      const response = await handler(post(question));
      expect([response.status, response.headers.get("retry-after")]).toEqual([
        503,
        "1",
      ]);
    }
  });

  test("only POST", async () => {
    const { handler } = setup();
    const response = await handler(
      new Request(URL_OF, {
        headers: { authorization: `Bearer ${proxyBearer}` },
      }),
    );
    expect(response.status).toBe(405);
  });
});
