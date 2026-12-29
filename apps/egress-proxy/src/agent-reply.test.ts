import { describe, expect, test } from "bun:test";
import { agentError } from "@werft-ai/contracts/agent-error";
import { toldHost } from "./agent-reply.ts";
import { refuseRead } from "./intercept.ts";

const readsOnly = (host: string) =>
  agentError("ADDRESS_LOOK_AROUND", { fill: { host } });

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
      const { error, message } = JSON.parse(reply?.message ?? "");
      expect(error).toEqual(agentError("GRAPHQL_LOOK_AROUND"));
      expect(message).toBe(error.message);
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

  test("a REST write is told that the run only reads, where GitHub's clients look", () => {
    const { reply } = refused("api.github.com", "/repos/acme/app/issues", true);
    const error = readsOnly("api.github.com");
    expect(JSON.parse(reply?.message ?? "")).toEqual({
      message: error.message,
      error,
    });
  });

  test("another address gets the error alone, whatever its path is named", () => {
    const { reply } = refused("api.example.com", "/graphql", true);
    expect(JSON.parse(reply?.message ?? "")).toEqual({
      error: readsOnly("api.example.com"),
    });
  });

  test("any other turn's GraphQL is not refused here", () => {
    expect(refused("api.github.com", "/graphql")).toEqual({
      reply: null,
      reports: [],
    });
  });
});

test("an address is named as a person writes it, and not at all where it is no address", () => {
  const named = (host: string, port: number) => toldHost({ host, port });
  expect([
    named("api.example.com", 443),
    named("api.example.com", 80),
    named("api.example.com", 8443),
    named("2001:db8::1", 443),
    named("api.example.com", 0),
    named("a\r\nb", 443),
  ]).toEqual([
    "api.example.com",
    "api.example.com",
    "api.example.com:8443",
    "[2001:db8::1]",
    "this address",
    "this address",
  ]);
});
