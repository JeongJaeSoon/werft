import { afterAll, describe, expect, test } from "bun:test";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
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
    const text = plainReply(reply.status, reply.message, reply.head);
    const [head = "", body = ""] = text.split("\r\n\r\n");
    const [status = "", ...lines] = head.split("\r\n");
    const headers = new Headers(
      lines.map((line) => line.split(": ") as [string, string]),
    );
    return { status, type: headers.get("content-type"), headers, body };
  }

  test("tells GitHub's clients why in the JSON they read, and any other in plain words", async () => {
    answer = () =>
      Response.json({ decision: "deny", reason: "github_read_only" });
    const github = await told("api.github.com");
    expect(github.status).toBe("HTTP/1.1 403 Forbidden");
    expect(github.type).toBe("application/json; charset=utf-8");
    expect(JSON.parse(github.body)).toEqual({
      message:
        "egress denied: GitHub's API is only read from this session; push with git, and use the github tools for pull requests, reviews, merges and workflow runs",
    });
    for (const path of ["/api/v3/repos/acme/app/issues", "/api/graphql"]) {
      const enterprise = await told("github.example.com", path);
      expect(JSON.parse(enterprise.body)).toEqual(JSON.parse(github.body));
    }

    answer = () => Response.json({ decision: "deny", reason: "method" });
    const other = await told("api.example.com");
    expect(other.type).toBe("text/plain; charset=utf-8");
    expect(other.body).toBe(
      "egress denied: this method is not allowed for this address\n",
    );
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
    expect(JSON.parse(github.body)).toEqual({
      message:
        "the connection could not be checked, so the request was not sent",
    });
  });
});
