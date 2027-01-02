import { afterAll, describe, expect, test } from "bun:test";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { toldWords } from "./agent-reply.ts";
import { createConnectionRequests } from "./connection-request.ts";
import { plainReply } from "./proxy-words.ts";

describe("a refusal by an API connection", () => {
  let answer = () => Response.json({ decision: "deny", reason: "method" });
  const authorizer = startFakeEgressAuthorizer(() => answer());
  afterAll(() => authorizer.stop());
  const log = () => {};
  const requests = createConnectionRequests({
    authorizerUrl: authorizer.url,
    token: crypto.randomUUID(),
    logger: { debug: log, info: log, warn: log, error: log },
  });

  /** What the client reads, as fetch would. */
  async function told(host: string, path = "/x") {
    const reply = await requests(
      {
        token: crypto.randomUUID(),
        client: "10.0.0.2",
        exchangeId: crypto.randomUUID(),
        request: {
          host,
          port: 443,
          methods: ["PUT"],
          path,
          rawPath: path,
        },
        head: `PUT ${path} HTTP/1.1\r\nhost: ${host}\r\n\r\n`,
      },
      ["authorization"],
    );
    if (reply.kind !== "reply") throw new Error("it was sent");
    const text = plainReply(...toldWords(reply));
    const [head = "", body = ""] = text.split("\r\n\r\n");
    const [status = "", ...lines] = head.split("\r\n");
    const headers = new Headers(
      lines.map((line) => line.split(": ") as [string, string]),
    );
    return { status, type: headers.get("content-type"), headers, body };
  }

  test.each([
    ["not_connected", "connection_key_not_used", "werft_setting", "ask_person"],
    ["key_rules", "connection_key_not_used", "werft_setting", "ask_person"],
    ["no_key", "connection_key_not_used", "werft_setting", "ask_person"],
    ["key_unusable", "connection_key_not_used", "werft_setting", "ask_person"],
    ["of_later", "connection_key_not_used", "werft_setting", "ask_person"],
    [
      "foreign_key",
      "connection_key_not_for_this",
      "invalid_request",
      "fix_call",
    ],
    ["keyless", "connection_key_not_for_this", "invalid_request", "fix_call"],
    [
      "two_connections",
      "connection_key_not_for_this",
      "invalid_request",
      "fix_call",
    ],
    [
      "github_read_only",
      "connection_key_not_for_this",
      "invalid_request",
      "fix_call",
    ],
    [
      "github_api_only",
      "connection_key_not_for_this",
      "invalid_request",
      "fix_call",
    ],
    ["stale", "connection_key_not_here", "no_permission", "stop"],
    ["look_around", "connection_key_not_here", "no_permission", "stop"],
    ["place", "connection_key_not_here", "no_permission", "stop"],
    ["access_lost", "connection_key_not_here", "no_permission", "stop"],
    ["budget_spent", "connection_key_no_budget", "budget", "ask_person"],
    [
      "github_unavailable",
      "connection_key_not_got",
      "cause_unknown",
      "retry_later",
    ],
  ])(
    "says by its type what kept the key back: %s",
    async (reason, code, type, next) => {
      answer = () => Response.json({ decision: "deny", reason });
      const { body } = await told("api.example.com");
      expect(JSON.parse(body).error).toMatchObject({ code, type, next });
    },
  );

  test("tells every client the error, and GitHub's its message where they read one", async () => {
    answer = () =>
      Response.json({ decision: "deny", reason: "github_read_only" });
    const github = await told("api.github.com");
    expect(github.status).toBe("HTTP/1.1 403 Blocked by Werft");
    expect(github.type).toBe("application/json; charset=utf-8");
    const said = JSON.parse(github.body);
    expect(said.message).toContain(
      "GitHub's API is only read from this session",
    );
    expect(said.error).toMatchObject({
      code: "connection_key_not_for_this",
      type: "invalid_request",
      message: said.message,
    });
    for (const path of ["/api/v3/repos/acme/app/issues", "/api/graphql"]) {
      const enterprise = await told("github.example.com", path);
      expect(JSON.parse(enterprise.body)).toEqual(
        JSON.parse(
          github.body.replaceAll("api.github.com", "github.example.com"),
        ),
      );
    }

    answer = () => Response.json({ decision: "deny", reason: "method" });
    const other = await told("api.example.com");
    expect(other.type).toBe("application/json; charset=utf-8");
    expect(JSON.parse(other.body)).toEqual({
      error: expect.objectContaining({ code: "request_not_allowed" }),
    });
  });

  test("[보안] the key an answer is read for is the key itself too, whatever it was sent in", async () => {
    const key = `key/${crypto.randomUUID()}`;
    const pair = Buffer.from(`werft:${key}`).toString("base64");
    for (const [authorization, held] of [
      [`Bearer ${key}`, [key]],
      [`Basic ${pair}`, [pair, key]],
    ] as const) {
      answer = () =>
        Response.json({ decision: "allow", headers: { authorization } });
      const reply = await requests(
        {
          token: crypto.randomUUID(),
          client: "10.0.0.2",
          exchangeId: crypto.randomUUID(),
          request: {
            host: "gems.example.com",
            port: 443,
            methods: ["GET"],
            path: "/x",
            rawPath: "/x",
          },
          head: "GET /x HTTP/1.1\r\nhost: gems.example.com\r\n\r\n",
        },
        ["authorization"],
      );
      if (reply.kind !== "send") throw new Error("it was not sent");
      expect(reply.head).toContain(`authorization: ${authorization}\r\n`);
      expect(new Set(reply.secrets)).toEqual(
        new Set(held.flatMap((text) => [text, encodeURIComponent(text)])),
      );
    }
  });

  test.each([
    ["does not answer", () => new Response(null, { status: 500 })],
    [
      "answers what cannot be read",
      () => Response.json({ decision: "allow", headers: { cookie: "a" } }),
    ],
  ])("says so in JSON too when the authorizer %s", async (_, given) => {
    answer = given;
    const github = await told("api.github.com");
    expect(github.status).toBe("HTTP/1.1 503 Service Unavailable");
    expect(github.headers.get("retry-after")).toBe("1");
    const said = JSON.parse(github.body);
    expect(said.error).toMatchObject({
      code: "address_not_checked",
      message: said.message,
      next: "retry_later",
    });
  });
});
