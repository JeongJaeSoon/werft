import { describe, expect, test } from "bun:test";
import { refuseRead } from "./intercept.ts";

const WHOLE = [{ kind: "allow" as const, methods: null, pathPatterns: [] }];

function refused(host: string, path: string, readsOnly?: true) {
  const reports: unknown[] = [];
  const reply = refuseRead(
    {
      logger: { debug() {}, error() {}, info() {}, warn() {} },
      report: (denial) => void reports.push(denial),
    },
    { host, port: 443, token: "trace", readsOnly },
    WHOLE,
    { methods: ["POST"], path, rawPath: path },
  );
  return { reply, reports };
}

describe("what a look-around run's refused call to GitHub is told", () => {
  test.each([
    ["api.github.com", "/graphql"],
    ["github.example.com", "/api/graphql"],
  ])(
    "GraphQL at %s says to read with `gh api`, in the JSON `gh` reads",
    (host, path) => {
      const { reply, reports } = refused(host, path, true);
      expect(reply?.status).toBe(403);
      expect(reply?.head).toBe(
        "content-type: application/json; charset=utf-8\r\n",
      );
      const { message } = JSON.parse(reply?.message ?? "");
      expect(message).toStartWith(
        "egress denied: a look-around run reads GitHub only through its REST API",
      );
      expect(message).toContain("read with `gh api repos/OWNER/REPO/...`");
      expect(message).toEndWith(`(${host}:443)`);
      expect(reports).toEqual([
        {
          token: "trace",
          host,
          port: 443,
          reason: "look_around",
          method: "POST",
        },
      ]);
    },
  );

  test("a REST write is told in JSON that the run only reads", () => {
    const { reply } = refused("api.github.com", "/repos/acme/app/issues", true);
    expect(JSON.parse(reply?.message ?? "")).toEqual({
      message:
        "egress denied: a look-around run only reads, and method POST may write (api.github.com:443)",
    });
  });

  test("another address is told in plain words, whatever its path is named", () => {
    const { reply } = refused("api.example.com", "/graphql", true);
    expect(reply).toEqual({
      kind: "reply",
      status: 403,
      message:
        "egress denied: a look-around run only reads, and method POST may write (api.example.com:443)",
    });
  });

  test("any other turn's GraphQL is not refused here", () => {
    expect(refused("api.github.com", "/graphql")).toEqual({
      reply: null,
      reports: [],
    });
  });
});
