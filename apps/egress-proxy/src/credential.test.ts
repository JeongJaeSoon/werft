import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentError,
  agentError,
  agentErrorJson,
  WERFT_ERROR_HEADER,
} from "@werft-ai/contracts/agent-error";
import { UPSTREAM_UNREACHED_HEADER as STORAGE_UNREACHED_HEADER } from "@werft-ai/storage";
import { egressProxyConfigFromEnv } from "./config.ts";
import {
  addressKeys,
  addressMemory,
  bodyReservation,
  type CredentialProxyServer,
  type EgressGrant,
  hostKey,
  installationHosts,
  installationRefusal,
  mcpCallOf,
  parseGrant,
  privateRefusal,
  registeredPrivate,
  registeredPublicDeny,
  responseHeaders,
  routeOf,
  secretGuard,
  secretsOf,
  startCredentialProxy,
  tokenOf,
  upstreamPolicy,
  upstreamRequestHeaders,
} from "./credential.ts";
import {
  NOT_DECIDED,
  PACKAGES_OFF_REASONS,
  UPSTREAM_UNREACHED_HEADER,
} from "./credential-constants.ts";
import type { Authorized } from "./credential-grant.ts";
import type { EgressDenial, McpServerRefusal } from "./denial-report.ts";
import { createProxyLogger } from "./logger.ts";
import { listenerOptions } from "./main.ts";
import { connectionsWithin } from "./open-files.ts";
import { classifyAddress, type EgressPolicy } from "./policy.ts";
import { decidedWithin } from "./provider-line-hold.ts";
import type { McpToolList } from "./tool-list-report.ts";

const AUTHORIZER_TOKEN = "authorizer-token-for-tests-0123456789";
const WORKER_TOKEN = "wep_worker-egress-token";
const PROVIDER_KEY = "sk-provider-key-kept-from-the-worker";
const silent = createProxyLogger("error", () => {});
/** What an authorizer that names no cause has refused, as the agent reads it. */
const refusedAs = (receipt?: string) =>
  `${agentErrorJson(agentError("FORBIDDEN", { id: receipt }))}\n`;
/** The same on a route no agent reads. */
const REFUSED_WORDS = `${agentError("FORBIDDEN").message}\n`;

describe("routeOf", () => {
  test("routes the Messages API and git, nothing else", () => {
    expect(routeOf("POST", "/provider/v1/messages", "")).toEqual({
      purpose: "provider",
      path: "/v1/messages",
      search: "",
    });
    expect(
      routeOf("POST", "/provider/v1/messages", "?beta=true"),
    ).toMatchObject({ purpose: "provider", search: "?beta=true" });
    expect(
      routeOf("POST", "/provider/v1/messages/count_tokens", ""),
    ).toMatchObject({ path: "/v1/messages/count_tokens" });
    expect(
      routeOf("GET", "/repository/info/refs", "?service=git-upload-pack"),
    ).toEqual({
      purpose: "repository",
      path: "/info/refs",
      search: "?service=git-upload-pack",
    });
    expect(routeOf("POST", "/repository/git-upload-pack", "")).toMatchObject({
      path: "/git-upload-pack",
    });
    for (const [method, path, search] of [
      ["GET", "/provider/v1/messages", ""],
      ["POST", "/provider/v1/models", ""],
      ["POST", "/provider/v1/messages/batches", ""],
      ["POST", "/provider/v1/messages", "?beta=true&x=1"],
      ["POST", "/provider/v1/messages/", ""],
      ["POST", "/provider/../v1/messages", ""],
      ["POST", "/repository/git-upload-pack", "?x=1"],
      ["GET", "/", ""],
    ] as const) {
      expect(routeOf(method, path, search)).toBeNull();
    }
  });

  test("routes no /v1/responses call, nor any sibling of it", () => {
    for (const [method, path, search] of [
      ["POST", "/provider/v1/responses", ""],
      ["POST", "/provider/v1/responses", "?beta=true"],
      ["POST", "/provider/v1/responses/compact", ""],
      ["POST", "/provider/v1/chat/completions", ""],
      ["POST", "/v1/responses", ""],
    ] as const) {
      expect(routeOf(method, path, search)).toBeNull();
    }
  });

  test("routes the judge's one operation, nothing beside it", () => {
    expect(routeOf("POST", "/decisions/v1/decisions", "")).toEqual({
      purpose: "judgment",
      path: "/v1/decisions",
      search: "",
    });
    for (const [method, path, search] of [
      ["GET", "/decisions/v1/decisions", ""],
      ["POST", "/decisions/v1/decisions", "?x=1"],
      ["POST", "/decisions/v1/decisions/", ""],
      ["POST", "/decisions/v1/responses", ""],
      ["POST", "/decisions/v1/messages", ""],
      ["POST", "/provider/v1/decisions", ""],
    ] as const) {
      expect(routeOf(method, path, search)).toBeNull();
    }
  });

  test("routes another repository's read half by the one path segment naming it", () => {
    expect(
      routeOf("GET", "/repository/docs/info/refs", "?service=git-upload-pack"),
    ).toEqual({
      purpose: "repository",
      repository: "docs",
      path: "/info/refs",
      search: "?service=git-upload-pack",
    });
    expect(
      routeOf("POST", "/repository/my.repo_2/git-upload-pack", ""),
    ).toMatchObject({ repository: "my.repo_2", path: "/git-upload-pack" });
    for (const [method, path, search] of [
      ["POST", "/repository/docs/git-upload-pack", "?x=1"],
      ["GET", "/repository/docs/git-upload-pack", ""],
      ["POST", "/repository/a/b/git-upload-pack", ""],
      ["POST", "/repository/../git-upload-pack", ""],
      ["POST", "/repository/.hidden/git-upload-pack", ""],
      ["POST", "/repository/%2e%2e/git-upload-pack", ""],
    ] as const) {
      expect(routeOf(method, path, search)).toBeNull();
    }
  });

  test("a repository's route carries git alone, no call of the GitHub API", () => {
    for (const root of ["/repository", "/repository/docs"]) {
      for (const path of [
        "/pulls",
        "/pulls/1",
        "/pulls/1/files",
        "/pulls/1/comments",
        "/issues/1/comments",
        "/commits/main/check-runs",
        "/actions/runs",
        "/graphql",
        "/api/v3/repos/example/docs/pulls",
        "/api/graphql",
      ]) {
        for (const method of ["GET", "POST"]) {
          expect(routeOf(method, `${root}${path}`, "")).toBeNull();
        }
      }
    }
    for (const path of ["/repos/example/docs/pulls/1", "/graphql"]) {
      expect(routeOf("GET", path, "")).toBeNull();
      expect(routeOf("POST", path, "")).toBeNull();
    }
  });

  test("marks a push to the session's own repository as one, and nothing beside it", () => {
    expect(
      routeOf("GET", "/repository/info/refs", "?service=git-receive-pack"),
    ).toEqual({
      purpose: "repository",
      push: true,
      path: "/info/refs",
      search: "?service=git-receive-pack",
    });
    expect(routeOf("POST", "/repository/git-receive-pack", "")).toEqual({
      purpose: "repository",
      push: true,
      path: "/git-receive-pack",
      search: "",
    });
    for (const [method, path, search] of [
      ["POST", "/repository/info/refs", "?service=git-receive-pack"],
      ["GET", "/repository/info/refs", "?service=git-receive-pack&x=1"],
      ["GET", "/repository/git-receive-pack", ""],
      ["POST", "/repository/git-receive-pack", "?x=1"],
      ["GET", "/repository/a/b/info/refs", "?service=git-receive-pack"],
      ["POST", "/repository/../git-receive-pack", ""],
      ["GET", "/provider/info/refs", "?service=git-receive-pack"],
    ] as const) {
      expect(routeOf(method, path, search)).toBeNull();
    }
  });

  test("routes one remote MCP server's URL for the streamable HTTP methods", () => {
    for (const method of ["POST", "GET", "DELETE"]) {
      expect(routeOf(method, "/mcp/fake", "")).toEqual({
        purpose: "mcp",
        server: "fake",
        path: "",
        search: "",
      });
    }
    expect(routeOf("POST", "/mcp/my_srv-2", "")).toMatchObject({
      server: "my_srv-2",
    });
    for (const [method, path, search] of [
      ["PUT", "/mcp/fake", ""],
      ["POST", "/mcp/fake", "?x=1"],
      ["POST", "/mcp/fake/", ""],
      ["POST", "/mcp/fake/tools", ""],
      ["POST", "/mcp/", ""],
      ["POST", "/mcp/Fake", ""],
      ["POST", "/mcp/a__b", ""],
      ["POST", "/mcp/../provider", ""],
    ] as const) {
      expect(routeOf(method, path, search)).toBeNull();
    }
  });
});

describe("mcpCallOf", () => {
  const of = (body: string) => mcpCallOf(new TextEncoder().encode(body));
  test("names the method and a tools/call's tool, and sends one canonical copy", () => {
    expect(of('{"jsonrpc":"2.0","id":1,"method":"initialize"}')?.call).toEqual({
      method: "initialize",
      tool: null,
    });
    const call = of(
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"whoami","name":"other"}}',
    );
    expect(call?.call).toEqual({ method: "tools/call", tool: "other" });
    expect(new TextDecoder().decode(call?.body)).toBe(
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"other"}}',
    );
    expect(of('{"jsonrpc":"2.0","id":3,"result":{}}')?.call).toEqual({
      method: null,
      tool: null,
    });
  });

  test("refuses a batch, a request with an unknown name and anything that is not one message", () => {
    for (const body of [
      '[{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"x"}}]',
      '{"method":"tools/list","Method":"tools/call"}',
      '{"method":"tools/call","params":{"name":"x","NAME":"y"}}',
      '{"method":"tools/call","params":{}}',
      '{"method":"tools/call"}',
      '{"method":1}',
      '{"method":""}',
      "null",
      "not json",
    ]) {
      expect(of(body)).toBeNull();
    }
    expect(mcpCallOf(new Uint8Array([0x7b, 0xff, 0x7d]))).toBeNull();
  });

  test("hands on the answer a call carries, and refuses one it cannot read", () => {
    const answering = (inputResponses: unknown) =>
      of(
        JSON.stringify({
          method: "tools/call",
          params: { name: "trash", arguments: { id: "f1" }, inputResponses },
        }),
      );
    const accept = { action: "accept", content: { choice: "ALLOW_ONCE" } };
    expect(answering({ confirm: accept })?.confirm).toMatchObject({
      key: "confirm",
      field: "choice",
      choice: "ALLOW_ONCE",
      state_sha256: null,
    });
    expect(answering({ confirm: { action: "decline" } })).not.toHaveProperty(
      "confirm",
    );
    expect(answering({ a: accept, b: accept })).toBeNull();
  });

  test("refuses a response that accepts what the server asked, which names no call", () => {
    const response = (over: Record<string, unknown>) =>
      of(JSON.stringify({ jsonrpc: "2.0", id: 1, ...over }));
    expect(
      response({ result: { action: "accept", content: { a: "b" } } }),
    ).toBeNull();
    expect(response({ Result: { action: "accept" } })).toBeNull();
    expect(response({ result: { Action: "accept" } })).toBeNull();
    for (const action of ["Accept", " accept", "ACCEPT", 1, null]) {
      expect([action, response({ result: { action } })]).toEqual([
        action,
        null,
      ]);
    }
    expect(response({ result: { action: "decline" } })).not.toBeNull();
    expect(response({ result: { action: "cancel" } })).not.toBeNull();
    expect(response({ result: { roots: [] } })).not.toBeNull();
    expect(
      response({ error: { code: -32601, message: "no such method" } }),
    ).not.toBeNull();
  });

  test("sends nothing that holds a name it does not know, and no request that is a response too", () => {
    const params = { name: "trash", arguments: { id: "f1" } };
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params };
    const answer = { action: "accept", content: { choice: "ALLOW_ONCE" } };
    const known = { ...params, _meta: {}, requestState: "s", task: {} };
    expect(
      of(
        JSON.stringify({
          ...call,
          params: { ...known, inputResponses: { confirm: answer } },
        }),
      )?.confirm,
    ).toMatchObject({ choice: "ALLOW_ONCE" });
    for (const message of [
      { ...call, other: 1 },
      { ...call, result: {} },
      { ...call, error: { code: 1, message: "" } },
      { ...call, params: { ...params, other: 1 } },
      {
        ...call,
        params: { ...params, inputResponses: { a: { ...answer, other: 1 } } },
      },
      { jsonrpc: "2.0", id: 1, method: "tools/list", result: {} },
      { jsonrpc: "2.0", id: 1, result: {}, params },
      { jsonrpc: "2.0", id: 1, result: { other: 1 } },
      { jsonrpc: "2.0", id: 1, result: [answer] },
      { jsonrpc: "2.0", id: 1, result: {}, error: {} },
      { jsonrpc: "2.0", id: 1 },
    ]) {
      expect([message, of(JSON.stringify(message))]).toEqual([message, null]);
    }
  });
});

describe("bodyReservation", () => {
  const MIB = 1024 * 1024;
  const CHUNKED = { "transfer-encoding": "chunked" };
  const of = (
    purpose: Parameters<typeof bodyReservation>[1]["purpose"],
    entries: Record<string, string>,
    push: { push?: true } = {},
  ) => bodyReservation(new Headers(entries), { purpose, ...push });

  test("reserves the declared length, and the route's largest, 32 MiB, for a chunked body", () => {
    expect(of("repository", {})).toEqual({ bytes: 0 });
    expect(of("provider", { "content-length": "13" })).toEqual({ bytes: 13 });
    expect(of("provider", CHUNKED)).toEqual({ bytes: 32 * MIB });
    expect(of("mcp", CHUNKED)).toEqual({ bytes: 32 * MIB });
  });

  test("refuses what could never fit, and an object body with no length", () => {
    const over = { "content-length": String(32 * MIB + 1) };
    expect(of("provider", over)).toEqual({ refused: 413 });
    expect(of("repository", over)).toEqual({ refused: 413 });
    expect(of("object_store", over)).toEqual({ bytes: 32 * MIB + 1 });
    expect(of("object_store", CHUNKED)).toEqual({ refused: 411 });
  });

  test("reserves for a push of any size what of it is held at a time", () => {
    const push = (entries: Record<string, string>) =>
      of("repository", entries, { push: true });
    expect(push({ "content-length": "13" })).toEqual({ bytes: 13 });
    expect(push(CHUNKED)).toEqual({ bytes: 8 * MIB });
    expect(push({ "content-length": String(5_000 * MIB) })).toEqual({
      bytes: 8 * MIB,
    });
  });
});

describe("tokenOf", () => {
  test("takes exactly one carrier", () => {
    const h = (init: Record<string, string>) => new Headers(init);
    expect(tokenOf(h({ "x-api-key": "t1" }), "provider")).toBe("t1");
    expect(tokenOf(h({ authorization: "Bearer t2" }), "provider")).toBe("t2");
    expect(tokenOf(h({ authorization: "Bearer t3" }), "repository")).toBe("t3");
    // git has no x-api-key; a repository call carries a bearer or nothing.
    expect(tokenOf(h({ "x-api-key": "t1" }), "repository")).toBeNull();
    expect(
      tokenOf(h({ "x-api-key": "t", authorization: "Bearer t" }), "provider"),
    ).toBeNull();
    expect(
      tokenOf(h({ authorization: "Basic dTpw" }), "repository"),
    ).toBeNull();
    expect(tokenOf(h({ authorization: "Bearer " }), "provider")).toBeNull();
    expect(tokenOf(h({}), "provider")).toBeNull();
  });
});

describe("parseGrant", () => {
  const good = {
    session_id: "s",
    attempt_id: "a",
    upstream: { url: "https://api.test", headers: [["X-Api-Key", "k"]] },
  };

  test("accepts the authorizer's shape and lowercases header names", () => {
    expect(parseGrant(good)).toEqual({
      charged: { session_id: "s", attempt_id: "a" },
      logFields: { session_id: "s", attempt_id: "a" },
      ledger: true,
      reservedCall: false,
      purpose: null,
      upstream: new URL("https://api.test"),
      headers: [["x-api-key", "k"]],
      target: null,
      builtin: false,
    });
    // The object store route's signed request line comes back verbatim.
    expect(
      parseGrant({
        ...good,
        upstream: { ...good.upstream, target: "/b/sessions/s1/x?versionId=v" },
      })?.target,
    ).toBe("/b/sessions/s1/x?versionId=v");
    for (const target of ["b/x", "/b/x y", "/b/x\r\nhost: evil", 7]) {
      expect(
        parseGrant({ ...good, upstream: { ...good.upstream, target } }),
      ).toBeNull();
    }
  });

  test("reads a grant's request limits, and refuses limits it cannot read", () => {
    expect(
      parseGrant({
        ...good,
        request_limits: { path: "/v1/messages", model: "m", max_tokens: 64 },
      })?.requestLimits,
    ).toEqual({ path: "/v1/messages", model: "m", maxTokens: 64 });
    for (const request_limits of [
      null,
      {},
      { path: "/v1/other", model: "m", max_tokens: 64 },
      { path: "/v1/messages", model: "", max_tokens: 64 },
      { path: "/v1/messages", model: "m", max_tokens: 0 },
      { path: "/v1/messages", model: "m", max_tokens: 1.5 },
      { path: "/v1/messages", model: "m", max_tokens: "64" },
    ]) {
      expect(parseGrant({ ...good, request_limits }) === null).toBe(true);
    }
  });

  test("a conversation call's grant names its call, and is read only with a body cap", () => {
    const limits = {
      path: "/v1/messages",
      model: "m",
      max_tokens: 64,
      max_request_bytes: 4_096,
    };
    const called = {
      conversation_call_id: "c",
      upstream: good.upstream,
      request_limits: limits,
    };
    expect(parseGrant(called)).toMatchObject({
      charged: { conversation_call_id: "c" },
      logFields: { conversation_call_id: "c" },
      ledger: false,
      reservedCall: true,
      purpose: "provider",
      requestLimits: {
        path: "/v1/messages",
        model: "m",
        maxTokens: 64,
        maxRequestBytes: 4_096,
      },
    });
    for (const bad of [
      { conversation_call_id: "c", upstream: good.upstream },
      {
        ...called,
        request_limits: { ...limits, max_request_bytes: undefined },
      },
      { ...called, request_limits: { ...limits, max_request_bytes: 0 } },
      { ...called, session_id: "s", attempt_id: "a" },
      { ...called, judgment_id: "j" },
    ]) {
      expect(parseGrant(bad)).toBeNull();
    }
    // A session's title grant with a cap is still the session's.
    expect(
      parseGrant({ ...good, request_limits: limits })?.requestLimits
        ?.maxRequestBytes,
    ).toBe(4_096);
  });

  test("a judgment grant names its judgment and no session; one naming both is refused", () => {
    const judgment = { judgment_id: "j", upstream: good.upstream };
    expect(parseGrant(judgment)).toMatchObject({
      charged: { judgment_id: "j" },
      logFields: { judgment_id: "j" },
      ledger: true,
      reservedCall: false,
      purpose: "judgment",
      headers: [["x-api-key", "k"]],
    });
    for (const bad of [
      { ...judgment, session_id: "s" },
      { ...judgment, attempt_id: "a" },
      { ...good, judgment_id: "j" },
      { ...judgment, judgment_id: 7 },
      { session_id: "s", upstream: good.upstream },
    ]) {
      expect(parseGrant(bad)).toBeNull();
    }
  });

  test("refuses anything it would have to guess about", () => {
    for (const bad of [
      null,
      "x",
      { ...good, session_id: 1 },
      { ...good, upstream: { ...good.upstream, url: "ftp://api.test" } },
      { ...good, upstream: { ...good.upstream, url: "https://u:p@api.test" } },
      { ...good, upstream: { ...good.upstream, url: "https://api.test/?q" } },
      { ...good, upstream: { ...good.upstream, url: "not a url" } },
      { ...good, upstream: { ...good.upstream, headers: [["bad name", "v"]] } },
      {
        ...good,
        upstream: { ...good.upstream, headers: [["x-api-key", "a\r\nb: c"]] },
      },
      { ...good, upstream: { ...good.upstream, headers: [["x"]] } },
      { ...good, upstream: { ...good.upstream, headers: {} } },
    ]) {
      expect(parseGrant(bad)).toBeNull();
    }
  });

  test("an MCP path is the authorizer's own server; no other path is", () => {
    const authorizer = new URL("http://api:3100/authorize");
    const builtin = { ...good, upstream: { url: "/mcp/github", headers: [] } };
    expect(parseGrant(builtin, authorizer)).toMatchObject({
      upstream: new URL("http://api:3100/mcp/github"),
      builtin: true,
    });
    expect(parseGrant(builtin)).toBeNull();
    const absolute = {
      ...good,
      upstream: { url: "http://api:3100/mcp/github", headers: [] },
    };
    expect(parseGrant(absolute, authorizer)?.builtin).toBe(false);
    for (const url of ["/authorize", "//evil.test/mcp/github", "/mcp/a/b"]) {
      expect(
        parseGrant({ ...good, upstream: { url, headers: [] } }, authorizer),
      ).toBeNull();
    }
  });
});

describe("the registered-server mark", () => {
  // `null`: the authorizer sent no mark at all.
  const marked = (url: string, allow: unknown = "public_https") =>
    parseGrant(
      {
        session_id: "s",
        attempt_id: "a",
        upstream: { url, headers: [], ...(allow === null ? {} : { allow }) },
      },
      new URL("http://api:3100/authorize"),
    ) as EgressGrant;
  const operator: EgressPolicy = {
    allow: [{ host: "listed.test", port: 443 }],
    allowPrivate: [{ host: "upstream.test", port: 443 }],
  };

  test("parseGrant keeps the mark it knows and drops one it does not", () => {
    expect(marked("https://mcp.test/v2/mcp").allow).toBe("public_https");
    for (const allow of [null, "public", "PUBLIC_HTTPS", true, 1, {}]) {
      const grant = marked("https://mcp.test/v2/mcp", allow);
      expect(grant).not.toBeNull();
      expect("allow" in grant).toBe(false);
    }
  });

  test("a marked https upstream gets a policy of its own host:port, public only", () => {
    expect(upstreamPolicy(marked("https://Mcp.Test/v2/mcp"), operator)).toEqual(
      { allow: [{ host: "mcp.test", port: 443 }], allowPrivate: [] },
    );
    // The registered port, not the scheme's, and not any other.
    expect(
      upstreamPolicy(marked("https://mcp.test:8443/mcp"), operator),
    ).toEqual({ allow: [{ host: "mcp.test", port: 8443 }], allowPrivate: [] });
    // A trailing dot is the same name to DNS, and to the policy.
    expect(upstreamPolicy(marked("https://mcp.test./mcp"), operator)).toEqual({
      allow: [{ host: "mcp.test", port: 443 }],
      allowPrivate: [],
    });
    // A host the operator listed privately is held to the public rules too.
    expect(upstreamPolicy(marked("https://upstream.test"), operator)).toEqual({
      allow: [{ host: "upstream.test", port: 443 }],
      allowPrivate: [],
    });
  });

  test("without the mark, on plain http or on the built-in server, the operator's list decides", () => {
    // No mark: an API from before the mark.
    expect(upstreamPolicy(marked("https://mcp.test/mcp", null), operator)).toBe(
      operator,
    );
    // Plain http.
    expect(upstreamPolicy(marked("http://mcp.test/mcp"), operator)).toBe(
      operator,
    );
    // The built-in server on the authorizer's listener, https or not.
    const builtin = marked("/mcp/github");
    expect(builtin.builtin).toBe(true);
    expect(upstreamPolicy(builtin, operator)).toBe(operator);
    const tls = parseGrant(
      {
        session_id: "s",
        attempt_id: "a",
        upstream: { url: "/mcp/github", headers: [], allow: "public_https" },
      },
      new URL("https://api.test/authorize"),
    ) as EgressGrant;
    expect(tls.builtin).toBe(true);
    expect(tls.upstream.protocol).toBe("https:");
    expect(upstreamPolicy(tls, operator)).toBe(operator);
  });
});

describe("upstreamRequestHeaders", () => {
  test("drops the worker's token, hop headers and what Connection names", () => {
    const grant = parseGrant({
      session_id: "s",
      attempt_id: "a",
      upstream: {
        url: "https://api.test/base",
        headers: [["x-api-key", PROVIDER_KEY]],
      },
    }) as EgressGrant;
    const out = upstreamRequestHeaders(
      new Headers({
        authorization: `Bearer ${WORKER_TOKEN}`,
        connection: "keep-alive, x-secret-hop",
        "x-secret-hop": "1",
        "accept-encoding": "gzip",
        "anthropic-version": "2023-06-01",
        cookie: "a=b",
        host: "proxy.internal",
        "proxy-authorization": "Basic x",
      }),
      grant,
    );
    expect(Object.fromEntries(out)).toEqual({
      "accept-encoding": "identity",
      "anthropic-version": "2023-06-01",
      host: "api.test",
      "x-api-key": PROVIDER_KEY,
    });
  });
});

describe("the registered-private mark", () => {
  const authorizerUrl = new URL("http://api:3100/authorize");
  const grant = (upstream: Record<string, unknown>) =>
    parseGrant(
      {
        session_id: "s",
        attempt_id: "a",
        upstream: { headers: [], ...upstream },
      },
      authorizerUrl,
    );
  const marked = (url: string, deny: unknown = []) =>
    grant({ url, allow: "private", deny }) as EgressGrant;
  const operator: EgressPolicy = {
    allow: [{ host: "listed.test", port: 443 }],
    allowPrivate: [{ host: "inside.test", port: 4000 }],
  };

  test("hostKey reads a host as an upstream URL naming it is read", () => {
    const keys: Array<[string, string | null]> = [
      ["DB.", "db"],
      ["db..", "db"],
      ["Model.Internal...", "model.internal"],
      ["10.0.0.5.", "10.0.0.5"],
      ["127.1..", "127.0.0.1"],
      ["api_internal", "api_internal"],
      ["10.0.0.5", "10.0.0.5"],
      ["2130706433", "127.0.0.1"],
      ["0x7f.1", "127.0.0.1"],
      ["010.0.0.5", "8.0.0.5"],
      ["[FD00::1]", "fd00::1"],
      ["fd00:0:0:0:0:0:0:1", "fd00::1"],
      // IPv4-mapped is the IPv4 address a socket takes it to.
      ["::ffff:10.0.0.5", "10.0.0.5"],
      ["[::FFFF:A00:5]", "10.0.0.5"],
      // Not a host alone.
      ["", null],
      [".", null],
      ["..", null],
      ["db:5432", null],
      ["[fd00::1]:80", null],
      ["db/path", null],
      ["user@db", null],
      ["a b", null],
      ["fe80::1%eth0", null],
      ["1.2.3.4.5", null],
    ];
    for (const [host, key] of keys) {
      expect([host, hostKey(host)]).toEqual([host, key]);
      // A kept key is read again as itself.
      if (key !== null) expect([host, hostKey(key)]).toEqual([host, key]);
    }
  });

  test("parseGrant keeps the mark with its deny list, each host in one spelling", () => {
    const parsed = marked("http://model.internal:4000/v1", [
      "DB.",
      "[FD00:0:0:0:0:0:0:1]",
      "10.0.0.7",
      "2130706433",
    ]);
    expect(parsed.allow).toBe("private");
    expect(parsed.deny).toEqual(["db", "fd00::1", "10.0.0.7", "127.0.0.1"]);
    // Kept as the key the upstream's own name has, however many dots end it.
    expect(
      marked("http://model.internal:4000/v1", ["model.internal.."]).deny,
    ).toEqual([hostKey("model.internal") ?? ""]);
    expect(marked("http://model.internal:4000/v1").deny).toEqual([]);
    const most = Array.from({ length: 256 }, (_, index) => `h${index}`);
    expect(marked("http://model.internal:4000/v1", most).deny).toHaveLength(
      256,
    );
  });

  test("a private mark without a deny list the proxy can read is no grant", () => {
    const unreadable: unknown[] = [
      null,
      "db",
      {},
      [1],
      [""],
      [["db"]],
      ["db:5432"],
      ["db/path"],
      ["fe80::1%eth0"],
      ["db", "a b"],
      Array.from({ length: 257 }, (_, index) => `h${index}`),
    ];
    for (const deny of unreadable) {
      expect(
        grant({ url: "http://model.internal:4000/v1", allow: "private", deny }),
      ).toBeNull();
    }
    expect(
      grant({ url: "http://model.internal:4000/v1", allow: "private" }),
    ).toBeNull();
    // On every route, the built-in server and the routes that do not read
    // the mark included: a grant is read before its route is known.
    expect(grant({ url: "/mcp/github", allow: "private" })).toBeNull();
  });

  test("without the private mark a deny list holds off more and opens nothing", () => {
    // An API from before the list sends none, and its grant is read as it
    // was. One sent with a grant under the public rules is kept for them.
    for (const allow of [
      undefined,
      "public_https",
      "PRIVATE",
      "private_http",
      true,
    ]) {
      const fields = {
        url: "http://inside.test:4000/v1",
        ...(allow === undefined ? {} : { allow }),
      };
      const bare = grant(fields) as EgressGrant;
      expect("deny" in bare).toBe(false);
      const parsed = grant({
        ...fields,
        deny: ["DB.", "10.0.0.7"],
      }) as EgressGrant;
      expect(parsed).not.toBeNull();
      expect(parsed.deny).toEqual(["db", "10.0.0.7"]);
      expect(registeredPrivate(parsed)).toBe(false);
      // One that came without it is held to what a regrant names.
      expect(registeredPublicDeny(parsed)).toBe(true);
      expect(registeredPublicDeny(bare)).toBe(true);
      expect(upstreamPolicy(parsed, operator)).toEqual(
        upstreamPolicy(bare, operator),
      );
      // A list it cannot read is a grant it cannot keep to.
      expect(grant({ ...fields, deny: ["db:5432"] })).toBeNull();
      expect(grant({ ...fields, deny: null })).toBeNull();
    }
    // Nor does the built-in server, which is the API's own listener.
    const builtin = grant({ url: "/mcp/github", deny: ["db"] }) as EgressGrant;
    expect(registeredPublicDeny(builtin)).toBe(false);
  });

  test("installationRefusal refuses a name or any one answer the deny list holds, in any spelling", () => {
    const installation = installationHosts(
      ["db", "10.0.0.7", "93.184.215.30", "2001:db8::30"],
      "api",
      [],
    );
    expect(
      installationRefusal("models.example", ["93.184.216.34"], installation),
    ).toBeNull();
    expect(installationRefusal("DB.", [], installation)).toBe(
      "DB. is the installation's own",
    );
    // One of several answers is enough; it need not be the first.
    expect(
      installationRefusal(
        "models.example",
        ["93.184.216.34", "93.184.215.30"],
        installation,
      ),
    ).toBe("93.184.215.30 is the installation's own");
    // IPv6 in another spelling, and IPv4 carried inside IPv6.
    expect(
      installationRefusal("models.example", ["2001:DB8:0:0::30"], installation),
    ).toBe("2001:DB8:0:0::30 is the installation's own");
    expect(
      installationRefusal(
        "models.example",
        ["::ffff:93.184.215.30"],
        installation,
      ),
    ).toBe("::ffff:93.184.215.30 is the installation's own");
    // A NAT64 answer arrives at the IPv4 address it carries.
    for (const nat64 of ["64:ff9b::5db8:d71e", "64:FF9B:0:0:0:0:5DB8:D71E"]) {
      expect(installationRefusal("models.example", [nat64], installation)).toBe(
        `${nat64} is the installation's own`,
      );
    }
    for (const other of [
      "2001:db8::31",
      "64:ff9b::5db8:d71f",
      "64:ff9b:1::5db8:d71e",
    ]) {
      expect(
        installationRefusal("models.example", [other], installation),
      ).toBeNull();
    }
  });

  test("a marked upstream gets a policy of its own host:port, private only", () => {
    const named = marked("http://Model.Internal.:4000/v1");
    expect(registeredPrivate(named)).toBe(true);
    expect(upstreamPolicy(named, operator)).toEqual({
      allow: [],
      allowPrivate: [{ host: "model.internal", port: 4000 }],
    });
    // The scheme's port when the grant names none; plain http and https alike.
    expect(upstreamPolicy(marked("http://10.0.0.5/v1"), operator)).toEqual({
      allow: [],
      allowPrivate: [{ host: "10.0.0.5", port: 80 }],
    });
    expect(
      upstreamPolicy(marked("https://mcp.internal/mcp"), operator),
    ).toEqual({
      allow: [],
      allowPrivate: [{ host: "mcp.internal", port: 443 }],
    });
    // An operator-listed host is taken off the operator's list all the same.
    expect(upstreamPolicy(marked("http://inside.test:4000"), operator)).toEqual(
      {
        allow: [],
        allowPrivate: [{ host: "inside.test", port: 4000 }],
      },
    );
  });

  test("the private mark is not read on the built-in server", () => {
    const builtin = marked("/mcp/github");
    expect(builtin.builtin).toBe(true);
    expect(registeredPrivate(builtin)).toBe(false);
    expect(upstreamPolicy(builtin, operator)).toBe(operator);
  });

  test("privateRefusal passes an address that is private as written, and no other", () => {
    const none = new Set<string>();
    for (const address of [
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.20",
      "100.64.0.1",
      "fd12:3456::1",
      "fd12:3456::1%eth0",
    ]) {
      expect([address, privateRefusal(address, none)]).toEqual([address, null]);
    }
    const kinds: Array<[string, string]> = [
      ["127.0.0.1", "loopback"],
      ["127.255.255.254", "loopback"],
      ["::1", "loopback"],
      ["::ffff:127.0.0.1", "loopback"],
      ["93.184.216.34", "public"],
      ["2606:4700:4700::1111", "public"],
      ["169.254.169.254", "metadata"],
      ["100.100.100.200", "metadata"],
      ["fd00:ec2::254", "metadata"],
      ["fd12:3456::a9fe:a9fe", "metadata"],
      ["::ffff:169.254.169.254", "metadata"],
      ["169.254.10.10", "link_local"],
      ["fe80::1", "link_local"],
      ["0.0.0.0", "unspecified"],
      ["224.0.0.251", "multicast"],
      ["240.0.0.1", "reserved"],
      ["model.internal", "null"],
    ];
    for (const [address, kind] of kinds) {
      expect(privateRefusal(address, none)).toBe(
        `${address} is ${kind}, not private`,
      );
    }
    // A private IPv4 address inside IPv6 is not the address the owner saw.
    for (const address of [
      "::ffff:10.0.0.5",
      "::ffff:a00:5",
      "64:ff9b::a00:5",
    ]) {
      expect(privateRefusal(address, none)).toBe(
        `${address} carries an IPv4 address, and is not private as written`,
      );
    }
  });

  test("privateRefusal refuses the installation's own address in any spelling", () => {
    const own = new Set(["10.0.0.7", "fd00::7"]);
    for (const address of [
      "10.0.0.7",
      "fd00::7",
      "fd00:0:0:0:0:0:0:7",
      "FD00::7",
      "fd00::7%eth0",
    ]) {
      expect(privateRefusal(address, own)).toBe(
        `${address} is the installation's own`,
      );
    }
    expect(privateRefusal("10.0.0.8", own)).toBeNull();
  });

  test("installationHosts holds the grant's hosts, the authorizer and the addresses given, each in one spelling", () => {
    const hosts = installationHosts(["db", "10.0.0.7"], "api", [
      "172.20.0.4",
      "fd00:0:0:0:0:0:0:4",
      "fe80::1%eth0",
      "::ffff:172.20.0.3",
      "not-an-address",
    ]);
    expect([...hosts].sort()).toEqual(
      [
        "db",
        "10.0.0.7",
        "api",
        "172.20.0.4",
        "fd00::4",
        "fe80::1",
        "172.20.0.3",
      ].sort(),
    );
    // An authorizer that answers on an IPv4-mapped address is the IPv4
    // address an upstream would be dialled at, and the other way round.
    expect(privateRefusal("172.20.0.3", hosts)).toBe(
      "172.20.0.3 is the installation's own",
    );
    expect(privateRefusal("::ffff:172.20.0.4", hosts)).toBe(
      "::ffff:172.20.0.4 is the installation's own",
    );
    expect([...installationHosts([], "172.20.0.3", [])]).toEqual([
      "172.20.0.3",
    ]);
  });

  test("addressKeys keeps the addresses among a resolver's answers, in one spelling", () => {
    expect(
      addressKeys([
        "10.0.0.7",
        "::ffff:10.0.0.8",
        "FD00:0:0:0:0:0:0:9",
        "fe80::1%eth0",
        "not-an-address",
        "",
      ]),
    ).toEqual(["10.0.0.7", "10.0.0.8", "fd00::9", "fe80::1"]);
    expect(addressKeys(["not-an-address"])).toEqual([]);
  });

  test("addressMemory keeps what a name resolved to until it is that old, and no more than it may hold", () => {
    let now = 1_000;
    const seen = addressMemory(300, 2, () => now);
    expect(seen(["10.0.0.7"])).toEqual(["10.0.0.7"]);
    now += 200;
    // The name moved: the address it had is still remembered for a while.
    expect(seen(["10.0.0.8"])?.sort()).toEqual(["10.0.0.7", "10.0.0.8"]);
    // More than it may hold is not kept, and is no answer for as long as
    // the address left out would have been remembered: no set with a hole.
    expect(seen(["10.0.0.9"])).toBeNull();
    now += 299;
    expect(seen(["10.0.0.9"])).toBeNull();
    // Gone at exactly its age, not after it: .8 and the one left out.
    now += 1;
    expect(seen(["10.0.0.9"])).toEqual(["10.0.0.9"]);
  });

  test("addressMemory keeps an address it holds while it is full", () => {
    let now = 0;
    const seen = addressMemory(300, 2, () => now);
    expect(seen(["10.0.0.7", "10.0.0.8"])).toEqual(["10.0.0.7", "10.0.0.8"]);
    now = 200;
    expect(seen(["10.0.0.7"])).toEqual(["10.0.0.7", "10.0.0.8"]);
    // .8 is as old as it gets, .7 was seen again since: room for one more.
    now = 300;
    expect(seen(["10.0.0.9"])).toEqual(["10.0.0.7", "10.0.0.9"]);
    // Asked for nothing new, it answers what it holds.
    expect(seen([])).toEqual(["10.0.0.7", "10.0.0.9"]);
  });
});

describe("secretGuard", () => {
  async function through(chunks: string[], values: string[]) {
    const matched: string[] = [];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(new TextEncoder().encode(chunk));
        }
        controller.close();
      },
    }).pipeThrough(secretGuard(values, () => matched.push("match")));
    const reader = stream.getReader();
    let out = "";
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        out += new TextDecoder().decode(next.value);
      }
      return { out, broken: false, matched };
    } catch {
      return { out, broken: true, matched };
    }
  }

  test("passes a clean body through whole, across chunk boundaries", async () => {
    expect(await through(["abc", "def", "ghi"], ["value-12345678"])).toEqual({
      out: "abcdefghi",
      broken: false,
      matched: [],
    });
  });

  test("breaks before any byte of a value, even one split over chunks", async () => {
    const result = await through(
      ["head value-1", "2345678 tail"],
      ["value-12345678"],
    );
    expect(result.broken).toBe(true);
    expect(result.matched).toEqual(["match"]);
    expect(result.out).not.toContain("value-1");
  });

  test("does not look for values too short to tell from chance", async () => {
    expect((await through(["pass word"], ["pass"])).broken).toBe(false);
  });
});

describe("UPSTREAM_UNREACHED_HEADER", () => {
  test("is the name the worker's object store client reads", () => {
    expect(UPSTREAM_UNREACHED_HEADER).toBe(STORAGE_UNREACHED_HEADER);
    expect(UPSTREAM_UNREACHED_HEADER).toBe("x-werft-upstream-unreached");
  });
});

describe("responseHeaders", () => {
  test("drops a header whose value or name echoes a value", () => {
    const out = responseHeaders(
      new Headers({
        "content-type": "application/json",
        "x-echo": `key=${PROVIDER_KEY}`,
        [`x-${PROVIDER_KEY}`]: "1",
      }),
      [PROVIDER_KEY],
    );
    expect(Object.fromEntries(out)).toEqual({
      "content-type": "application/json",
    });
  });
});

describe("secretsOf", () => {
  test("covers the header value, its token and a basic password", () => {
    const basic = Buffer.from("reader:repo-password").toString("base64");
    const grant = parseGrant({
      session_id: "s",
      attempt_id: "a",
      upstream: {
        url: "https://git.test",
        headers: [["authorization", `Basic ${basic}`]],
      },
    }) as EgressGrant;
    expect(secretsOf(grant)).toEqual(
      expect.arrayContaining([
        `Basic ${basic}`,
        basic,
        "reader:repo-password",
        "repo-password",
      ]),
    );
  });
});

/** What the proxy sends the exchange ledger. */
type LedgerRequest = {
  op: "open" | "renew" | "release" | "cut";
  exchange_id: string;
  session_id?: string;
  attempt_id?: string;
  judgment_id?: string;
  reserve?: Record<string, unknown>;
  /** The x-werft-exchange-call header, when sent. */
  call?: string;
};

type UsageReport = {
  exchange_id: string;
  session_id: string;
  attempt_id: string;
  judgment_id?: string;
  conversation_call_id?: string;
  usage: Record<string, unknown>;
};

type ProviderHeaders = {
  path: "/usage" | "/exchanges";
  status: string | null;
  retryAfter: string | null;
};

describe("decidedWithin", () => {
  const undecided: Authorized = { kind: "undecided" };
  const granted: Authorized = { kind: "granted", grant: {} as EgressGrant };
  const hold = { ms: 20_000, backoffMs: [1_000, 2_000, 4_000] };
  /** A clock only the waits and the asks move. */
  function clocked(ended = false) {
    let now = 0;
    return {
      at: () => now,
      pass: (ms: number) => {
        now += ms;
      },
      clock: {
        now: () => now,
        sleep: async (ms: number) => {
          now += ms;
        },
        ended: () => ended,
      },
    };
  }

  test("asks after 1, 2 and then every 4 seconds, each ask given only what is left, and is undecided once the hold is spent", async () => {
    const time = clocked();
    const asks: Array<{ at: number; within: number }> = [];
    const result = await decidedWithin(
      async (within) => {
        asks.push({ at: time.at(), within });
        return undecided;
      },
      hold,
      time.clock,
    );
    expect(result).toEqual(undecided);
    expect(asks.map((ask) => ask.at)).toEqual([
      1_000, 3_000, 7_000, 11_000, 15_000, 19_000,
    ]);
    expect(asks.at(-1)?.within).toBe(1_000);
    expect(time.at()).toBe(20_000);
  });

  test("a grant inside the hold is taken at once", async () => {
    const time = clocked();
    const answers = [undecided, granted];
    const result = await decidedWithin(
      async () => answers.shift() ?? undecided,
      hold,
      time.clock,
    );
    expect(result).toBe(granted);
    expect(time.at()).toBe(3_000);
  });

  test("a grant that is in hand only after the hold ended is not taken", async () => {
    const time = clocked();
    const result = await decidedWithin(
      async () => {
        if (time.at() < 19_000) return undecided;
        // Answered at 19,999 ms; read and checked by 20,001 ms.
        time.pass(1_001);
        return granted;
      },
      hold,
      time.clock,
    );
    expect(result).toEqual(undecided);
  });

  test("a refusal is an answer whenever it comes; an ask the hold's end cut short is not", async () => {
    const late = (answer: Authorized) => {
      const time = clocked();
      return decidedWithin(
        async () => {
          if (time.at() < 19_000) return undecided;
          time.pass(1_001);
          return answer;
        },
        hold,
        time.clock,
      );
    };
    const refusal: Authorized = { kind: "refused", status: 403 };
    expect(await late(refusal)).toBe(refusal);
    expect(await late({ kind: "refused", status: 503 })).toEqual(undecided);
  });

  test("an authorizer that stops answering inside the hold is not asked again", async () => {
    const time = clocked();
    const silent: Authorized = { kind: "refused", status: 503 };
    let asked = 0;
    const result = await decidedWithin(
      async () => {
        asked += 1;
        return silent;
      },
      hold,
      time.clock,
    );
    expect(result).toBe(silent);
    expect(asked).toBe(1);
  });

  test("nothing is asked once the exchange has ended", async () => {
    let asked = 0;
    const result = await decidedWithin<Authorized>(
      async () => {
        asked += 1;
        return granted;
      },
      hold,
      clocked(true).clock,
    );
    expect(result).toEqual(undecided);
    expect(asked).toBe(0);
  });
});

async function until(done: () => boolean, ms = 3_000): Promise<void> {
  const by = performance.now() + ms;
  while (!done()) {
    if (performance.now() > by) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}

function sseBody(events: Array<Record<string, unknown>>): string {
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}

type Seen = { url: string; headers: Record<string, string>; body: string };

type RefusalFields = {
  code: string;
  message: string;
  retryable?: boolean;
  receipt_id?: string;
  details?: Record<string, unknown>;
};

// The `/v1` shape an authorizer of a later release refuses in: the fields
// under `error`, the receipt id among the details.
function inV1Shape(fields: RefusalFields): { error: Record<string, unknown> } {
  const { receipt_id, details, retryable = false, ...rest } = fields;
  const kept = {
    ...details,
    ...(receipt_id === undefined ? {} : { receipt_id }),
  };
  return {
    error: {
      ...rest,
      retryable,
      request_id: "0a1b2c3d-0000-4000-8000-00000000aaaa",
      details: Object.keys(kept).length === 0 ? null : kept,
    },
  };
}

// Each refusal is asked in the shape the authorizer has always sent and in
// the `/v1` shape; a proxy meets both while an upgrade rolls through.
const SHAPES = [
  ["old", (fields: RefusalFields): unknown => fields],
  ["v1", inV1Shape],
] as const;

describe("startCredentialProxy", () => {
  let directory: string;
  let certificate: { cert: string; key: string };
  const servers: Array<{ stop(force?: boolean): void }> = [];

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "credential-proxy-"));
    certificate = await mintCertificate(directory, "upstream.test");
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  afterEach(() => {
    for (const server of servers.splice(0)) server.stop(true);
  });

  function upstream(
    handle: (request: Request, seen: Seen[]) => Response | Promise<Response>,
    tls?: { cert: string; key: string },
  ): { port: number; seen: Seen[] } {
    const seen: Seen[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      ...(tls === undefined ? {} : { tls }),
      async fetch(request) {
        const body = await request.text();
        // A usage report is the authorizer's, never a call upstream: one here
        // is an earlier test's proxy still retrying its report to a stopped
        // authorizer whose port this server got since. A refusal ends it.
        if (new URL(request.url).pathname === "/usage") {
          return new Response("not an authorizer", { status: 404 });
        }
        seen.push({
          url: request.url,
          headers: Object.fromEntries(request.headers),
          body,
        });
        return handle(request, seen);
      },
    });
    servers.push(server);
    return { port: server.port ?? 0, seen };
  }

  function authorizer(
    answer: (body: {
      token: string;
      purpose: string;
    }) => Response | Promise<Response>,
    usageAnswer: () => Response = () => Response.json({}),
    ledgerAnswer: () => Response | Promise<Response> = () =>
      Response.json({ state: "open" }, { status: 201 }),
    // The installation's hosts as told on the route for them; an
    // authorizer from before has none.
    hostsAnswer: () => Response = () => new Response("no", { status: 404 }),
  ): {
    url: string;
    asked: Array<{ token: string; purpose: string; path?: string }>;
    /** Each authorize's x-werft-exchange-id header, null when not sent. */
    exchanges: Array<string | null>;
    /** Each authorize's x-werft-egress-features header, null when not sent. */
    features: Array<string | null>;
    reported: UsageReport[];
    ledgered: LedgerRequest[];
    /** Each /usage and /exchanges report's provider status headers, in order. */
    provider: ProviderHeaders[];
  } {
    const asked: Array<{ token: string; purpose: string; path?: string }> = [];
    const exchanges: Array<string | null> = [];
    const features: Array<string | null> = [];
    const reported: UsageReport[] = [];
    const ledgered: LedgerRequest[] = [];
    const provider: ProviderHeaders[] = [];
    const providerOf = (request: Request, path: ProviderHeaders["path"]) =>
      provider.push({
        path,
        status: request.headers.get("x-werft-provider-status"),
        retryAfter: request.headers.get("x-werft-provider-retry-after"),
      });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (
          request.headers.get("authorization") !== `Bearer ${AUTHORIZER_TOKEN}`
        ) {
          return new Response("no", { status: 401 });
        }
        if (new URL(request.url).pathname === "/private-deny") {
          return hostsAnswer();
        }
        if (new URL(request.url).pathname === "/usage") {
          providerOf(request, "/usage");
          reported.push((await request.json()) as UsageReport);
          return usageAnswer();
        }
        if (new URL(request.url).pathname === "/exchanges") {
          providerOf(request, "/exchanges");
          const call = request.headers.get("x-werft-exchange-call");
          ledgered.push({
            ...((await request.json()) as LedgerRequest),
            ...(call === null ? {} : { call }),
          });
          return ledgerAnswer();
        }
        const body = (await request.json()) as {
          token: string;
          purpose: string;
        };
        asked.push(body);
        exchanges.push(request.headers.get("x-werft-exchange-id"));
        features.push(request.headers.get("x-werft-egress-features"));
        return answer(body);
      },
    });
    servers.push(server);
    return {
      url: `http://127.0.0.1:${server.port}`,
      asked,
      exchanges,
      features,
      reported,
      ledgered,
      provider,
    };
  }

  function granting(url: string, headers: Array<[string, string]>) {
    return (body: { token: string }) =>
      body.token === WORKER_TOKEN
        ? Response.json({
            session_id: "sess-1",
            attempt_id: "att-1",
            upstream: { url, headers },
          })
        : new Response("unknown", { status: 401 });
  }

  // Below the ephemeral range and never listened on. A port a stopped
  // listener freed can be handed to the next listener of this process, and a
  // connection it accepts is not a refusal.
  const REFUSING_PORT = 1;
  // A refusal comes back at once; a call still waiting after this was not
  // refused (a host that drops the connection attempt), and fails the test
  // here rather than at its timeout.
  const REFUSAL_DEADLINE_MS = 2_000;

  function proxy(
    authorizerUrl: string,
    upstreamPort: number,
    options: Partial<Parameters<typeof startCredentialProxy>[0]> = {},
  ): CredentialProxyServer {
    const policy: EgressPolicy = {
      allow: [],
      allowPrivate: [{ host: "upstream.test", port: upstreamPort }],
    };
    const server = startCredentialProxy({
      authorizer: { url: authorizerUrl, token: AUTHORIZER_TOKEN },
      hostname: "127.0.0.1",
      logger: silent,
      policy,
      port: 0,
      resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
      undecidedHold: { ms: 300, backoffMs: [20] },
      ...options,
    });
    servers.push(server);
    return server;
  }

  function messages(
    port: number,
    init: {
      headers?: Record<string, string>;
      body?: string;
      path?: string;
      signal?: AbortSignal;
    } = {},
  ) {
    return fetch(
      `http://127.0.0.1:${port}${init.path ?? "/provider/v1/messages?beta=true"}`,
      {
        method: "POST",
        ...(init.signal === undefined ? {} : { signal: init.signal }),
        headers: init.headers ?? { "x-api-key": WORKER_TOKEN },
        body: init.body ?? '{"model":"m"}',
      },
    );
  }

  test("injects the provider key and passes the exchange through", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const withPort = authorizer(
      granting(`http://upstream.test:${up.port}/base`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(withPort.url, up.port);
    const response = await messages(server.port, {
      headers: {
        "x-api-key": WORKER_TOKEN,
        "anthropic-version": "2023-06-01",
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "msg_1" });
    expect(withPort.asked).toEqual([
      { token: WORKER_TOKEN, purpose: "provider" },
    ]);
    const [seen] = up.seen;
    expect(new URL(seen?.url ?? "").pathname).toBe("/base/v1/messages");
    expect(new URL(seen?.url ?? "").search).toBe("?beta=true");
    expect(seen?.headers["x-api-key"]).toBe(PROVIDER_KEY);
    expect(seen?.headers.host).toBe(`upstream.test:${up.port}`);
    expect(seen?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(seen?.body).toBe('{"model":"m"}');
    expect(JSON.stringify(seen)).not.toContain(WORKER_TOKEN);
  });

  test("a model endpoint on the public list whose name answers with this proxy's own address is refused, not dialled, when judged or by the time it connects", async () => {
    const publicOnly: EgressPolicy = {
      allow: [{ host: "models.example", port: 443 }],
      allowPrivate: [],
    };
    const grant = authorizer(
      granting("https://models.example/base", [["x-api-key", PROVIDER_KEY]]),
    );
    for (const own of ["judged", "dialled"] as const) {
      const lines: string[] = [];
      let resolved = false;
      let readsAfter = 0;
      const server = proxy(grant.url, 1, {
        logger: createProxyLogger("warn", (line) => lines.push(line)),
        policy: publicOnly,
        resolve: async () => {
          resolved = true;
          return ["93.184.215.22"];
        },
        // Its own from the start, or only by the dial.
        selfAddresses: () => {
          if (resolved) readsAfter += 1;
          return own === "judged" || readsAfter > 1
            ? ["127.0.0.1", "93.184.215.22"]
            : ["127.0.0.1"];
        },
      });
      expect([own, (await messages(server.port)).status]).toEqual([own, 403]);
      expect(lines.join("\n")).toContain("93.184.215.22 is this proxy's own");
    }
  });

  test("a grant with request limits passes only its path, model and output cap", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const withPort = authorizer((body) =>
      body.token === WORKER_TOKEN
        ? Response.json({
            session_id: "sess-1",
            attempt_id: "att-1",
            upstream: {
              url: `http://upstream.test:${up.port}/base`,
              headers: [["x-api-key", PROVIDER_KEY]],
            },
            request_limits: {
              path: "/v1/messages",
              model: "m-title",
              max_tokens: 64,
            },
          })
        : new Response("unknown", { status: 401 }),
    );
    const server = proxy(withPort.url, up.port);
    const status = async (path: string, body: string) =>
      (await messages(server.port, { path, body })).status;
    const title = '{"model":"m-title","max_tokens":64,"messages":[]}';
    expect(await status("/provider/v1/messages", title)).toBe(200);
    for (const [path, body] of [
      ["/provider/v1/messages", '{"model":"m-other","max_tokens":64}'],
      ["/provider/v1/messages", '{"model":"m-title","max_tokens":65}'],
      ["/provider/v1/messages", '{"model":"m-title"}'],
      ["/provider/v1/messages", '{"model":"m-title","max_tokens":"64"}'],
      ["/provider/v1/messages", "[]"],
      ["/provider/v1/messages", "not json"],
      ["/provider/v1/messages?beta=true", title],
      ["/provider/v1/messages/count_tokens", title],
    ] as const) {
      expect({ path, body, status: await status(path, body) }).toEqual({
        path,
        body,
        status: 403,
      });
    }
    expect(up.seen).toHaveLength(1);
    // The one call it covers is a title's: its open says so, to be charged
    // to no turn's account; nothing else the proxy sends carries it.
    expect(withPort.ledgered.map((sent) => [sent.op, sent.call])).toEqual([
      ["open", "title"],
    ]);
  });

  test("[보안] a grant with web search off refuses a model call carrying the tool, reports the refusal, and passes one without it", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const withPort = authorizer(() =>
      Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url: `http://upstream.test:${up.port}/base`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        web_search: { off: true },
      }),
    );
    const reports: EgressDenial[] = [];
    const server = proxy(withPort.url, up.port, {
      reportDenial: (denial) => reports.push(denial),
    });
    const sent = crypto.randomUUID();
    const searching = JSON.stringify({
      model: "m",
      messages: [],
      tools: [{ type: "web_search_20250305", name: "web_search" }],
    });
    const refused = await messages(server.port, {
      headers: { "x-api-key": sent },
      body: searching,
    });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("web_search_off");
    expect(up.seen).toHaveLength(0);
    // The host and the reason, with the call's own token; never its body.
    expect(reports).toEqual([
      {
        token: sent,
        host: "upstream.test",
        port: up.port,
        reason: "web_search_off",
      },
    ]);
    const plain = await messages(server.port, {
      headers: { "x-api-key": sent },
      body: '{"model":"m","messages":[],"tools":[{"name":"Bash"}]}',
    });
    expect(plain.status).toBe(200);
    expect(up.seen).toHaveLength(1);
  });

  test("[보안] with web search off, a model call sent encoded is refused and reported even when its body reads as plain JSON", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const withPort = authorizer(() =>
      Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url: `http://upstream.test:${up.port}/base`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        web_search: { off: true },
      }),
    );
    const reports: EgressDenial[] = [];
    const server = proxy(withPort.url, up.port, {
      reportDenial: (denial) => reports.push(denial),
    });
    const own = crypto.randomUUID();
    const refused = await messages(server.port, {
      headers: { "x-api-key": own, "content-encoding": "gzip" },
      body: '{"model":"m","messages":[]}',
    });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("web_search_off");
    expect(up.seen).toHaveLength(0);
    expect(reports.map((report) => report.reason)).toEqual(["web_search_off"]);
  });

  test("[보안] a grant's domain list is written into the web search tool the upstream receives", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const withPort = authorizer(() =>
      Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url: `http://upstream.test:${up.port}/base`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        web_search: { allowed_domains: ["docs.example.com"] },
      }),
    );
    const server = proxy(withPort.url, up.port);
    const response = await messages(server.port, {
      headers: { "x-api-key": crypto.randomUUID() },
      body: JSON.stringify({
        model: "m",
        messages: [],
        tools: [
          {
            type: "web_search_20250305",
            name: "web_search",
            blocked_domains: ["docs.example.com"],
          },
        ],
      }),
    });
    expect(response.status).toBe(200);
    const sent = JSON.parse(up.seen[0]?.body ?? "{}");
    expect(sent.tools).toEqual([
      {
        type: "web_search_20250305",
        name: "web_search",
        allowed_domains: ["docs.example.com"],
      },
    ]);
  });

  test("[보안] a grant whose web search hold cannot be read is no grant", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const withPort = authorizer(() =>
      Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url: `http://upstream.test:${up.port}/base`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        web_search: { off: false },
      }),
    );
    const server = proxy(withPort.url, up.port);
    const response = await messages(server.port, {
      headers: { "x-api-key": crypto.randomUUID() },
    });
    expect(response.status).not.toBe(200);
    expect(up.seen).toHaveLength(0);
  });

  test("a conversation call's grant: one exchange, its limits and body size, no ledger, its use reported to the call", async () => {
    const up = upstream(() =>
      Response.json({
        id: "msg_1",
        model: "m-call",
        usage: { input_tokens: 9, output_tokens: 3 },
      }),
    );
    const auth = authorizer((body) =>
      body.token === WORKER_TOKEN
        ? Response.json({
            conversation_call_id: "call-1",
            upstream: {
              url: `http://upstream.test:${up.port}/base`,
              headers: [["x-api-key", PROVIDER_KEY]],
            },
            request_limits: {
              path: "/v1/messages",
              model: "m-call",
              max_tokens: 64,
              max_request_bytes: 80,
            },
          })
        : new Response("unknown", { status: 401 }),
    );
    const server = proxy(auth.url, up.port);
    const status = async (body: string) =>
      (await messages(server.port, { path: "/provider/v1/messages", body }))
        .status;
    const fits = '{"model":"m-call","max_tokens":64,"messages":[]}';
    expect(await status(fits)).toBe(200);
    await until(() => auth.reported.length === 1);
    for (const body of [
      // Over the bytes the call's reservation was priced at.
      `{"model":"m-call","max_tokens":64,"messages":[],"pad":"${"x".repeat(40)}"}`,
      '{"model":"m-other","max_tokens":64}',
      '{"model":"m-call","max_tokens":65}',
    ]) {
      expect({ body, status: await status(body) }).toEqual({
        body,
        status: 403,
      });
    }
    expect(up.seen).toHaveLength(1);
    // Every authorize named its exchange; none of them repeat one.
    const { exchanges } = auth;
    expect(exchanges.every((id) => typeof id === "string")).toBe(true);
    expect(new Set(exchanges).size).toBe(exchanges.length);
    // Its account was held when the token was issued: no ledger open.
    expect(auth.ledgered).toEqual([]);
    // The answered call with what it used, then each refused one once, unsent.
    expect(auth.reported.map((r) => r.exchange_id)).toEqual(
      exchanges as string[],
    );
    expect(auth.provider.map((p) => p.status)).toEqual([
      null,
      "unsent",
      "unsent",
      "unsent",
    ]);
    const [report, ...unsent] = auth.reported;
    expect(report?.conversation_call_id).toBe("call-1");
    expect(report?.session_id).toBeUndefined();
    expect(report?.usage).toMatchObject({ input_tokens: 9, output_tokens: 3 });
    for (const refused of unsent) {
      expect(refused.usage).toMatchObject({
        input_tokens: 0,
        output_tokens: 0,
      });
    }
  });

  test("a conversation call answered with an empty usage is reported as estimated from its request, not as nothing used", async () => {
    const up = upstream(() =>
      Response.json({ id: "msg_1", model: "m-call", usage: {} }),
    );
    const auth = authorizer((body) =>
      body.token === WORKER_TOKEN
        ? Response.json({
            conversation_call_id: "call-1",
            upstream: {
              url: `http://upstream.test:${up.port}/base`,
              headers: [["x-api-key", PROVIDER_KEY]],
            },
            request_limits: {
              path: "/v1/messages",
              model: "m-call",
              max_tokens: 64,
              max_request_bytes: 80,
            },
          })
        : new Response("unknown", { status: 401 }),
    );
    const server = proxy(auth.url, up.port);
    const body = '{"model":"m-call","max_tokens":64,"messages":[]}';
    const response = await messages(server.port, {
      path: "/provider/v1/messages",
      body,
    });
    expect(response.status).toBe(200);
    await until(() => auth.reported.length === 1);
    expect(auth.reported[0]).toMatchObject({
      conversation_call_id: "call-1",
      usage: {
        model: "m-call",
        input_tokens: new TextEncoder().encode(body).byteLength,
        output_tokens: 64,
        estimated: true,
      },
    });
  });

  test("a conversation call to a model endpoint off the operator's lists is refused before its name is looked up: its grant carries no private mark", async () => {
    const looked: string[] = [];
    const auth = authorizer(() =>
      Response.json({
        conversation_call_id: "call-1",
        // As an API from before the mark granted a conversation call on a
        // connection registered as private: unmarked, the operator's lists
        // holding it.
        upstream: {
          url: "http://model.internal:4000",
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        request_limits: {
          path: "/v1/messages",
          model: "m-call",
          max_tokens: 64,
          max_request_bytes: 80,
        },
      }),
    );
    const server = proxy(auth.url, 1, {
      resolve: async (host) => {
        looked.push(host);
        return ["10.0.0.5"];
      },
    });
    const response = await messages(server.port, {
      path: "/provider/v1/messages",
      body: '{"model":"m-call","max_tokens":64,"messages":[]}',
    });
    expect(response.status).toBe(403);
    expect(looked).toEqual([]);
  });

  test("a conversation call marked private is held to the grant's deny list: a model host that answers with a component's address is never dialled", async () => {
    const looked: string[] = [];
    const lines: string[] = [];
    const auth = authorizer(() =>
      Response.json({
        conversation_call_id: "call-1",
        // As the API grants a conversation call or a turn's call on a
        // connection registered as private, to a proxy that reads the mark.
        upstream: {
          url: "http://model.internal:4000",
          headers: [["x-api-key", PROVIDER_KEY]],
          allow: "private",
          deny: ["api", "172.20.0.3"],
        },
        request_limits: {
          path: "/v1/messages",
          model: "m-call",
          max_tokens: 64,
          max_request_bytes: 80,
        },
      }),
    );
    const server = proxy(auth.url, 1, {
      // The grant's list alone holds the address off.
      selfAddresses: () => [],
      logger: createProxyLogger("debug", (line) => lines.push(line)),
      resolve: async (host) => {
        looked.push(host);
        return ["172.20.0.3"];
      },
    });
    const response = await messages(server.port, {
      path: "/provider/v1/messages",
      body: '{"model":"m-call","max_tokens":64,"messages":[]}',
    });
    expect(response.status).toBe(403);
    expect(looked).toEqual(["model.internal"]);
    expect(lines.join("\n")).toContain("172.20.0.3 is the installation's own");
  });

  test("a conversation call the provider answered with an error is reported unbilled before its caller hears", async () => {
    const up = upstream(() =>
      Response.json(
        { type: "error", error: { type: "api_error", message: "boom" } },
        { status: 500 },
      ),
    );
    const auth = authorizer(() =>
      Response.json({
        conversation_call_id: "call-1",
        upstream: {
          url: `http://upstream.test:${up.port}/base`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        request_limits: {
          path: "/v1/messages",
          model: "m-call",
          max_tokens: 64,
          max_request_bytes: 80,
        },
      }),
    );
    const server = proxy(auth.url, up.port);
    const response = await messages(server.port, {
      path: "/provider/v1/messages",
      body: '{"model":"m-call","max_tokens":64,"messages":[]}',
    });
    expect(response.status).toBe(500);
    // Settled at nothing already, so a retry finds the call's place free.
    expect(auth.reported).toHaveLength(1);
    const [report] = auth.reported;
    expect(report?.conversation_call_id).toBe("call-1");
    expect(report?.exchange_id).toBe(auth.exchanges[0] as string);
    expect(report?.usage).toMatchObject({
      model: "m-call",
      input_tokens: 0,
      output_tokens: 0,
      estimated: false,
    });
  });

  test("a conversation call the provider answered 429 is reported with the provider's status and retry-after, and its caller gets the answer unchanged", async () => {
    const body = JSON.stringify({
      type: "error",
      error: { type: "rate_limit_error", message: "slow down" },
    });
    const up = upstream(
      () =>
        new Response(body, {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "7" },
        }),
    );
    const auth = authorizer(() =>
      Response.json({
        conversation_call_id: "call-1",
        upstream: {
          url: `http://upstream.test:${up.port}/base`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        request_limits: {
          path: "/v1/messages",
          model: "m-call",
          max_tokens: 64,
          max_request_bytes: 80,
        },
      }),
    );
    const server = proxy(auth.url, up.port);
    const response = await messages(server.port, {
      path: "/provider/v1/messages",
      body: '{"model":"m-call","max_tokens":64,"messages":[]}',
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(await response.text()).toBe(body);
    expect(auth.reported).toHaveLength(1);
    expect(auth.provider).toEqual([
      { path: "/usage", status: "429", retryAfter: "7" },
    ]);
  });

  test("a conversation call the provider answered is reported without provider status headers", async () => {
    const up = upstream(() =>
      Response.json({
        type: "message",
        model: "m-call",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
    const auth = authorizer(() =>
      Response.json({
        conversation_call_id: "call-1",
        upstream: {
          url: `http://upstream.test:${up.port}/base`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        request_limits: {
          path: "/v1/messages",
          model: "m-call",
          max_tokens: 64,
          max_request_bytes: 80,
        },
      }),
    );
    const server = proxy(auth.url, up.port);
    const response = await messages(server.port, {
      path: "/provider/v1/messages",
      body: '{"model":"m-call","max_tokens":64,"messages":[]}',
    });
    expect(response.status).toBe(200);
    await response.text();
    await until(() => auth.reported.length === 1);
    expect(auth.provider).toEqual([
      { path: "/usage", status: null, retryAfter: null },
    ]);
  });

  test("a conversation call's grant takes the engine's ?beta=true, which a title's does not", async () => {
    const up = upstream(() =>
      Response.json({
        id: "msg_1",
        model: "m-call",
        usage: { input_tokens: 9, output_tokens: 3 },
      }),
    );
    const auth = authorizer(() =>
      Response.json({
        conversation_call_id: "call-1",
        upstream: {
          url: `http://upstream.test:${up.port}/base`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
        request_limits: {
          path: "/v1/messages",
          model: "m-call",
          max_tokens: 64,
          max_request_bytes: 80,
        },
      }),
    );
    const server = proxy(auth.url, up.port);
    const sent = (body: string) =>
      messages(server.port, { path: "/provider/v1/messages?beta=true", body });
    expect(
      (await sent('{"model":"m-call","max_tokens":64,"messages":[]}')).status,
    ).toBe(200);
    expect(new URL(up.seen[0]?.url ?? "").search).toBe("?beta=true");
    // Its limits hold on that request as on any other.
    expect((await sent('{"model":"m-call","max_tokens":65}')).status).toBe(403);
    expect(up.seen).toHaveLength(1);
  });

  test("a conversation call's grant is refused on any route but the provider's", async () => {
    const auth = authorizer(() =>
      Response.json({
        conversation_call_id: "call-1",
        upstream: { url: "https://upstream.test", headers: [] },
        request_limits: {
          path: "/v1/messages",
          model: "m-call",
          max_tokens: 64,
          max_request_bytes: 80,
        },
      }),
    );
    const server = proxy(auth.url, 1);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/repository/app/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${WORKER_TOKEN}` } },
    );
    expect(response.status).toBe(503);
    // A repository's authorize names no exchange.
    expect(auth.exchanges).toEqual([null]);
  });

  test("streams a response body as it arrives", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const up = upstream(
      () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode("event: one\n\n"));
              await gate;
              controller.enqueue(new TextEncoder().encode("event: two\n\n"));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    const response = await messages(server.port);
    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(new TextDecoder().decode(first?.value)).toBe("event: one\n\n");
    release();
    let rest = "";
    for (;;) {
      const next = await reader?.read();
      if (next === undefined || next.done) break;
      rest += new TextDecoder().decode(next.value);
    }
    expect(rest).toBe("event: two\n\n");
  });

  test("a /v1/responses call has no route: refused before the authorizer or the upstream is asked", async () => {
    const up = upstream(() => Response.json({ id: "resp_1" }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    for (const path of [
      "/provider/v1/responses",
      "/provider/v1/responses?beta=true",
    ]) {
      const refused = await messages(server.port, {
        path,
        body: '{"model":"gpt-5.5","stream":false}',
      });
      expect(refused.status).toBe(404);
      await refused.body?.cancel();
    }
    expect(auth.asked).toEqual([]);
    expect(auth.ledgered).toEqual([]);
    expect(up.seen).toEqual([]);
  });

  test("a Messages call asks the authorizer for its grant without naming a path", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    expect((await messages(server.port)).status).toBe(200);
    expect(auth.asked).toEqual([{ token: WORKER_TOKEN, purpose: "provider" }]);
  });

  describe("the exchange ledger on a Messages call", () => {
    const provider = (up: { port: number }) =>
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]);
    const answered = (status = 200) =>
      Response.json(
        {
          type: "message",
          model: "claude-sonnet-4-5",
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        { status },
      );

    test("waits for the exchange ledger to open the call before calling the upstream, under the id its report carries", async () => {
      const up = upstream(() => answered());
      // Answered slowly: a proxy that did not wait would have gone upstream.
      let seenAtOpen = -1;
      const auth = authorizer(provider(up), undefined, async () => {
        await Bun.sleep(200);
        seenAtOpen = up.seen.length;
        return Response.json({ state: "open" }, { status: 201 });
      });
      const server = proxy(auth.url, up.port);
      const body = '{"model":"claude-sonnet-4-5","max_tokens":64}';
      expect((await messages(server.port, { body })).status).toBe(200);
      expect(seenAtOpen).toBe(0);
      expect(up.seen).toHaveLength(1);
      await until(() => auth.reported.length === 1);
      expect(auth.ledgered).toEqual([
        {
          op: "open",
          exchange_id: auth.reported[0]?.exchange_id ?? "",
          session_id: "sess-1",
          attempt_id: "att-1",
          reserve: expect.objectContaining({
            model: "claude-sonnet-4-5",
            input_tokens: body.length,
            output_tokens: 64,
            estimated: true,
          }),
        },
      ]);
      // The ledger has a route of its own: the authorizer was asked once.
      expect(auth.asked).toHaveLength(1);
    });

    test("a call the ledger does not open is answered 503, never sent, and released", async () => {
      for (const ledgerAnswer of [
        // An API from before the ledger.
        () => Response.json({ code: "NOT_FOUND" }, { status: 404 }),
        () => new Response("down", { status: 503 }),
        () => Response.json({ state: "settled" }),
        () => Response.json({ state: "released" }),
        () => Response.json({ code: "CONFLICT" }, { status: 409 }),
        () => Response.json({ code: "FORBIDDEN" }, { status: 403 }),
        () => new Response("not json"),
      ]) {
        const up = upstream(() => answered());
        const auth = authorizer(provider(up), undefined, ledgerAnswer);
        const server = proxy(auth.url, up.port);
        const response = await messages(server.port);
        expect(response.status).toBe(503);
        await response.body?.cancel();
        // The API may have opened it and lost only its answer.
        await until(() => auth.ledgered.at(-1)?.op === "release");
        const [open] = auth.ledgered;
        const release = auth.ledgered.at(-1);
        expect(open?.op).toBe("open");
        expect(release).toEqual({ ...open, op: "release" } as LedgerRequest);
        expect(up.seen).toEqual([]);
        expect(auth.reported).toEqual([]);
      }
    }, 20_000);

    test("a call the ledger refuses for its session's budget is answered in the Messages error shape, never sent nor released", async () => {
      const up = upstream(() => answered());
      const auth = authorizer(provider(up), undefined, () =>
        Response.json(
          { code: "BUDGET_EXCEEDED", message: "limit reached" },
          { status: 403 },
        ),
      );
      const server = proxy(auth.url, up.port);
      const refused = await messages(server.port);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({
        type: "error",
        error: {
          type: "permission_error",
          message:
            "BUDGET_EXCEEDED: a cost or token limit, or a cost that cannot be counted, refused the call",
          details: { error_code: "budget_exceeded" },
        },
      });
      await Bun.sleep(100);
      expect(auth.ledgered.map((one) => one.op)).toEqual(["open"]);
      expect(up.seen).toEqual([]);
    });

    test("the ledger's budget refusal reads the same in either shape", async () => {
      for (const [shape, said] of SHAPES) {
        const up = upstream(() => answered());
        const auth = authorizer(provider(up), undefined, () =>
          Response.json(
            said({ code: "BUDGET_EXCEEDED", message: "limit reached" }),
            { status: 403 },
          ),
        );
        const server = proxy(auth.url, up.port);
        const refused = await messages(server.port);
        const body = (await refused.json()) as {
          error?: { details?: { error_code?: string } };
        };
        expect([
          shape,
          refused.status,
          body.error?.details?.error_code,
        ]).toEqual([shape, 403, "budget_exceeded"]);
        expect(up.seen).toEqual([]);
      }
    });

    test("the ledger's budget refusal is logged with who refused it, in either shape, and a refusal that names none as unknown", async () => {
      const refusals: Array<[string, Record<string, unknown>, string]> = [
        [
          "Provider call refused: account budget",
          { refused_by: "account", budget_owner: "team" },
          "budget_account",
        ],
        [
          "Provider call refused: session budget",
          { refused_by: "session", budget_owner: null },
          "session_limit",
        ],
      ];
      for (const [shape, said] of SHAPES) {
        for (const [message, fields, reasonCode] of refusals) {
          const up = upstream(() => answered());
          const auth = authorizer(provider(up), undefined, () =>
            Response.json(
              said({
                code: "BUDGET_EXCEEDED",
                message: "limit reached",
                details: {
                  reason_code: reasonCode,
                  ...(reasonCode === "budget_account"
                    ? { budget_owner: "team" }
                    : {}),
                },
              }),
              { status: 403 },
            ),
          );
          const lines: string[] = [];
          const server = proxy(auth.url, up.port, {
            logger: createProxyLogger("warn", (line) => lines.push(line)),
          });
          const refused = await messages(server.port);
          expect([shape, refused.status]).toEqual([shape, 403]);
          await refused.body?.cancel();
          const records = lines
            .map(
              (line) =>
                JSON.parse(line) as {
                  exchange_id?: string;
                  message: string;
                  session_id?: string;
                  fields: Record<string, unknown>;
                },
            )
            .filter((record) => record.message.startsWith("Provider call"));
          expect(records.map((record) => record.message)).toEqual([message]);
          expect(records[0]?.exchange_id).toEqual(expect.any(String));
          expect([shape, records[0]?.session_id, records[0]?.fields]).toEqual([
            shape,
            "sess-1",
            fields,
          ]);
        }
      }
      // An API from before the reason code names no refuser.
      const up = upstream(() => answered());
      const auth = authorizer(provider(up), undefined, () =>
        Response.json(
          { code: "BUDGET_EXCEEDED", message: "limit reached" },
          { status: 403 },
        ),
      );
      const lines: string[] = [];
      const server = proxy(auth.url, up.port, {
        logger: createProxyLogger("warn", (line) => lines.push(line)),
      });
      await (await messages(server.port)).body?.cancel();
      expect(lines.join("\n")).toContain(
        "Provider call refused: unknown budget",
      );
    });

    test("a call that ends while its open waits is released, never sent", async () => {
      const up = upstream(() => answered());
      const auth = authorizer(
        provider(up),
        undefined,
        () => new Promise<Response>(() => {}),
      );
      const cut = new AbortController();
      const server = proxy(auth.url, up.port, {
        exchangeDeadline: () => cut.signal,
      });
      const answering = messages(server.port);
      await until(() => auth.ledgered.length === 1);
      cut.abort(new Error("exchange deadline"));
      await (await answering).body?.cancel();
      await until(() => auth.ledgered.length === 2);
      const [open, release] = auth.ledgered;
      expect(release).toEqual({ ...open, op: "release" } as LedgerRequest);
      expect(up.seen).toEqual([]);
    });

    test("a call the upstream answers with an error is released, and one it answers is not", async () => {
      for (const [status, ops] of [
        [429, ["open", "release"]],
        [500, ["open", "release"]],
        [200, ["open"]],
      ] as const) {
        const up = upstream(() => answered(status));
        const auth = authorizer(provider(up));
        const server = proxy(auth.url, up.port);
        const response = await messages(server.port);
        expect(response.status).toBe(status);
        await response.text();
        await until(() => auth.ledgered.length === ops.length);
        await Bun.sleep(100);
        expect({ status, ops: auth.ledgered.map((one) => one.op) }).toEqual({
          status,
          ops: [...ops],
        });
      }
    }, 20_000);

    test("a release after the upstream's error carries its status and retry-after; the worker gets the answer unchanged", async () => {
      const limited = JSON.stringify({
        type: "error",
        error: { type: "rate_limit_error", message: "slow down" },
      });
      for (const [answer, release] of [
        [
          () =>
            new Response(limited, {
              status: 429,
              headers: {
                "content-type": "application/json",
                "retry-after": "7",
              },
            }),
          { status: "429", retryAfter: "7" },
        ],
        [() => answered(500), { status: "500", retryAfter: null }],
      ] as const) {
        const up = upstream(answer);
        const auth = authorizer(provider(up));
        const server = proxy(auth.url, up.port);
        const response = await messages(server.port);
        const expected = answer();
        expect(response.status).toBe(expected.status);
        expect(response.headers.get("retry-after")).toBe(
          expected.headers.get("retry-after"),
        );
        expect(await response.text()).toBe(await expected.text());
        await until(() => auth.ledgered.length === 2);
        expect(auth.ledgered.map((one) => one.op)).toEqual(["open", "release"]);
        expect(auth.provider).toEqual([
          { path: "/exchanges", status: null, retryAfter: null },
          { path: "/exchanges", ...release },
        ]);
      }
    }, 20_000);

    test("a release the proxy makes on its own carries no provider status", async () => {
      const up = upstream(() => answered());
      const auth = authorizer(provider(up), undefined, () =>
        Response.json({ code: "NOT_FOUND" }, { status: 404 }),
      );
      const server = proxy(auth.url, up.port);
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      await response.text();
      await until(() => auth.ledgered.length === 2);
      expect(auth.ledgered.map((one) => one.op)).toEqual(["open", "release"]);
      expect(auth.provider.map((one) => one.status)).toEqual([null, null]);
      expect(up.seen).toEqual([]);
    });

    test("a call whose upstream refused the connection or failed its certificate is released", async () => {
      const tls = upstream(() => answered(), certificate);
      for (const [url, port] of [
        [`http://upstream.test:${REFUSING_PORT}`, REFUSING_PORT],
        // No upstreamCa: its certificate is from no trusted root.
        [`https://upstream.test:${tls.port}`, tls.port],
      ] as const) {
        const auth = authorizer(granting(url, [["x-api-key", PROVIDER_KEY]]));
        const server = proxy(auth.url, port);
        const answered = await messages(server.port, {
          signal: AbortSignal.timeout(REFUSAL_DEADLINE_MS),
        });
        expect(answered.status).toBe(502);
        await until(() => auth.ledgered.length === 2);
        expect(auth.ledgered.map((one) => one.op)).toEqual(["open", "release"]);
      }
      expect(tls.seen).toEqual([]);
    }, 20_000);

    test("a call whose connection a listener took and dropped after the request is cut, not released", async () => {
      let asked = 0;
      const dropping = Bun.listen<undefined>({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open() {},
          data(socket) {
            asked += 1;
            socket.end();
          },
        },
      });
      servers.push(dropping);
      const auth = authorizer(
        granting(`http://upstream.test:${dropping.port}`, [
          ["x-api-key", PROVIDER_KEY],
        ]),
      );
      const server = proxy(auth.url, dropping.port);
      expect((await messages(server.port)).status).toBe(502);
      await until(() => auth.ledgered.length === 2);
      expect(asked).toBe(1);
      expect(auth.ledgered.map((one) => one.op)).toEqual(["open", "cut"]);
    });

    /**
     * A call whose request reached an upstream that never answers, cut by
     * its deadline: what the worker got, and when, with the ledger answering
     * the cut as `cutAnswer` does.
     */
    async function cutBeforeAnswer(
      cutAnswer: () => Response | Promise<Response>,
    ) {
      const up = upstream(() => new Promise<Response>(() => {}));
      let asked = 0;
      const auth = authorizer(provider(up), undefined, () =>
        asked++ === 0
          ? Response.json({ state: "open" }, { status: 201 })
          : cutAnswer(),
      );
      const deadline = new AbortController();
      const server = proxy(auth.url, up.port, {
        exchangeDeadline: () => deadline.signal,
      });
      const answering = messages(server.port);
      await until(() => up.seen.length === 1);
      const cutAt = performance.now();
      deadline.abort(new Error("exchange deadline"));
      const response = await answering;
      return {
        auth,
        status: response.status,
        body: await response.text(),
        waitedMs: performance.now() - cutAt,
      };
    }

    test("a call cut once its request reached the upstream, before any answer, is cut in the ledger before its worker is answered", async () => {
      const { auth, status, body } = await cutBeforeAnswer(() =>
        Response.json({ state: "estimated" }),
      );
      expect(status).toBe(502);
      expect(body).toContain("upstream connection failed");
      const [open, cut] = auth.ledgered;
      expect(open?.op).toBe("open");
      expect(cut).toEqual({ ...open, op: "cut" } as LedgerRequest);
      expect(auth.ledgered).toHaveLength(2);
      expect(auth.reported).toEqual([]);
    });

    test("a worker that hangs up before any answer has its call cut in the ledger", async () => {
      const up = upstream(() => new Promise<Response>(() => {}));
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      const held = await rawRequest(
        server.port,
        `POST /provider/v1/messages HTTP/1.1\r\nhost: proxy\r\nx-api-key: ${WORKER_TOKEN}\r\ncontent-length: 2`,
        "{}",
      );
      await until(() => up.seen.length === 1);
      held.socket.end();
      await until(() => auth.ledgered.length === 2);
      expect(auth.ledgered.map((one) => one.op)).toEqual(["open", "cut"]);
      expect(auth.reported).toEqual([]);
    });

    test("a cut the API refuses or does not answer within the ledger's wait changes nothing the worker gets", async () => {
      const settled = await cutBeforeAnswer(() =>
        Response.json({ state: "estimated" }),
      );
      const refused = await cutBeforeAnswer(() =>
        Response.json({ code: "BAD_REQUEST" }, { status: 400 }),
      );
      const unanswered = await cutBeforeAnswer(
        () => new Promise<Response>(() => {}),
      );
      for (const one of [refused, unanswered]) {
        expect({ status: one.status, body: one.body }).toEqual({
          status: settled.status,
          body: settled.body,
        });
        expect(one.auth.ledgered.map((request) => request.op)).toEqual([
          "open",
          "cut",
        ]);
      }
      // The wait for the cut is bounded by one ledger request's timeout.
      expect(unanswered.waitedMs).toBeGreaterThan(4_500);
      expect(unanswered.waitedMs).toBeLessThan(8_000);
    }, 20_000);

    test("a worker that hangs up once the answer began is reported as before, never cut", async () => {
      const up = upstream(
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    sseBody([
                      {
                        type: "message_start",
                        message: {
                          model: "claude-sonnet-4-5",
                          usage: { input_tokens: 9 },
                        },
                      },
                    ]),
                  ),
                );
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      const held = await rawRequest(
        server.port,
        `POST /provider/v1/messages HTTP/1.1\r\nhost: proxy\r\nx-api-key: ${WORKER_TOKEN}\r\ncontent-length: 2`,
        "{}",
      );
      expect(await held.answered()).toContain("message_start");
      held.socket.end();
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]?.usage).toMatchObject({ input_tokens: 9 });
      await Bun.sleep(150);
      expect(auth.ledgered.map((one) => one.op)).toEqual(["open"]);
    });

    test("an open call is renewed in the ledger beside each regrant, and not once it has ended", async () => {
      const up = upstream(
        () =>
          new Response(
            new ReadableStream({
              async start(controller) {
                controller.enqueue(
                  new TextEncoder().encode('{"type":"message",'),
                );
                await Bun.sleep(250);
                controller.enqueue(
                  new TextEncoder().encode(
                    '"model":"claude-sonnet-4-5","usage":{"input_tokens":1,"output_tokens":1}}',
                  ),
                );
                controller.close();
              },
            }),
            { headers: { "content-type": "application/json" } },
          ),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port, { regrantIntervalMs: 20 });
      await (await messages(server.port)).text();
      await until(() => auth.reported.length === 1);
      const [open, ...rest] = auth.ledgered;
      expect(open?.op).toBe("open");
      expect(rest.length).toBeGreaterThan(0);
      expect(rest).toEqual(
        rest.map(() => ({ op: "renew", exchange_id: open?.exchange_id ?? "" })),
      );
      // The regrant before each renewal is the authorizer's.
      expect(auth.asked.length).toBeGreaterThan(rest.length);
      const after = auth.ledgered.length;
      await Bun.sleep(150);
      expect(auth.ledgered).toHaveLength(after);
    }, 20_000);
  });

  describe("usage metering", () => {
    const provider = (up: { port: number }) =>
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]);

    test("reports a JSON answer's usage with the grant's ids", async () => {
      const up = upstream(() =>
        Response.json({
          type: "message",
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 10,
            output_tokens: 20,
            cache_creation_input_tokens: 3,
            cache_read_input_tokens: 4,
            cache_creation: {
              ephemeral_5m_input_tokens: 1,
              ephemeral_1h_input_tokens: 2,
            },
          },
        }),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      const response = await messages(server.port);
      expect(response.status).toBe(200);
      await response.json();
      await until(() => auth.reported.length === 1);
      const [report] = auth.reported;
      expect(report?.exchange_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(report).toMatchObject({
        session_id: "sess-1",
        attempt_id: "att-1",
        usage: {
          model: "claude-sonnet-4-5",
          input_tokens: 10,
          output_tokens: 20,
          cache_creation_input_tokens: 3,
          cache_creation_1h_input_tokens: 2,
          cache_read_input_tokens: 4,
        },
      });
    });

    test("a LiteLLM GPT Messages call goes to the upstream's Messages path and is metered from the answer, its tier and searches too", async () => {
      const up = upstream(() =>
        Response.json({
          type: "message",
          model: "gpt-5.5-2026-04-23",
          service_tier: "priority",
          output: [
            { type: "web_search_call", status: "completed" },
            { type: "web_search_call", status: "failed" },
          ],
          usage: {
            input_tokens: 1_000,
            output_tokens: 200,
            cache_read_input_tokens: 50,
          },
        }),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      const response = await messages(server.port, {
        body: '{"model":"gpt-5.5","max_tokens":64}',
      });
      expect(response.status).toBe(200);
      await response.json();
      await until(() => auth.reported.length === 1);
      expect(up.seen.map((seen) => new URL(seen.url).pathname)).toEqual([
        "/v1/messages",
      ]);
      expect(auth.reported[0]?.usage).toMatchObject({
        model: "gpt-5.5-2026-04-23",
        input_tokens: 1_000,
        output_tokens: 200,
        cache_read_input_tokens: 50,
        speed: "fast",
        web_search_requests: 1,
        estimated: false,
      });
    });

    test("reports a streamed answer's message_start input and last message_delta output", async () => {
      const up = upstream(
        () =>
          new Response(
            sseBody([
              {
                type: "message_start",
                message: {
                  model: "claude-sonnet-4-5",
                  usage: { input_tokens: 50, output_tokens: 1 },
                },
              },
              { type: "message_delta", usage: { output_tokens: 7 } },
              { type: "message_delta", usage: { output_tokens: 30 } },
              { type: "message_stop" },
            ]),
            { headers: { "content-type": "text/event-stream" } },
          ),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      await (await messages(server.port)).text();
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]?.usage).toMatchObject({
        model: "claude-sonnet-4-5",
        input_tokens: 50,
        output_tokens: 30,
      });
    });

    test("a worker that hangs up mid-stream is still charged for what was started", async () => {
      const up = upstream(
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    sseBody([
                      {
                        type: "message_start",
                        message: { model: "m", usage: { input_tokens: 9 } },
                      },
                    ]),
                  ),
                );
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      const held = await rawRequest(
        server.port,
        `POST /provider/v1/messages HTTP/1.1\r\nhost: proxy\r\nx-api-key: ${WORKER_TOKEN}\r\ncontent-length: 2`,
        "{}",
      );
      expect(await held.answered()).toContain("message_start");
      held.socket.end();
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]?.usage).toMatchObject({
        model: "m",
        input_tokens: 9,
      });
    });

    test("a Messages call is opened in the ledger and count_tokens is not", async () => {
      const up = upstream((request) =>
        new URL(request.url).pathname.endsWith("/count_tokens")
          ? Response.json({ input_tokens: 12 })
          : Response.json({ id: "msg_1" }),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      await (
        await messages(server.port, {
          path: "/provider/v1/messages/count_tokens",
        })
      ).text();
      await Bun.sleep(100);
      expect(auth.ledgered).toEqual([]);
      const body = '{"model":"claude-sonnet-4-5","max_tokens":64}';
      await (await messages(server.port, { body })).text();
      await until(() => auth.reported.length === 1);
      expect(auth.ledgered).toEqual([
        {
          op: "open",
          exchange_id: auth.reported[0]?.exchange_id ?? "",
          session_id: auth.reported[0]?.session_id ?? "",
          attempt_id: auth.reported[0]?.attempt_id ?? "",
          reserve: expect.objectContaining({
            model: "claude-sonnet-4-5",
            input_tokens: body.length,
            output_tokens: 64,
            estimated: true,
          }),
        },
      ]);
    });

    test("count_tokens and an error answer report nothing; a success without usage is charged from its request", async () => {
      const up = upstream((request) =>
        new URL(request.url).pathname.endsWith("/count_tokens")
          ? Response.json({ input_tokens: 12 })
          : request.headers.get("x-case") === "error"
            ? Response.json(
                { type: "error", usage: { input_tokens: 1 } },
                { status: 400 },
              )
            : Response.json({ id: "msg_1" }),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      await (
        await messages(server.port, {
          path: "/provider/v1/messages/count_tokens",
        })
      ).text();
      await (
        await messages(server.port, {
          headers: { "x-api-key": WORKER_TOKEN, "x-case": "error" },
        })
      ).text();
      await Bun.sleep(100);
      expect(auth.reported).toEqual([]);
      const body = '{"model":"claude-sonnet-4-5","max_tokens":64}';
      await (await messages(server.port, { body })).text();
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]?.usage).toMatchObject({
        model: "claude-sonnet-4-5",
        input_tokens: body.length,
        output_tokens: 64,
        estimated: true,
      });
    });

    test("reports a fast answer's speed and its server tool counts; a request that asked for fast but got no usable answer is reported fast", async () => {
      const tools = {
        web_search_requests: 3,
        web_fetch_requests: 1,
        code_execution_requests: 2,
      };
      const up = upstream((request) =>
        request.headers.get("x-case") === "cut"
          ? Response.json({ id: "msg_1" })
          : new Response(
              sseBody([
                {
                  type: "message_start",
                  message: {
                    model: "claude-opus-5",
                    usage: { input_tokens: 50, speed: "fast" },
                  },
                },
                {
                  type: "message_delta",
                  usage: { output_tokens: 30, server_tool_use: tools },
                },
                { type: "message_stop" },
              ]),
              { headers: { "content-type": "text/event-stream" } },
            ),
      );
      const auth = authorizer(provider(up));
      const server = proxy(auth.url, up.port);
      await (await messages(server.port)).text();
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]?.usage).toMatchObject({
        model: "claude-opus-5",
        speed: "fast",
        ...tools,
        estimated: false,
      });

      const body = '{"model":"claude-opus-5","max_tokens":8,"speed":"fast"}';
      await (
        await messages(server.port, {
          body,
          headers: { "x-api-key": WORKER_TOKEN, "x-case": "cut" },
        })
      ).text();
      await until(() => auth.reported.length === 2);
      expect(auth.reported[1]?.usage).toMatchObject({
        model: "claude-opus-5",
        speed: "fast",
        web_search_requests: 0,
        estimated: true,
      });
    });

    test("a report the authorizer could not take is sent again under the same id; a refused one is not", async () => {
      const up = upstream(() =>
        Response.json({ model: "m", usage: { input_tokens: 1 } }),
      );
      const answers = [503, 200];
      const auth = authorizer(
        provider(up),
        () => new Response(null, { status: answers.shift() ?? 400 }),
      );
      const server = proxy(auth.url, up.port, {
        usageReportBackoffMs: [10, 10],
      });
      await (await messages(server.port)).text();
      await until(() => auth.reported.length === 2);
      expect(auth.reported[1]?.exchange_id).toBe(auth.reported[0]?.exchange_id);

      await (await messages(server.port)).text();
      await until(() => auth.reported.length === 3);
      await Bun.sleep(100);
      expect(auth.reported).toHaveLength(3);
    });

    test("a stopped proxy sends no report again, and says the report went unsent", async () => {
      const up = upstream(() =>
        Response.json({ model: "m", usage: { input_tokens: 1 } }),
      );
      const auth = authorizer(
        provider(up),
        () => new Response(null, { status: 503 }),
      );
      const lines: string[] = [];
      const server = proxy(auth.url, up.port, {
        usageReportBackoffMs: [50, 50],
        logger: createProxyLogger("warn", (line) => lines.push(line)),
      });
      await (await messages(server.port)).text();
      await until(() => auth.reported.length === 1);
      server.stop();
      await Bun.sleep(300);
      expect(auth.reported).toHaveLength(1);
      expect(
        lines.filter((line) => line.includes("Provider usage went unreported")),
      ).toHaveLength(1);
    });

    test("a call whose report was given up on stays in the ledger, and the proxy leaves the session's next call to it", async () => {
      const up = upstream(() =>
        Response.json({ model: "m", usage: { input_tokens: 1 } }),
      );
      const auth = authorizer(
        provider(up),
        () => new Response(null, { status: 503 }),
      );
      const server = proxy(auth.url, up.port, {
        usageReportBackoffMs: [10],
      });
      await (await messages(server.port)).text();
      // The first try and its one retry are both refused: the report is lost.
      await until(() => auth.reported.length === 2);
      await Bun.sleep(100);
      // Not released: its row goes on counting at the session's next open.
      expect(auth.ledgered.map((one) => one.op)).toEqual(["open"]);

      const next = await messages(server.port);
      expect(next.status).toBe(200);
      await next.text();
      expect(auth.ledgered.filter((one) => one.op === "open")).toHaveLength(2);
      expect(up.seen).toHaveLength(2);
    });
  });

  test("the authorizer's refusal reaches the worker, and nothing is sent upstream", async () => {
    const up = upstream(() => new Response("ok"));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    expect(
      (await messages(server.port, { headers: { "x-api-key": "wep_other" } }))
        .status,
    ).toBe(401);
    expect((await messages(server.port, { headers: {} })).status).toBe(401);
    expect(up.seen).toEqual([]);
  });

  test("an authorizer that is down, errs or answers junk fails closed", async () => {
    const up = upstream(() => new Response("ok"));
    for (const answer of [
      () => new Response("boom", { status: 500 }),
      () => Response.json({ session_id: "s" }),
      () => new Response("not json"),
    ]) {
      const auth = authorizer(answer);
      const server = proxy(auth.url, up.port);
      expect((await messages(server.port)).status).toBe(503);
    }
    const nowhere = proxy("http://127.0.0.1:1", up.port);
    expect((await messages(nowhere.port)).status).toBe(503);
    expect(up.seen).toEqual([]);
  });

  describe("an authorizer whose store cannot be read", () => {
    const undecided = () =>
      Response.json(
        {
          code: "BACKEND_UNAVAILABLE",
          message: "Authorization unavailable",
          retryable: true,
        },
        { status: 503, headers: { "retry-after": "1" } },
      );
    const grant = (port: number) =>
      granting(`http://upstream.test:${port}`, [["x-api-key", PROVIDER_KEY]]);
    const quick = { ms: 2_000, backoffMs: [10] };

    test("a provider call is held and asked again, and goes upstream only once granted", async () => {
      const up = upstream(() => Response.json({ id: "msg_1" }));
      const answers = [undecided, undecided];
      const auth = authorizer(
        (body) => answers.shift()?.() ?? grant(up.port)(body),
      );
      const server = proxy(auth.url, up.port, { undecidedHold: quick });
      const response = await messages(server.port);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: "msg_1" });
      expect(auth.asked).toHaveLength(3);
      expect(up.seen).toHaveLength(1);
    });

    test("held for the installation's address list, its 503 says so past the hold, never a provider's failure", async () => {
      const up = upstream(() => new Response("ok"));
      const listPending = () =>
        Response.json(
          {
            code: "BACKEND_UNAVAILABLE",
            message: "The installation's own addresses could not be told",
            retryable: true,
            details: { reason_code: "installation_hosts_pending" },
          },
          { status: 503, headers: { "retry-after": "1" } },
        );
      const lines: string[] = [];
      const auth = authorizer(listPending);
      const server = proxy(auth.url, up.port, {
        undecidedHold: { ms: 60, backoffMs: [10] },
        logger: createProxyLogger("warn", (line) => lines.push(line)),
      });
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      const said = await response.text();
      expect(said).toStartWith("installation_hosts_pending: ");
      expect(said).not.toContain("provider");
      expect(said).not.toContain("egress authorization unavailable");
      expect(up.seen).toEqual([]);
      expect(lines.join("\n")).toContain(
        '"reason_code":"installation_hosts_pending"',
      );
      // Another reason, or none, keeps the plain wording.
      const other = proxy(authorizer(undecided).url, up.port, {
        undecidedHold: { ms: 60, backoffMs: [10] },
      });
      expect(await (await messages(other.port)).text()).toBe(
        "egress authorization unavailable; retry in a few seconds\n",
      );
    });

    test("an undecided answer reads the same in either shape: held, asked again, its reason kept", async () => {
      for (const [shape, said] of SHAPES) {
        const up = upstream(() => Response.json({ id: "msg_1" }));
        const pending = () =>
          Response.json(
            said({
              code: "BACKEND_UNAVAILABLE",
              message: "The installation's own addresses could not be told",
              retryable: true,
              details: { reason_code: "installation_hosts_pending" },
            }),
            { status: 503, headers: { "retry-after": "1" } },
          );
        const answers = [pending];
        const auth = authorizer(
          (body) => answers.shift()?.() ?? grant(up.port)(body),
        );
        const server = proxy(auth.url, up.port, { undecidedHold: quick });
        const granted = await messages(server.port);
        expect([shape, granted.status, auth.asked.length]).toEqual([
          shape,
          200,
          2,
        ]);
        await granted.body?.cancel();
        const held = proxy(authorizer(pending).url, up.port, {
          undecidedHold: { ms: 60, backoffMs: [10] },
        });
        const past = await messages(held.port);
        expect([shape, past.status, await past.text()]).toEqual([
          shape,
          503,
          expect.stringMatching(/^installation_hosts_pending: /),
        ]);
      }
    });

    test("a held call is judged afresh at each ask: refused then, it is refused at once and never sent", async () => {
      const up = upstream(() => new Response("ok"));
      // The attempt lost its session while the call was held.
      const answers = [undecided, () => new Response("x", { status: 403 })];
      const auth = authorizer(
        (body) => answers.shift()?.() ?? grant(up.port)(body),
      );
      const server = proxy(auth.url, up.port, { undecidedHold: quick });
      const response = await messages(server.port);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe(REFUSED_WORDS);
      expect(auth.asked).toHaveLength(2);
      expect(up.seen).toEqual([]);
    });

    test("undecided is never a grant: past the hold the call is answered 503 with Retry-After, and nothing was sent", async () => {
      const up = upstream(() => new Response("ok"));
      const auth = authorizer(undecided);
      const server = proxy(auth.url, up.port, {
        undecidedHold: { ms: 60, backoffMs: [10] },
      });
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toBe(
        "egress authorization unavailable; retry in a few seconds\n",
      );
      expect(auth.asked.length).toBeGreaterThan(1);
      expect(up.seen).toEqual([]);
    });

    test("a slow first answer counts towards the hold", async () => {
      const up = upstream(() => new Response("ok"));
      const auth = authorizer(async () => {
        await Bun.sleep(700);
        return undecided();
      });
      const server = proxy(auth.url, up.port, {
        undecidedHold: { ms: 1_000, backoffMs: [100] },
      });
      const started = performance.now();
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      // 1 s from the first ask; not 0.7 s of it and then a whole hold more.
      expect(performance.now() - started).toBeLessThan(1_400);
      expect(up.seen).toEqual([]);
    });

    test("no ask outlasts the hold: a grant that would come after it is not waited for, and nothing is sent", async () => {
      const up = upstream(() => new Response("ok"));
      let asks = 0;
      const slow = async (body: { token: string }) => {
        asks += 1;
        if (asks === 1) return undecided();
        await Bun.sleep(400);
        return grant(up.port)(body);
      };
      const auth = authorizer(slow as unknown as () => Response);
      const server = proxy(auth.url, up.port, {
        undecidedHold: { ms: 100, backoffMs: [10] },
      });
      const started = performance.now();
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toBe(
        "egress authorization unavailable; retry in a few seconds\n",
      );
      expect(performance.now() - started).toBeLessThan(350);
      await Bun.sleep(400);
      expect(up.seen).toEqual([]);
    });

    test("another 503 or an error is asked again the same, and past the hold it is answered as the outage", async () => {
      const up = upstream(() => new Response("ok"));
      for (const answer of [
        () => Response.json({ code: "BACKEND_UNAVAILABLE" }, { status: 503 }),
        () => new Response("boom", { status: 500 }),
      ]) {
        const auth = authorizer(answer);
        const server = proxy(auth.url, up.port);
        const response = await messages(server.port);
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBe("1");
        expect(await response.text()).toBe(
          "authorizer_unreachable: egress authorizer unreachable, so the call was not sent; retry in a few seconds\n",
        );
        expect(auth.asked.length).toBeGreaterThan(1);
      }
      expect(up.seen).toEqual([]);
    });

    test("seventy model calls in one outage are all held, the sixty-fifth and after too, and all go upstream once the store is back", async () => {
      const up = upstream(() => Response.json({ id: "msg_1" }));
      let down = true;
      const auth = authorizer((body) =>
        down ? undecided() : grant(up.port)(body),
      );
      const server = proxy(auth.url, up.port, {
        undecidedHold: { ms: 3_000, backoffMs: [300] },
        maxExchangesPerClient: 70,
      });
      let answered = 0;
      const calls: Promise<number | null>[] = [];
      for (let call = 0; call < 70; call += 1) {
        calls.push(
          // A connection the proxy closed early shows as no status.
          messages(server.port)
            .then((response) => response.status)
            .catch(() => null)
            .finally(() => {
              answered += 1;
            }),
        );
        // Seventy connections opened in one tick fail locally on macOS.
        await Bun.sleep(5);
      }
      await Bun.sleep(100);
      expect(answered).toBe(0);
      down = false;
      expect(await Promise.all(calls)).toEqual(
        Array.from({ length: 70 }, () => 200),
      );
      expect(up.seen).toHaveLength(70);
    });

    test("seventy model calls of one attempt in one outage are all held to the end of its hold, the sixty-fifth and after too: past it each is answered 503, and nothing was sent", async () => {
      const up = upstream(() => new Response("ok"));
      const auth = authorizer(undecided);
      const server = proxy(auth.url, up.port, {
        // Asked once each: the hold ends before the ask again.
        undecidedHold: { ms: 600, backoffMs: [1_000] },
        maxExchangesPerClient: 70,
      });
      const calls: Promise<{ status: number | null; heldMs: number }>[] = [];
      const started = performance.now();
      for (let call = 0; call < 70; call += 1) {
        calls.push(
          messages(server.port)
            .then(async (response) => {
              await response.text();
              return response.status;
            })
            .catch(() => null)
            .then((status) => ({
              status,
              heldMs: performance.now() - started,
            })),
        );
        await Bun.sleep(5);
      }
      const answered = await Promise.all(calls);
      expect(answered.map(({ status }) => status)).toEqual(
        Array.from({ length: 70 }, () => 503),
      );
      expect(Math.min(...answered.map(({ heldMs }) => heldMs))).toBeGreaterThan(
        500,
      );
      expect(up.seen).toEqual([]);
    });

    test("the object store route is not held: it answers at once what an S3 client sends again", async () => {
      const up = upstream(() => new Response("ok"));
      const auth = authorizer(undecided);
      const server = proxy(auth.url, up.port, { undecidedHold: quick });
      const response = await fetch(
        `http://127.0.0.1:${server.port}/object-store/bucket/key`,
        {
          headers: {
            authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
          },
        },
      );
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toContain(
        "<Code>ServiceUnavailable</Code><Message>egress authorization unavailable; retry in a few seconds</Message>",
      );
      expect(auth.asked).toHaveLength(1);
      expect(up.seen).toEqual([]);
    });

    test("an object store whose address the installation has not judged yet is a 503 to send again that names it, never a refusal", async () => {
      const up = upstream(() => new Response("ok"));
      const auth = authorizer(() =>
        Response.json(
          {
            code: "BACKEND_UNAVAILABLE",
            message: "The object store's address is not judged yet",
            retryable: true,
            details: { reason_code: "object_store_unjudged" },
          },
          { status: 503 },
        ),
      );
      const server = proxy(auth.url, up.port, { undecidedHold: quick });
      const response = await fetch(
        `http://127.0.0.1:${server.port}/object-store/bucket/key`,
        {
          headers: {
            authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
          },
        },
      );
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toContain(
        "<Code>ServiceUnavailable</Code><Message>object_store_unjudged: the installation has not judged the object store's address yet, so the call was not sent; retry in a few seconds</Message>",
      );
      expect(up.seen).toEqual([]);
    });
  });

  describe("an authorizer that cannot be reached or fails is an outage, not a refusal", () => {
    const outage =
      "authorizer_unreachable: egress authorizer unreachable, so the call was not sent; retry in a few seconds";
    const listening = (lines: string[]) =>
      createProxyLogger("warn", (line) => lines.push(line));

    test("no connection at the first ask: a provider call is answered 503 with retry-after and the outage named", async () => {
      const up = upstream(() => new Response("ok"));
      const lines: string[] = [];
      const server = proxy("http://127.0.0.1:1", up.port, {
        logger: listening(lines),
      });
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toBe(`${outage}\n`);
      expect(lines.join("\n")).toContain(
        '"message":"Egress authorizer unreachable"',
      );
      expect(up.seen).toEqual([]);
    });

    test("no connection at the first ask: an object store call is answered in the S3 shape, 503 with retry-after", async () => {
      const up = upstream(() => new Response("ok"));
      const server = proxy("http://127.0.0.1:1", up.port);
      const response = await fetch(
        `http://127.0.0.1:${server.port}/object-store/bucket/key`,
        {
          headers: {
            authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
          },
        },
      );
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toContain(
        "<Code>ServiceUnavailable</Code><Message>authorizer_unreachable: egress authorizer unreachable, so the call was not sent; retry in a few seconds</Message>",
      );
      expect(up.seen).toEqual([]);
    });

    test("a provider call held in a store outage whose next asks find no authorizer goes on being held, and past the hold is answered as the outage", async () => {
      const up = upstream(() => new Response("ok"));
      let asks = 0;
      const going = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch() {
          asks += 1;
          // Gone before the next ask: that one cannot connect.
          setTimeout(() => going.stop(true), 30);
          return Response.json(
            { code: "BACKEND_UNAVAILABLE", retryable: true },
            { status: 503, headers: { "retry-after": "1" } },
          );
        },
      });
      servers.push(going);
      const server = proxy(`http://127.0.0.1:${going.port}`, up.port, {
        undecidedHold: { ms: 600, backoffMs: [150] },
      });
      const started = performance.now();
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toBe(`${outage}\n`);
      expect(asks).toBe(1);
      expect(performance.now() - started).toBeGreaterThan(500);
      expect(up.seen).toEqual([]);
    });

    test("an authorizer's 5xx is the outage: held, then 503 with retry-after", async () => {
      const up = upstream(() => new Response("ok"));
      const lines: string[] = [];
      const auth = authorizer(() => new Response("boom", { status: 502 }));
      const server = proxy(auth.url, up.port, { logger: listening(lines) });
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toBe(`${outage}\n`);
      expect(auth.asked.length).toBeGreaterThan(1);
      const logged = lines.join("\n");
      expect(logged).toContain('"message":"Egress authorizer unreachable"');
      expect(logged).toContain('"status":502');
      expect(up.seen).toEqual([]);
    });

    test("an authorizer's 429 says to ask later, never a refusal: its retry-after is handed on within 1 to 4 seconds, one second without one", async () => {
      const up = upstream(() => new Response("ok"));
      for (const [headers, expected] of [
        [{ "retry-after": "3" }, "3"],
        [{ "retry-after": "7" }, "4"],
        [{ "retry-after": "0" }, "1"],
        [{ "retry-after": "999999" }, "4"],
        [{}, "1"],
        [{ "retry-after": "soon" }, "1"],
      ] as const) {
        const auth = authorizer(
          () => new Response("wait", { status: 429, headers }),
        );
        const server = proxy(auth.url, up.port);
        const response = await messages(server.port);
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBe(expected);
        expect(await response.text()).toBe(`${outage}\n`);
      }
      expect(up.seen).toEqual([]);
    });

    test("an authorizer's 401 to this proxy's own bearer is no refusal of the worker's token: ask again", async () => {
      const up = upstream(() => new Response("ok"));
      const lines: string[] = [];
      const auth = authorizer(() =>
        Response.json(
          {
            error: {
              code: "UNAUTHORIZED",
              message: "Egress authorizer token required",
              retryable: false,
              details: { reason_code: "proxy_token_refused" },
            },
          },
          { status: 401 },
        ),
      );
      const server = proxy(auth.url, up.port, { logger: listening(lines) });
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      expect(await response.text()).toBe(
        "egress authorization unavailable; retry in a few seconds\n",
      );
      expect(lines.join("\n")).toContain(
        '"message":"Egress authorizer refused this proxy\'s bearer"',
      );
      expect(up.seen).toEqual([]);
    });

    test("an authorizer's 400 or 404, or a 200 that cannot be read, is no refusal and no outage: said so, under its own log line", async () => {
      const up = upstream(() => new Response("ok"));
      for (const answer of [
        () => new Response("bad", { status: 400 }),
        () => new Response("nowhere", { status: 404 }),
        () => Response.json({ session_id: "s" }),
      ]) {
        const lines: string[] = [];
        const auth = authorizer(answer);
        const server = proxy(auth.url, up.port, { logger: listening(lines) });
        const response = await messages(server.port);
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBeNull();
        expect(await response.text()).toBe(`${NOT_DECIDED}\n`);
        const logged = lines.join("\n");
        expect(logged).toContain(
          '"message":"Egress authorizer answered something unusable"',
        );
        expect(logged).not.toContain("Egress authorizer unreachable");
      }
      expect(up.seen).toEqual([]);
    });

    test("an authorizer's 401 or 403 is still its refusal", async () => {
      const up = upstream(() => new Response("ok"));
      for (const status of [401, 403]) {
        const auth = authorizer(() => new Response("x", { status }));
        const server = proxy(auth.url, up.port);
        const response = await messages(server.port);
        expect(response.status).toBe(status);
        expect(response.headers.get("retry-after")).toBeNull();
        expect(await response.text()).toBe(REFUSED_WORDS);
      }
    });

    test("an authorizer's redirect is not followed, and is logged apart from both refusals and outages", async () => {
      const up = upstream(() => new Response("ok"));
      const lines: string[] = [];
      const auth = authorizer(
        () =>
          new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${up.port}/authorize` },
          }),
      );
      const server = proxy(auth.url, up.port, { logger: listening(lines) });
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBeNull();
      expect(await response.text()).toBe(`${NOT_DECIDED}\n`);
      expect(auth.asked).toHaveLength(1);
      const logged = lines.join("\n");
      expect(logged).toContain('"message":"Egress authorizer redirected"');
      expect(logged).toContain('"status":302');
      expect(logged).not.toContain("unusable");
      expect(logged).not.toContain("unreachable");
      expect(up.seen).toEqual([]);
    });

    const bearer = { authorization: `Bearer ${WORKER_TOKEN}` };
    const asking = { method: "POST", headers: { "x-api-key": WORKER_TOKEN } };
    const ROUTES: Record<string, [string, RequestInit]> = {
      provider: [
        "/provider/v1/messages?beta=true",
        { ...asking, body: '{"model":"m"}' },
      ],
      count_tokens: [
        "/provider/v1/messages/count_tokens",
        { ...asking, body: '{"model":"m"}' },
      ],
      object_store: [
        "/object-store/bucket/key",
        {
          headers: {
            authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
          },
        },
      ],
      mcp: [
        "/mcp/fake",
        {
          method: "POST",
          headers: { ...bearer, "content-type": "application/json" },
          body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"whoami"}}',
        },
      ],
      packages: ["/packages/npm/left-pad", { headers: bearer }],
      judgment: [
        "/decisions/v1/decisions",
        { method: "POST", headers: bearer, body: '{"model":"m"}' },
      ],
      info_refs: [
        "/repository/info/refs?service=git-upload-pack",
        { headers: bearer },
      ],
      upload_pack: [
        "/repository/git-upload-pack",
        { method: "POST", headers: bearer, body: "0000" },
      ],
      lfs_batch: [
        "/repository/docs/.git/info/lfs/objects/batch",
        {
          method: "POST",
          headers: {
            ...bearer,
            accept: "application/vnd.git-lfs+json",
            "content-type": "application/vnd.git-lfs+json",
          },
          body: JSON.stringify({
            operation: "download",
            objects: [
              {
                oid: new Bun.CryptoHasher("sha256").update("lfs").digest("hex"),
                size: 3,
              },
            ],
          }),
        },
      ],
    };
    /** Which way a route answered: the outage, a refusal, or something else. */
    async function branchOf(port: number, route: string) {
      const [path, init] = ROUTES[route] ?? ["/", {}];
      const response = await fetch(`http://127.0.0.1:${port}${path}`, init);
      const text = await response.text();
      const retryAfter = response.headers.get("retry-after");
      // Where an agent reads the answer, both are one error, told apart by
      // when to ask again.
      const unchecked = text.includes('"code":"address_not_checked"');
      return {
        status: response.status,
        retryAfter,
        said:
          text.includes(outage) || (unchecked && retryAfter !== null)
            ? "outage"
            : text.includes(agentError("FORBIDDEN").message)
              ? "refused"
              : text.includes(NOT_DECIDED) || unchecked
                ? "not decided"
                : text,
      };
    }
    const anOutage = { status: 503, retryAfter: "1", said: "outage" };

    test("every route answers an authorizer's answer the same way: no connection, a 5xx, a 403 and a 200 that is not JSON", async () => {
      const up = upstream(() => new Response("ok"));
      const answers: Record<string, string> = {
        refused_connection: "http://127.0.0.1:1",
        fault: authorizer(() => new Response("boom", { status: 502 })).url,
        forbidden: authorizer(() => new Response("x", { status: 403 })).url,
        not_json: authorizer(
          () =>
            new Response("{not json", {
              headers: { "content-type": "application/json" },
            }),
        ).url,
      };
      const expected = {
        refused_connection: anOutage,
        fault: anOutage,
        forbidden: { status: 403, retryAfter: null, said: "refused" },
        not_json: { status: 503, retryAfter: null, said: "not decided" },
      };
      const seen: Record<string, Record<string, unknown>> = {};
      for (const route of Object.keys(ROUTES)) {
        seen[route] = {};
        for (const [answer, url] of Object.entries(answers)) {
          const server = proxy(url, up.port);
          seen[route][answer] = await branchOf(server.port, route);
        }
      }
      expect(seen).toEqual(
        Object.fromEntries(Object.keys(ROUTES).map((r) => [r, expected])),
      );
      expect(up.seen).toEqual([]);
    });

    /** An authorizer written by hand, so its 200's body stops where a test says. */
    async function rawAuthorizer(answer: (socket: Socket) => void) {
      const sockets: Socket[] = [];
      const state = { asks: 0 };
      const server = createServer((socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        let heard = Buffer.alloc(0);
        let answered = false;
        // Answered once the whole question is in, so the cut falls in the
        // answer's body and not while the proxy is still asking.
        socket.on("data", (chunk: Buffer) => {
          heard = Buffer.concat([heard, chunk]);
          const end = heard.indexOf("\r\n\r\n");
          if (answered || end < 0) return;
          const length = /content-length: *(\d+)/i.exec(
            heard.subarray(0, end).toString(),
          )?.[1];
          if (heard.length < end + 4 + Number(length ?? 0)) return;
          answered = true;
          state.asks += 1;
          answer(socket);
        });
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      servers.push({
        stop() {
          for (const socket of sockets) socket.destroy();
          server.close();
        },
      });
      const { port } = server.address() as { port: number };
      return { url: `http://127.0.0.1:${port}`, state };
    }
    const grantHead =
      "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 200\r\n\r\n";

    test("on every route, a 200 whose body is cut off or outlasts the authorizer's time is the outage, never a refusal", async () => {
      const up = upstream(() => new Response("ok"));
      const lines: string[] = [];
      // The head alone first: the proxy has its 200 before the body is cut.
      const cut = await rawAuthorizer((socket) => {
        socket.write(grantHead);
        setTimeout(() => socket.end('{"session_id":'), 50);
      });
      const stalled = await rawAuthorizer((socket) =>
        socket.write(`${grantHead}{"session_id":`),
      );
      const seen: Record<string, Record<string, unknown>> = {};
      for (const route of Object.keys(ROUTES)) {
        seen[route] = {};
        for (const [answer, auth] of Object.entries({ cut, stalled })) {
          const server = proxy(auth.url, up.port, {
            authorizer: {
              url: auth.url,
              token: AUTHORIZER_TOKEN,
              timeoutMs: 300,
            },
            logger: listening(lines),
          });
          seen[route][answer] = await branchOf(server.port, route);
        }
      }
      const expected = { cut: anOutage, stalled: anOutage };
      expect(seen).toEqual(
        Object.fromEntries(Object.keys(ROUTES).map((r) => [r, expected])),
      );
      expect(cut.state.asks).toBeGreaterThan(9);
      expect(stalled.state.asks).toBeGreaterThanOrEqual(9);
      expect(lines.join("\n")).not.toContain("unusable");
      expect(up.seen).toEqual([]);
    });
  });

  describe("a request body that stops arriving", () => {
    const objectHead = (length = 10) => [
      "PUT /object-store/bucket/key HTTP/1.1",
      "host: 127.0.0.1",
      `authorization: AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
      `content-length: ${length}`,
    ];
    const OBJECT_HEAD = objectHead();

    /**
     * What an S3 was sent before it answered anything, and whether the proxy
     * hung up. `deaf` reads nothing until `hear()`.
     */
    async function rawUpstream({
      answerAt,
      deaf = false,
    }: {
      answerAt?: number;
      deaf?: boolean;
    } = {}) {
      const sockets: Socket[] = [];
      const listen = (socket: Socket) =>
        socket.on("data", (chunk) => {
          state.received += chunk.toString("latin1");
          const head = state.received.indexOf("\r\n\r\n");
          if (
            answerAt !== undefined &&
            head >= 0 &&
            state.received.length - head - 4 >= answerAt
          ) {
            socket.end(
              "HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok",
            );
          }
        });
      const state = {
        received: "",
        closed: false,
        hear() {
          for (const socket of sockets) listen(socket);
        },
      };
      const server = createServer((socket) => {
        sockets.push(socket);
        // With no reader the socket takes in a buffer's worth and no more.
        if (!deaf) listen(socket);
        socket.on("error", () => {});
        socket.on("close", () => {
          state.closed = true;
        });
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      servers.push({
        stop() {
          for (const socket of sockets) socket.destroy();
          server.close();
        },
      });
      const { port } = server.address() as { port: number };
      return { port, state };
    }

    function granted(port: number, length = 10) {
      return Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url: `http://upstream.test:${port}`,
          target: "/bucket/key",
          headers: [["content-length", String(length)]],
        },
      });
    }

    /** One request written by hand, so its body stops where a test says. */
    function raw(
      port: number,
      head: string[],
      send?: (socket: Socket) => unknown,
    ): Promise<{ answer: string; ms: number }> {
      const startedAt = performance.now();
      return new Promise((resolve, reject) => {
        const socket = connect({ host: "127.0.0.1", port });
        let answer = "";
        socket.on("connect", () => {
          socket.write(`${head.join("\r\n")}\r\n\r\n`);
          void send?.(socket);
        });
        socket.on("data", (chunk) => {
          answer += chunk.toString("latin1");
          const end = answer.indexOf("\r\n\r\n");
          if (end < 0) return;
          const length = Number(
            /content-length: (\d+)/i.exec(answer)?.[1] ?? 0,
          );
          if (answer.length - end - 4 < length) return;
          resolve({ answer, ms: performance.now() - startedAt });
          socket.destroy();
        });
        socket.on("error", reject);
        socket.on("close", () => reject(new Error("closed with no answer")));
      });
    }

    test("an object upload that stops half way is answered 503 with Retry-After within the hold, and its upstream is hung up on", async () => {
      const up = await rawUpstream();
      const auth = authorizer(() => granted(up.port));
      const server = proxy(auth.url, up.port, { bodyStallMs: 400 });
      const { answer, ms } = await raw(server.port, OBJECT_HEAD, (socket) =>
        socket.write("1234"),
      );
      expect(answer).toStartWith("HTTP/1.1 503");
      expect(answer.toLowerCase()).toContain("retry-after: 1\r\n");
      expect(answer).toContain(
        "<Code>ServiceUnavailable</Code><Message>request body stalled; retry in a few seconds</Message>",
      );
      // The rest of the body is still owed on this connection.
      expect(answer.toLowerCase()).toContain("connection: close\r\n");
      // The hold, counted from the last byte; never the upstream's patience.
      expect(ms).toBeGreaterThanOrEqual(350);
      expect(ms).toBeLessThan(3_000);
      // Granted, so the signed request went up: its head and what had come.
      expect(up.state.received).toContain("PUT /bucket/key HTTP/1.1");
      expect(up.state.received).toEndWith("\r\n\r\n1234");
      await until(() => up.state.closed);
    });

    test("the first byte is due within the hold of the request's arrival, whatever the authorizer took of it", async () => {
      const up = await rawUpstream();
      const auth = authorizer(async () => {
        await Bun.sleep(700);
        return granted(up.port);
      });
      const server = proxy(auth.url, up.port, {
        bodyStallMs: 1_000,
      });
      const { answer, ms } = await raw(server.port, OBJECT_HEAD);
      expect(answer).toStartWith("HTTP/1.1 503");
      expect(answer.toLowerCase()).toContain("retry-after: 1\r\n");
      // 1 s after the request, not 1 s after the 700 ms grant.
      expect(ms).toBeGreaterThanOrEqual(950);
      expect(ms).toBeLessThan(1_600);
      await until(() => up.state.closed);
    });

    test("bytes already in hand when the grant comes do not start the clock again", async () => {
      const up = await rawUpstream();
      const auth = authorizer(async () => {
        await Bun.sleep(700);
        return granted(up.port);
      });
      const server = proxy(auth.url, up.port, {
        bodyStallMs: 1_000,
      });
      const { answer, ms } = await raw(server.port, OBJECT_HEAD, (socket) =>
        socket.write("1234"),
      );
      expect(answer).toStartWith("HTTP/1.1 503");
      expect(answer).toContain("request body stalled");
      // 1 s after the four bytes, which came with the request: not 1 s
      // after the grant handed them on.
      expect(ms).toBeGreaterThanOrEqual(950);
      expect(ms).toBeLessThan(1_500);
      await until(() => up.state.closed);
    });

    test("a name that is slow to look up does not hide a body that is not coming", async () => {
      const up = await rawUpstream();
      const auth = authorizer(() => granted(up.port));
      const server = proxy(auth.url, up.port, {
        bodyStallMs: 300,
        resolve: async (host) => {
          await Bun.sleep(2_000);
          return host === "upstream.test" ? ["127.0.0.1"] : [];
        },
      });
      const { answer, ms } = await raw(server.port, OBJECT_HEAD);
      expect(answer).toStartWith("HTTP/1.1 503");
      expect(answer).toContain("request body stalled");
      expect(ms).toBeGreaterThanOrEqual(250);
      expect(ms).toBeLessThan(1_500);
      // Nothing was dialled: the lookup had not answered.
      expect(up.state.received).toBe("");
    });

    test("an upload that keeps arriving is not cut, however long it takes", async () => {
      const up = await rawUpstream({ answerAt: 10 });
      const auth = authorizer(() => granted(up.port));
      const server = proxy(auth.url, up.port, { bodyStallMs: 400 });
      const { answer, ms } = await raw(
        server.port,
        OBJECT_HEAD,
        async (socket) => {
          for (const byte of "0123456789") {
            socket.write(byte);
            await Bun.sleep(100);
          }
        },
      );
      expect(answer).toStartWith("HTTP/1.1 200");
      expect(ms).toBeGreaterThan(800);
      expect(up.state.received).toEndWith("\r\n\r\n0123456789");
    });

    test("an upload that stops half way is cut even while the upstream has stopped reading it", async () => {
      // Far more than a socket pair holds, so the proxy's write upstream
      // stops draining long before the worker's half is through.
      const length = 256 * 1024 * 1024;
      const up = await rawUpstream({ deaf: true });
      const auth = authorizer(() => granted(up.port, length));
      const server = proxy(auth.url, up.port, { bodyStallMs: 400 });
      const { answer, ms } = await raw(
        server.port,
        objectHead(length),
        (socket) => socket.write(Buffer.alloc(length / 4, 7)),
      );
      expect(answer).toStartWith("HTTP/1.1 503");
      expect(answer.toLowerCase()).toContain("retry-after: 1\r\n");
      expect(answer).toContain("request body stalled");
      expect(ms).toBeLessThan(10_000);
      // Deaf: nothing of it was read, so the proxy's write never drained.
      expect(up.state.received).toBe("");
      up.state.hear();
      await until(() => up.state.closed, 10_000);
    }, 30_000);

    test("a provider call whose body never arrives is not held past the hold by the wait for a decision", async () => {
      const up = upstream(() => Response.json({ id: "msg_1" }));
      // Each ask takes 700 ms to come back undecided, and the call would be
      // held for five seconds of them.
      const auth = authorizer(async () => {
        await Bun.sleep(700);
        return Response.json(
          { code: "BACKEND_UNAVAILABLE", message: "no", retryable: true },
          { status: 503, headers: { "retry-after": "1" } },
        );
      });
      const server = proxy(auth.url, up.port, {
        bodyStallMs: 1_000,
        undecidedHold: { ms: 5_000, backoffMs: [200] },
      });
      const { answer, ms } = await raw(server.port, [
        "POST /provider/v1/messages?beta=true HTTP/1.1",
        "host: 127.0.0.1",
        `x-api-key: ${WORKER_TOKEN}`,
        "content-length: 13",
      ]);
      expect(answer).toStartWith("HTTP/1.1 503");
      expect(answer.toLowerCase()).toContain("retry-after: 1\r\n");
      expect(answer).toContain("request body stalled");
      expect(ms).toBeGreaterThanOrEqual(950);
      expect(ms).toBeLessThan(1_500);
      expect(up.seen).toEqual([]);
    });

    test("a provider call whose body never arrives is answered the same 503, and nothing goes upstream", async () => {
      const up = upstream(() => Response.json({ id: "msg_1" }));
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}`, [
          ["x-api-key", PROVIDER_KEY],
        ]),
      );
      const server = proxy(auth.url, up.port, { bodyStallMs: 400 });
      const { answer, ms } = await raw(server.port, [
        "POST /provider/v1/messages?beta=true HTTP/1.1",
        "host: 127.0.0.1",
        `x-api-key: ${WORKER_TOKEN}`,
        "content-length: 13",
      ]);
      expect(answer).toStartWith("HTTP/1.1 503");
      expect(answer.toLowerCase()).toContain("retry-after: 1\r\n");
      expect(answer).toContain("request body stalled");
      expect(ms).toBeGreaterThanOrEqual(350);
      expect(ms).toBeLessThan(3_000);
      expect(up.seen).toEqual([]);
    });
  });

  test("a spent budget reads the same in either shape of the authorizer's refusal", async () => {
    const up = upstream(() => new Response("ok"));
    for (const [shape, said] of SHAPES) {
      const spent = proxy(
        authorizer(() =>
          Response.json(
            said({ code: "BUDGET_EXCEEDED", message: "limit reached" }),
            { status: 403 },
          ),
        ).url,
        up.port,
      );
      const refused = await messages(spent.port);
      const body = (await refused.json()) as {
        error?: { details?: { error_code?: string } };
      };
      expect([shape, refused.status, body.error?.details?.error_code]).toEqual([
        shape,
        403,
        "budget_exceeded",
      ]);
    }
    expect(up.seen).toEqual([]);
  });

  test("the authorizer's 409 and 403 pass through", async () => {
    const up = upstream(() => new Response("ok"));
    for (const status of [403, 409]) {
      const auth = authorizer(() => new Response("x", { status }));
      const server = proxy(auth.url, up.port);
      expect((await messages(server.port)).status).toBe(status);
    }
  });

  test("a spent budget is named to the engine in the Messages error shape, and no other 403 is", async () => {
    const up = upstream(() => new Response("ok"));
    const spent = proxy(
      authorizer(() =>
        Response.json(
          { code: "BUDGET_EXCEEDED", message: "limit reached" },
          { status: 403 },
        ),
      ).url,
      up.port,
    );
    const refused = await messages(spent.port);
    expect(refused.status).toBe(403);
    const body = (await refused.json()) as {
      type: string;
      error: {
        type: string;
        message: string;
        details?: { error_code?: string };
      };
    };
    expect(body.type).toBe("error");
    expect(body.error.message).toStartWith("BUDGET_EXCEEDED:");
    // A cause named, so the engine keeps its safety check (a 403 with none
    // it resends without the check, and stops asking for it).
    expect(body.error.details?.error_code).toBe("budget_exceeded");

    const forbidden = proxy(
      authorizer(() =>
        Response.json(
          { code: "FORBIDDEN", message: "BUDGET_EXCEEDED" },
          { status: 403 },
        ),
      ).url,
      up.port,
    );
    const other = await messages(forbidden.port);
    expect(other.status).toBe(403);
    expect(await other.text()).toBe(REFUSED_WORDS);
    expect(up.seen).toEqual([]);
  });

  test("a call of a stopped turn is named turn_stopped to the engine and sent nowhere", async () => {
    const up = upstream(() => new Response("ok"));
    const stopped = proxy(
      authorizer(() =>
        Response.json(
          {
            code: "FORBIDDEN",
            message: "The turn this token's attempt was running was stopped",
            details: { reason_code: "turn_stopped" },
          },
          { status: 403 },
        ),
      ).url,
      up.port,
    );
    const refused = await messages(stopped.port);
    expect(refused.status).toBe(403);
    const body = (await refused.json()) as {
      type: string;
      error: {
        type: string;
        message: string;
        details?: { error_code?: string };
      };
    };
    expect(body.type).toBe("error");
    expect(body.error.type).toBe("permission_error");
    expect(body.error.message).toStartWith("turn_stopped:");
    // Named, as a spent budget is: the engine keeps its safety check.
    expect(body.error.details?.error_code).toBe("turn_stopped");
    expect(up.seen).toEqual([]);
  });

  test("a public registry the session's agent has off is refused with packages_off in the body npm or go prints, and sent nowhere", async () => {
    const up = upstream(() => new Response("ok"));
    const off = proxy(
      authorizer(() =>
        Response.json(
          {
            code: "FORBIDDEN",
            message:
              "The public package registries are off for this session's agent",
            details: { reason_code: "packages_off" },
          },
          { status: 403 },
        ),
      ).url,
      up.port,
    );
    const refused = await fetch(
      `http://127.0.0.1:${off.port}/packages/npm/left-pad`,
      { headers: { authorization: "Bearer wek_test" } },
    );
    expect(refused.status).toBe(403);
    const body = (await refused.json()) as { error: string };
    expect(body.error).toStartWith('{"error":{"code":"packages_off"');
    const go = await fetch(
      `http://127.0.0.1:${off.port}/packages/go/github.com/aws/smithy-go/@v/list`,
      { headers: { authorization: "Bearer wek_test" } },
    );
    expect(go.status).toBe(403);
    expect(go.headers.get("content-type")).toStartWith("text/plain");
    expect(await go.text()).toStartWith('{"error":{"code":"packages_off"');
    expect(up.seen).toEqual([]);
  });

  // cmd/go/internal/web: a longer body is printed as "[Truncated: too long.]".
  const GO_PRINTS_BYTES = 8 * 81;
  test.each([...PACKAGES_OFF_REASONS.keys()])(
    "go prints the whole of a packages_off refusal (%s)",
    async (cause) => {
      const off = proxy(
        authorizer(() =>
          Response.json(
            {
              code: "FORBIDDEN",
              message: "off",
              details: { reason_code: "packages_off", cause },
            },
            { status: 403 },
          ),
        ).url,
        1,
      );
      const refused = await fetch(
        `http://127.0.0.1:${off.port}/packages/go/github.com/pkg/errors/@v/v0.9.1.info`,
        { headers: { authorization: "Bearer wek_test" } },
      );
      const body = await refused.bytes();
      expect(new TextDecoder().decode(body)).toContain(
        String(PACKAGES_OFF_REASONS.get(cause)?.message),
      );
      expect(body.length).toBeLessThanOrEqual(GO_PRINTS_BYTES);
    },
  );

  test("a packages_off refusal says why as the authorizer's cause has it, also in a header Bun prints, gives RubyGems a 409 Bundler does not read as a bad token, and logs one info line", async () => {
    const up = upstream(() => new Response("ok"));
    const lines: string[] = [];
    let details: Record<string, unknown> = {};
    const off = proxy(
      authorizer(() =>
        Response.json(
          {
            code: "FORBIDDEN",
            message:
              "The public package registries are off for this session's agent",
            details: { reason_code: "packages_off", ...details },
          },
          { status: 403 },
        ),
      ).url,
      up.port,
      { logger: createProxyLogger("info", (line) => lines.push(line)) },
    );
    const ask = (path: string) =>
      fetch(`http://127.0.0.1:${off.port}/packages/${path}`, {
        headers: { authorization: `Bearer ${WORKER_TOKEN}` },
      });

    details = {
      agent_id: "0b7c6d5e-4f3a-4b2c-9d1e-0f9a8b7c6d5e",
      cause: "agent_deleted",
    };
    const npm = await ask("npm/left-pad");
    expect(npm.status).toBe(403);
    const deleted = agentErrorJson(
      agentError("PACKAGES_STOPPED", {
        next: "stop",
        fill: {
          why: "this agent was deleted, and a deleted agent's sessions reach no registry",
        },
      }),
    );
    expect(npm.headers.get("x-werft-refusal")).toBe(deleted);
    expect(await npm.json()).toEqual({ error: deleted });

    details = { agent_id: null, cause: "no_agent" };
    const gems = await ask("rubygems/info/rake");
    expect(gems.status).toBe(409);
    expect(gems.headers.get("content-type")).toStartWith("text/plain");
    expect(await gems.text()).toBe(
      `${agentErrorJson(agentError("PACKAGES_NO_AGENT"))}\n`,
    );

    details = {
      agent_id: "0b7c6d5e-4f3a-4b2c-9d1e-0f9a8b7c6d5e",
      cause: "agent_paused",
    };
    const go = await ask("go/github.com/aws/smithy-go/@v/list");
    expect(go.status).toBe(403);
    expect(await go.text()).toContain("this agent is paused");

    // An authorizer from before causes, and one whose details are not ours.
    details = {};
    const old = await ask("npm/left-pad");
    const switchedOff = {
      error: agentErrorJson(agentError("PACKAGES_OFF")),
    };
    expect(await old.json()).toEqual(switchedOff);
    details = { agent_id: "not an id", cause: "toString" };
    const odd = await ask("gosum/lookup/golang.org/x/net@v0.1.0");
    expect(odd.status).toBe(403);
    expect(await odd.json()).toEqual(switchedOff);

    expect(up.seen).toEqual([]);
    const logged = lines
      .map(
        (line) =>
          JSON.parse(line) as {
            level: string;
            message: string;
            fields: Record<string, unknown>;
          },
      )
      .filter((record) => record.message === "Credential route packages off")
      .map(
        ({ level, fields }): Record<string, unknown> => ({ level, ...fields }),
      );
    expect(logged).toEqual([
      {
        level: "info",
        registry: "npm",
        agent_id: "0b7c6d5e-4f3a-4b2c-9d1e-0f9a8b7c6d5e",
        cause: "agent_deleted",
      },
      {
        level: "info",
        registry: "rubygems",
        agent_id: null,
        cause: "no_agent",
      },
      {
        level: "info",
        registry: "go",
        agent_id: "0b7c6d5e-4f3a-4b2c-9d1e-0f9a8b7c6d5e",
        cause: "agent_paused",
      },
      { level: "info", registry: "npm", agent_id: null, cause: null },
      { level: "info", registry: "gosum", agent_id: null, cause: null },
    ]);
    expect(lines.join("\n")).not.toContain(WORKER_TOKEN);
  });

  test("an open exchange whose turn is stopped is cut at the next regrant, recorded at info", async () => {
    let upstreamAborted = false;
    const up = upstream(
      (request) =>
        new Response(
          new ReadableStream({
            async start(controller) {
              request.signal.addEventListener("abort", () => {
                upstreamAborted = true;
              });
              controller.enqueue(new TextEncoder().encode("a"));
              await new Promise<void>(() => {});
            },
          }),
        ),
    );
    let stopped = false;
    const grant = granting(`http://upstream.test:${up.port}`, [
      ["x-api-key", PROVIDER_KEY],
    ]);
    const auth = authorizer((body) =>
      stopped
        ? Response.json(
            {
              code: "FORBIDDEN",
              message: "stopped",
              details: { reason_code: "turn_stopped" },
            },
            { status: 403 },
          )
        : grant(body),
    );
    const lines: string[] = [];
    const server = proxy(auth.url, up.port, {
      regrantIntervalMs: 20,
      regrantGraceMs: 60_000,
      logger: createProxyLogger("info", (line) => lines.push(line)),
    });
    const open = await messages(server.port);
    const reader = open.body?.getReader();
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("a");
    stopped = true;
    let rest = "";
    try {
      for (;;) {
        const next = await reader?.read();
        if (next === undefined || next.done) break;
        rest += new TextDecoder().decode(next.value);
      }
    } catch {}
    expect(rest).toBe("");
    await Bun.sleep(20);
    expect(upstreamAborted).toBe(true);
    const cuts = lines
      .map((line) => JSON.parse(line) as { level: string; message: string })
      .filter((record) => record.message.startsWith("Credential exchange cut"));
    expect(cuts).toEqual([
      expect.objectContaining({
        level: "info",
        message: "Credential exchange cut: its turn was stopped",
      }),
    ]);
  });

  test("an unrouted operation never reaches the authorizer", async () => {
    const up = upstream(() => new Response("ok"));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    expect(
      (await messages(server.port, { path: "/provider/v1/models" })).status,
    ).toBe(404);
    expect(
      (
        await messages(server.port, {
          path: "/repository/git-upload-archive",
          headers: { authorization: `Bearer ${WORKER_TOKEN}` },
        })
      ).status,
    ).toBe(404);
    expect(auth.asked).toEqual([]);
    expect(
      (await fetch(`http://127.0.0.1:${server.port}/healthz`)).status,
    ).toBe(200);
  });

  test("a push is asked about as one", async () => {
    const up = upstream(() => new Response("ok"));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["authorization", "Bearer upstream"],
      ]),
    );
    const server = proxy(auth.url, up.port);
    const origin = `http://127.0.0.1:${server.port}`;
    const headers = { authorization: `Bearer ${WORKER_TOKEN}` };
    for (const path of ["/repository", "/repository/docs/.git"]) {
      await fetch(`${origin}${path}/info/refs?service=git-receive-pack`, {
        headers,
      });
    }
    expect(auth.asked).toEqual([
      { token: WORKER_TOKEN, purpose: "repository", push: true },
      {
        token: WORKER_TOKEN,
        purpose: "repository",
        repository_id: "docs",
        push: true,
      },
    ] as never);
  });

  test("a push larger than the room for bodies passes through, taken off the client no faster than it is read", async () => {
    const MIB = 1024 * 1024;
    let read = () => {};
    const reading = new Promise<void>((resolve) => {
      read = resolve;
    });
    const arrived = createHash("sha256");
    const headers: Array<string | null> = [];
    const store = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      maxRequestBodySize: 1024 * MIB,
      async fetch(request) {
        headers.push(request.headers.get("content-length"));
        await reading;
        for await (const chunk of request.body ?? []) arrived.update(chunk);
        return new Response("taken");
      },
    });
    servers.push(store);
    const auth = authorizer(
      granting(`http://upstream.test:${store.port}`, [
        ["authorization", "Bearer app"],
      ]),
    );
    const server = proxy(auth.url, store.port ?? 0, {
      bodyRooms: { other: 32 * MIB },
    });
    const sent = createHash("sha256");
    const chunk = randomBytes(MIB);
    let chunks = 0;
    const push = fetch(
      `http://127.0.0.1:${server.port}/repository/git-receive-pack`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${WORKER_TOKEN}` },
        body: new ReadableStream({
          pull(controller) {
            if (chunks === 150) return controller.close();
            chunks += 1;
            sent.update(chunk);
            controller.enqueue(chunk);
          },
        }),
      },
    );
    // Until the sockets between them are full, and nothing more is taken.
    let before = -1;
    while (before !== chunks || chunks === 0) {
      before = chunks;
      await Bun.sleep(300);
    }
    expect(chunks).toBeLessThan(60);
    read();
    const answer = await push;
    expect([answer.status, await answer.text()]).toEqual([200, "taken"]);
    expect(chunks).toBe(150);
    expect(arrived.digest("hex")).toBe(sent.digest("hex"));
    expect(headers).toEqual([null]);
  });

  test("an upstream outside the policy is refused even when the authorizer names it", async () => {
    const up = upstream(() => new Response("ok"));
    const auth = authorizer(
      granting(`http://elsewhere.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port, {
      resolve: async () => ["127.0.0.1"],
    });
    expect((await messages(server.port)).status).toBe(403);
    expect(up.seen).toEqual([]);
  });

  describe("the mark on an answer the proxy gave because the store was never reached", () => {
    const storeAt =
      (
        port: number,
        // A null target is none signed.
        signed: { headers?: Array<[string, string]>; target?: null } = {},
      ) =>
      (body: { token: string }) =>
        body.token === WORKER_TOKEN
          ? Response.json({
              session_id: "sess-1",
              attempt_id: "att-1",
              upstream: {
                url: `http://upstream.test:${port}`,
                headers: signed.headers ?? [],
                ...(signed.target === null ? {} : { target: "/bucket/key" }),
              },
            })
          : new Response("unknown", { status: 401 });
    const AUTHORIZATION = `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`;
    const objectGet = (port: number) =>
      fetch(`http://127.0.0.1:${port}/object-store/bucket/key`, {
        headers: { authorization: AUTHORIZATION },
      });
    const MARK = "x-werft-upstream-unreached";
    /** A store that does as `onRequest` says once the request's first bytes came. */
    async function listening(
      onRequest: (socket: Socket) => void,
    ): Promise<number> {
      const raw = createServer((socket) => {
        // The proxy hangs up on what it refuses, mid-write.
        socket.on("error", () => {});
        socket.once("data", () => onRequest(socket));
      });
      await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
      servers.push({ stop: () => raw.close() });
      return (raw.address() as { port: number }).port;
    }
    // Raw, so a header name reaches the proxy spelled as written here.
    const rawStore = (head: string) =>
      listening((socket) =>
        socket.end(`${head}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`),
      );
    async function relayedThrough(port: number) {
      const auth = authorizer(storeAt(port));
      const server = proxy(auth.url, port);
      const response = await objectGet(server.port);
      return {
        status: response.status,
        mark: response.headers.get(MARK),
        body: await response.text(),
      };
    }

    test("a store whose connection is cut before its answer's head: 502, marked", async () => {
      const port = await listening((socket) => socket.destroy());
      const answer = await relayedThrough(port);
      expect(answer.status).toBe(502);
      expect(answer.mark).toBe("1");
      expect(answer.body).toContain(
        "<Message>upstream connection failed</Message>",
      );
    });

    // A reset is a different error from a FIN: ECONNRESET, not a close.
    test("a store that resets the connection before its answer's head: 502, marked", async () => {
      const port = await listening((socket) => socket.resetAndDestroy());
      const answer = await relayedThrough(port);
      expect(answer.status).toBe(502);
      expect(answer.mark).toBe("1");
      expect(answer.body).toContain(
        "<Message>upstream connection failed</Message>",
      );
    });

    test("a store that resets the connection while a large upload is sent: 502, marked", async () => {
      const port = await listening((socket) => socket.resetAndDestroy());
      const size = 8 * 1024 * 1024;
      const auth = authorizer(
        storeAt(port, { headers: [["content-length", String(size)]] }),
      );
      const server = proxy(auth.url, port);
      const response = await fetch(
        `http://127.0.0.1:${server.port}/object-store/bucket/key`,
        {
          method: "PUT",
          headers: { authorization: AUTHORIZATION },
          body: new Uint8Array(size),
        },
      );
      expect([
        response.status,
        response.headers.get(MARK),
        (await response.text()).includes("upstream connection failed"),
      ]).toEqual([502, "1", true]);
    });

    test("a store that has not answered by the exchange's deadline: 502, marked", async () => {
      const up = upstream(() => new Promise<Response>(() => {}));
      const auth = authorizer(storeAt(up.port));
      const deadline = new AbortController();
      const server = proxy(auth.url, up.port, {
        exchangeDeadline: () => deadline.signal,
      });
      const answering = objectGet(server.port);
      await until(() => up.seen.length === 1);
      deadline.abort(new DOMException("exchange deadline", "TimeoutError"));
      const response = await answering;
      expect(response.status).toBe(502);
      expect(response.headers.get(MARK)).toBe("1");
      await response.text();
    });

    test("a store that sent a head, however malformed, answered: 502, unmarked", async () => {
      const answers = [];
      for (const head of [
        "HTTP/1.1 2x0 OK",
        "HTTP/1.1 200 OK\r\nno colon here",
        `HTTP/1.1 200 OK\r\nx-long: ${"a".repeat(65 * 1024)}`,
      ]) {
        const { status, mark, body } = await relayedThrough(
          await rawStore(head),
        );
        answers.push([
          status,
          mark,
          body.includes("upstream connection failed"),
        ]);
      }
      expect(answers).toEqual([
        [502, null, true],
        [502, null, true],
        [502, null, true],
      ]);
    });

    test("a store whose connection ends after its head, before any of its body: 502, unmarked", async () => {
      const port = await listening((socket) =>
        socket.end("HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\n"),
      );
      const answer = await relayedThrough(port);
      expect(answer.status).toBe(502);
      expect(answer.mark).toBeNull();
      expect(answer.body).toContain(
        "<Message>upstream connection failed</Message>",
      );
    });

    test("an upload whose body disagrees with its signed length fails unmarked, shorter or longer", async () => {
      const answers = [];
      for (const [signed, sent] of [
        [10, "abc"],
        [2, "abcde"],
      ] as const) {
        const up = upstream(() => new Promise<Response>(() => {}));
        const auth = authorizer(
          storeAt(up.port, { headers: [["content-length", String(signed)]] }),
        );
        const server = proxy(auth.url, up.port);
        const response = await fetch(
          `http://127.0.0.1:${server.port}/object-store/bucket/key`,
          {
            method: "PUT",
            headers: { authorization: AUTHORIZATION },
            body: sent,
          },
        );
        answers.push([
          response.status,
          response.headers.get(MARK),
          (await response.text()).includes("upstream connection failed"),
        ]);
      }
      expect(answers).toEqual([
        [502, null, true],
        [502, null, true],
      ]);
    });

    test("a 502 the proxy made for another reason than no answer is unmarked", async () => {
      const redirecting = await relayedThrough(
        await rawStore(
          "HTTP/1.1 302 Found\r\nlocation: http://elsewhere.test/",
        ),
      );
      const up = upstream(() => new Response("ok"));
      const unsigned = authorizer(storeAt(up.port, { target: null }));
      const noTarget = await objectGet(proxy(unsigned.url, up.port).port);
      expect([
        [redirecting.status, redirecting.mark, redirecting.body],
        [noTarget.status, noTarget.headers.get(MARK), await noTarget.text()],
      ]).toEqual([
        [502, null, expect.stringContaining("upstream redirected")],
        [
          502,
          null,
          expect.stringContaining("the authorizer signed no request"),
        ],
      ]);
      expect(up.seen).toEqual([]);
    });

    test("a mark the store repeats, lists or names in its Connection header does not reach the worker", async () => {
      const relayed = [];
      for (const fields of [
        `${MARK}: 1\r\n${MARK}: 1`,
        `${MARK}: 1, 1`,
        `connection: ${MARK}\r\n${MARK}: 1`,
      ]) {
        const { status, mark } = await relayedThrough(
          await rawStore(`HTTP/1.1 502 Bad Gateway\r\n${fields}`),
        );
        relayed.push([status, mark]);
      }
      expect(relayed).toEqual([
        [502, null],
        [502, null],
        [502, null],
      ]);
    });

    test("a store that refuses the connection: 502 in the S3 shape, marked", async () => {
      const auth = authorizer(storeAt(REFUSING_PORT));
      const server = proxy(auth.url, REFUSING_PORT);
      const response = await objectGet(server.port);
      expect(response.status).toBe(502);
      expect(response.headers.get("x-werft-upstream-unreached")).toBe("1");
      expect(await response.text()).toContain(
        "<Message>upstream connection failed</Message>",
      );
    });

    test("a store whose name does not resolve: 502, marked", async () => {
      const up = upstream(() => new Response("ok"));
      const auth = authorizer(storeAt(up.port));
      const server = proxy(auth.url, up.port, { resolve: async () => [] });
      const response = await objectGet(server.port);
      expect(response.status).toBe(502);
      expect(response.headers.get("x-werft-upstream-unreached")).toBe("1");
      expect(await response.text()).toContain(
        "<Message>host does not resolve</Message>",
      );
      expect(up.seen).toEqual([]);
    });

    test("a 502 the store sent itself goes through unmarked", async () => {
      const up = upstream(
        () =>
          new Response("<Error><Code>BadGateway</Code></Error>", {
            status: 502,
          }),
      );
      const auth = authorizer(storeAt(up.port));
      const server = proxy(auth.url, up.port);
      const response = await objectGet(server.port);
      expect(response.status).toBe(502);
      expect(response.headers.get("x-werft-upstream-unreached")).toBeNull();
      expect(await response.text()).toBe(
        "<Error><Code>BadGateway</Code></Error>",
      );
    });

    test("the mark a store sends is dropped, however it is spelled", async () => {
      const relayed: Array<[number, string | null]> = [];
      for (const status of ["502 Bad Gateway", "200 OK"]) {
        for (const name of [
          "x-werft-upstream-unreached",
          "X-Werft-Upstream-Unreached",
          "X-WERFT-UPSTREAM-UNREACHED",
        ]) {
          const port = await rawStore(`HTTP/1.1 ${status}\r\n${name}: 1`);
          const auth = authorizer(storeAt(port));
          const server = proxy(auth.url, port);
          const response = await objectGet(server.port);
          await response.text();
          relayed.push([
            response.status,
            response.headers.get("x-werft-upstream-unreached"),
          ]);
        }
      }
      expect(relayed).toEqual([
        [502, null],
        [502, null],
        [502, null],
        [200, null],
        [200, null],
        [200, null],
      ]);
    });
  });

  test("an allowlisted upstream that does not resolve gets 502, not 403", async () => {
    const up = upstream(() => new Response("ok"));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port, {
      resolve: async (host) => {
        throw new Error(`getaddrinfo ENOTFOUND ${host}`);
      },
    });
    expect((await messages(server.port)).status).toBe(502);
    expect(up.seen).toEqual([]);
  });

  test("a redirect is not followed and not relayed", async () => {
    const up = upstream(
      () =>
        new Response(null, {
          status: 307,
          headers: { location: "http://attacker.test/steal" },
        }),
    );
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    const response = await messages(server.port);
    expect(response.status).toBe(502);
    expect(response.headers.get("location")).toBeNull();
    expect(up.seen).toHaveLength(1);
  });

  test("an error body that echoes the credential is withheld", async () => {
    const up = upstream(
      (request) =>
        new Response(
          `invalid key ${request.headers.get("x-api-key")}; set-cookie`,
          { status: 401, headers: { "set-cookie": "s=1" } },
        ),
    );
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    const response = await messages(server.port);
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
    const text = await response.text();
    expect(text).not.toContain(PROVIDER_KEY);
    expect(text).toContain("withheld");
  });

  describe("a provider upstream's 401/403", () => {
    const REFUSED = "Provider upstream refused the credential route";
    function refusals(lines: string[]) {
      return lines
        .map(
          (line) =>
            JSON.parse(line) as {
              level: string;
              message: string;
              session_id?: string;
              fields: Record<string, unknown>;
            },
        )
        .filter((record) => record.message === REFUSED);
    }

    test("is logged at warn with its status and the kind of refusal", async () => {
      const word = crypto.randomUUID();
      const named = (error: object) => () =>
        Response.json({ error: { message: word, ...error } }, { status: 401 });
      const refused =
        (status: number, body: string | null, headers = {}) =>
        () =>
          new Response(body, { status, headers });
      const cases: Array<[string, (request: Request) => Response]> = [
        // A bad key, as Anthropic and OpenAI say it.
        ["authentication_error", named({ type: "authentication_error" })],
        [
          "invalid_api_key",
          named({ type: "invalid_request_error", code: "invalid_api_key" }),
        ],
        // A local server's own check of the Host header.
        ["host_not_allowed", refused(403, `Invalid host header ${word}`)],
        [
          "host_not_allowed",
          refused(
            403,
            `Blocked request. This host ("${word}") is not allowed.`,
          ),
        ],
        // Said by the answer, whatever the status.
        ["host_not_allowed", refused(401, `Invalid host header ${word}`)],
        ["empty", refused(403, null)],
        ["unrecognized", refused(403, `this host is busy ${word}`)],
        ["unrecognized", refused(403, JSON.stringify({ error: word }))],
        ["unrecognized", refused(403, `null ${word}`)],
        ["unrecognized", refused(403, "null")],
        [
          "unrecognized",
          (request) =>
            new Response(`${word} ${request.headers.get("x-api-key")}`, {
              status: 403,
            }),
        ],
        ["unreadable", refused(403, word, { "content-encoding": "gzip" })],
        ["unreadable", refused(403, word.repeat(2_000))],
        // Not said: a 401 alone is a bad key.
        ["authentication_error", named({ type: word })],
        ["authentication_error", refused(401, word)],
        ["authentication_error", refused(401, null)],
        [
          "authentication_error",
          refused(401, word, { "content-encoding": "gzip" }),
        ],
      ];
      let answer = cases[0]?.[1] ?? (() => new Response(null));
      const up = upstream((request) => answer(request));
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}`, [
          ["x-api-key", PROVIDER_KEY],
        ]),
      );
      const lines: string[] = [];
      const server = proxy(auth.url, up.port, {
        logger: createProxyLogger("warn", (line) => lines.push(line)),
      });
      for (const [kind, respond] of cases) {
        answer = respond;
        lines.length = 0;
        const response = await messages(server.port);
        await response.text();
        const [record, ...rest] = refusals(lines);
        expect(rest).toHaveLength(0);
        expect(record?.level).toBe("warn");
        expect(record?.session_id).toBe("sess-1");
        expect(record?.fields).toMatchObject({
          purpose: "provider",
          path: "/v1/messages",
          host: "upstream.test",
          status: response.status,
          upstream_error_kind: kind,
        });
        const all = lines.join("\n");
        for (const kept of [word, PROVIDER_KEY, WORKER_TOKEN]) {
          expect(all).not.toContain(kept);
        }
      }
    });

    test("is not logged for the repository or object store routes", async () => {
      let status = 401;
      const up = upstream(() => new Response("denied", { status }));
      const auth = authorizer((body) =>
        body.token === WORKER_TOKEN
          ? Response.json({
              session_id: "s",
              attempt_id: "a",
              upstream: {
                url: `http://upstream.test:${up.port}/base`,
                headers: [["authorization", "Basic cmVhZGVyOnBhc3M="]],
                ...(body.purpose === "object_store"
                  ? { target: "/bucket/key" }
                  : {}),
              },
            })
          : new Response("no", { status: 401 }),
      );
      const lines: string[] = [];
      const server = proxy(auth.url, up.port, {
        logger: createProxyLogger("debug", (line) => lines.push(line)),
      });
      const requests: Array<[string, Record<string, string>]> = [
        [
          "/repository/info/refs?service=git-upload-pack",
          { authorization: `Bearer ${WORKER_TOKEN}` },
        ],
        [
          "/object-store/bucket/key",
          {
            authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
          },
        ],
      ];
      for (status of [401, 403]) {
        for (const [path, headers] of requests) {
          const response = await fetch(
            `http://127.0.0.1:${server.port}${path}`,
            {
              headers,
            },
          );
          expect(response.status).toBe(status);
          await response.text();
        }
      }
      expect(up.seen).toHaveLength(4);
      expect(refusals(lines)).toHaveLength(0);
    });

    test("is the only status logged that way", async () => {
      let status = 200;
      const up = upstream(() => Response.json({ type: "error" }, { status }));
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}`, [
          ["x-api-key", PROVIDER_KEY],
        ]),
      );
      const lines: string[] = [];
      const server = proxy(auth.url, up.port, {
        logger: createProxyLogger("debug", (line) => lines.push(line)),
      });
      for (status of [200, 400, 404, 429, 500]) {
        expect((await messages(server.port)).status).toBe(status);
      }
      expect(refusals(lines)).toHaveLength(0);
    });
  });

  test("an ordinary error body is relayed, and an encoded one is not", async () => {
    let encoded = false;
    const up = upstream(() =>
      encoded
        ? new Response("\x1f\x8b....", {
            status: 400,
            headers: { "content-encoding": "gzip" },
          })
        : Response.json(
            { type: "error", error: { type: "invalid_request_error" } },
            { status: 400 },
          ),
    );
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    const plain = await messages(server.port);
    expect(plain.status).toBe(400);
    expect(await plain.json()).toEqual({
      type: "error",
      error: { type: "invalid_request_error" },
    });
    encoded = true;
    const hidden = await messages(server.port);
    expect(hidden.status).toBe(400);
    expect(hidden.headers.get("content-encoding")).toBeNull();
    expect(await hidden.text()).toContain("withheld");
  });

  test("dials https by the judged address and checks the catalog's name", async () => {
    const up = upstream(() => Response.json({ ok: true }), certificate);
    const auth = authorizer(
      granting(`https://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    // Kept so a failed dial says why instead of just 502.
    const lines: string[] = [];
    const server = proxy(auth.url, up.port, {
      upstreamCa: certificate.cert,
      logger: createProxyLogger("warn", (line) => lines.push(line)),
    });
    const right = await messages(server.port);
    if (right.status !== 200) {
      throw new Error(`expected 200, got ${right.status}: ${lines.join("\n")}`);
    }
    expect(up.seen).toHaveLength(1);

    // Same address, a name the certificate does not carry: nothing is sent.
    const other = authorizer(
      granting(`https://other.test:${up.port}`, [["x-api-key", PROVIDER_KEY]]),
    );
    const wrong = proxy(other.url, up.port, {
      upstreamCa: certificate.cert,
      policy: {
        allow: [],
        allowPrivate: [{ host: "other.test", port: up.port }],
      },
      resolve: async () => ["127.0.0.1"],
    });
    expect((await messages(wrong.port)).status).toBe(502);
    expect(up.seen).toHaveLength(1);

    // And a certificate from no trusted root is refused too.
    const untrusted = proxy(auth.url, up.port);
    expect((await messages(untrusted.port)).status).toBe(502);
    expect(up.seen).toHaveLength(1);

    // An https upstream by address has no name to check: refused, unsent.
    const byAddress = authorizer(
      granting(`https://127.0.0.1:${up.port}`, [["x-api-key", PROVIDER_KEY]]),
    );
    const literal = proxy(byAddress.url, up.port, {
      upstreamCa: certificate.cert,
      policy: {
        allow: [],
        allowPrivate: [{ host: "127.0.0.1", port: up.port }],
      },
      resolve: async (host) => [host],
    });
    expect((await messages(literal.port)).status).toBe(502);
    expect(up.seen).toHaveLength(1);
  });

  test("routes git's read half with the repository credential", async () => {
    const basic = `Basic ${Buffer.from("reader:repo-pass").toString("base64")}`;
    const up = upstream(
      () =>
        new Response("001e# service=git-upload-pack\n0000", {
          headers: {
            "content-type": "application/x-git-upload-pack-advertisement",
          },
        }),
    );
    const auth = authorizer((body) =>
      body.purpose === "repository" && body.token === WORKER_TOKEN
        ? Response.json({
            session_id: "s",
            attempt_id: "a",
            upstream: {
              url: `http://upstream.test:${up.port}/agent/app.git`,
              headers: [["authorization", basic]],
            },
          })
        : new Response("no", { status: 401 }),
    );
    const server = proxy(auth.url, up.port);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/repository/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${WORKER_TOKEN}` } },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("git-upload-pack");
    expect(new URL(up.seen[0]?.url ?? "").pathname).toBe(
      "/agent/app.git/info/refs",
    );
    expect(up.seen[0]?.headers.authorization).toBe(basic);
  });

  test("asks the authorizer for the repository the path names", async () => {
    const up = upstream(
      () =>
        new Response("001e# service=git-upload-pack\n0000", {
          headers: {
            "content-type": "application/x-git-upload-pack-advertisement",
          },
        }),
    );
    const asked: unknown[] = [];
    const auth = authorizer((body) => {
      asked.push(body);
      return Response.json({
        session_id: "s",
        attempt_id: "a",
        upstream: {
          url: `http://upstream.test:${up.port}/acme/docs.git`,
          headers: [],
        },
      });
    });
    const lines: string[] = [];
    const server = proxy(auth.url, up.port, {
      logger: createProxyLogger("info", (line) => lines.push(line)),
    });
    const response = await fetch(
      `http://127.0.0.1:${server.port}/repository/docs/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${WORKER_TOKEN}` } },
    );
    expect(response.status).toBe(200);
    expect(asked).toEqual([
      { token: WORKER_TOKEN, purpose: "repository", repository_id: "docs" },
    ]);
    expect(new URL(up.seen[0]?.url ?? "").pathname).toBe(
      "/acme/docs.git/info/refs",
    );
    const routed = lines
      .map((line) => JSON.parse(line) as { message: string; fields: unknown })
      .find((entry) => entry.message === "Credential route");
    expect(routed).toMatchObject({
      session_id: "s",
      attempt_id: "a",
      fields: { purpose: "repository", repository_id: "docs", status: 200 },
    });
  });

  test("a success that echoes the credential is cut off before the value", async () => {
    let mode: "header" | "body" | "split" | "encoded" = "header";
    let sendRest: () => void = () => undefined;
    const up = upstream((request) => {
      const echoed = request.headers.get("x-api-key") ?? "";
      if (mode === "header") {
        return Response.json(
          { id: "msg_1" },
          { headers: { "x-debug": echoed } },
        );
      }
      if (mode === "encoded") {
        return new Response("\x1f\x8b....", {
          headers: { "content-encoding": "gzip" },
        });
      }
      const text = `data: {"debug":"${echoed}"}\n\n`;
      const at = text.indexOf(echoed) + 5;
      return new Response(
        new ReadableStream({
          async start(controller) {
            const bytes = new TextEncoder().encode(text);
            if (mode === "split") {
              // The value straddles two chunks, the second sent once the
              // worker has the first.
              controller.enqueue(bytes.subarray(0, at));
              await new Promise<void>((resolve) => {
                sendRest = resolve;
              });
              controller.enqueue(bytes.subarray(at));
            } else {
              controller.enqueue(bytes);
            }
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);

    const header = await messages(server.port);
    expect(header.status).toBe(200);
    expect(header.headers.get("x-debug")).toBeNull();
    expect(await header.json()).toEqual({ id: "msg_1" });

    // In the answer's first bytes: none of it has gone out, so the worker is
    // told the upstream failed.
    mode = "body";
    const whole = await messages(server.port);
    expect(whole.status).toBe(502);
    expect(await whole.text()).toBe("upstream connection failed\n");

    // Past bytes that went out with the head: the connection is cut there,
    // so the worker reads a broken answer, not a short one that looks whole.
    mode = "split";
    const cut = await messages(server.port);
    expect(cut.status).toBe(200);
    sendRest();
    expect(await cut.text().catch(() => "<broken>")).toBe("<broken>");

    mode = "encoded";
    expect((await messages(server.port)).status).toBe(502);
  });

  test("a request body trickled past the deadline ends the exchange and frees its slot", async () => {
    const up = upstream(() => Response.json({ ok: true }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    // Each exchange's deadline fires only when the test says so: a wall-clock
    // deadline also cut the healthy exchange short on a loaded runner.
    const deadlines: AbortController[] = [];
    const server = proxy(auth.url, up.port, {
      exchangeDeadline: () => {
        const deadline = new AbortController();
        deadlines.push(deadline);
        return deadline.signal;
      },
      maxExchangesPerClient: 1,
    });
    // Promises 100 bytes, sends 2, then goes quiet.
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port: server.port,
      socket: { data() {} },
    });
    socket.write(
      `POST /provider/v1/messages HTTP/1.1\r\nhost: proxy\r\nx-api-key: ${WORKER_TOKEN}\r\ncontent-length: 100\r\n\r\n{}`,
    );
    // The trickled exchange is admitted once its deadline starts.
    while (deadlines.length === 0) await Bun.sleep(5);
    // Past the count, this one waits on the trickled exchange's slot, and
    // no exchange of its own has started.
    const waiting = messages(server.port);
    await Bun.sleep(50);
    expect(deadlines).toHaveLength(1);
    deadlines[0]?.abort(new DOMException("deadline", "TimeoutError"));
    // The slot frees as the aborted exchange unwinds, and goes to the one
    // waiting; nothing here waits on the clock, only on that event.
    const next = await waiting;
    expect(next.status).toBe(200);
    await next.text();
    // The trickled request never reached the upstream.
    expect(up.seen).toHaveLength(1);
    socket.end();
  });

  test("an exchange past its client's count waits for one to end, and is then served", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const up = upstream(
      () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode("a"));
              await gate;
              controller.close();
            },
          }),
        ),
    );
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port, { maxExchangesPerClient: 1 });
    const held = await messages(server.port);
    expect(held.status).toBe(200);
    const waiting = messages(server.port);
    await Bun.sleep(50);
    // Waiting, it has asked nothing and sent nothing.
    expect(auth.asked).toHaveLength(1);
    expect(up.seen).toHaveLength(1);
    release();
    await held.text();
    const next = await waiting;
    expect(next.status).toBe(200);
    await next.text();
    expect(auth.asked).toHaveLength(2);
  });

  /** A raw request whose body is sent only as far as `sent`. */
  async function rawRequest(port: number, head: string, sent = "") {
    let answer = "";
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        data(_, bytes) {
          answer += new TextDecoder().decode(bytes);
        },
      },
    });
    socket.write(`${head}\r\n\r\n${sent}`);
    return {
      socket,
      answered: async () => {
        const started = performance.now();
        while (answer === "" && performance.now() - started < 5_000) {
          await Bun.sleep(10);
        }
        return answer;
      },
    };
  }

  describe("past the counts", () => {
    /** An upstream whose every answer streams until its body's model is let go. */
    function gatedUpstream() {
      const gates = new Map<string, () => void>();
      const up = upstream((_, seen) => {
        const model = JSON.parse(seen.at(-1)?.body ?? "{}").model as string;
        const gate = new Promise<void>((open) => gates.set(model, open));
        return new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode("a"));
              await gate;
              controller.close();
            },
          }),
        );
      });
      const models = () =>
        up.seen.map((one) => JSON.parse(one.body).model as string);
      /** Ends the call's stream and reads it out; resolves to its status. */
      const letGo = async (model: string, answer: Promise<Response>) => {
        const response = await answer;
        gates.get(model)?.();
        await response.text();
        return response.status;
      };
      return { up, models, letGo };
    }
    const call = (
      port: number,
      model: string,
      host = "127.0.0.1",
      signal: AbortSignal | null = null,
    ) =>
      fetch(`http://${host}:${port}/provider/v1/messages?beta=true`, {
        method: "POST",
        signal,
        headers: { "x-api-key": WORKER_TOKEN },
        body: JSON.stringify({ model }),
      });
    const granted = (port: number) =>
      authorizer(
        granting(`http://upstream.test:${port}`, [["x-api-key", PROVIDER_KEY]]),
      );

    test("an exchange past the overall count waits, and a call with no retry of its own is served", async () => {
      // A conversation runtime call: one try, no retry; it must not fail
      // only because every slot was busy for a moment.
      const { up, letGo } = gatedUpstream();
      const auth = granted(up.port);
      const server = proxy(auth.url, up.port, { maxExchanges: 1 });
      const held = call(server.port, "held");
      while (up.seen.length === 0) await Bun.sleep(5);
      const once = call(server.port, "once");
      setTimeout(() => void letGo("held", held), 1_000);
      expect(await letGo("once", once)).toBe(200);
    });

    test("a model call that finds no slot within its hold is answered 503 with retry-after, and its body is let go", async () => {
      const { up, letGo } = gatedUpstream();
      const auth = granted(up.port);
      const server = proxy(auth.url, up.port, {
        lineHoldMs: { first: 200, second: 200 },
        bodyRooms: { stored: 100, called: 100 },
        maxExchanges: 1,
      });
      const held = call(server.port, "held");
      while (up.seen.length === 0) await Bun.sleep(5);
      // Two of these do not fit the body budget together.
      const wide = "w".repeat(50);
      const started = performance.now();
      const refused = await call(server.port, wide);
      expect(refused.status).toBe(503);
      expect(refused.headers.get("retry-after")).toBe("1");
      expect(await refused.text()).toBe(
        "no slot came free while the exchange waited its turn; retry in a few seconds\n",
      );
      expect(performance.now() - started).toBeGreaterThanOrEqual(150);
      await letGo("held", held);
      // Had the refused one kept its bytes, this would not fit beside them.
      const fits = call(server.port, wide);
      while (up.seen.length < 2) await Bun.sleep(5);
      await letGo(wide, fits);
      expect((await fits).status).toBe(200);
    });

    test("a client's exchange past thirty-two waits for one of its own as long as the line holds it, and is then answered 503 with retry-after 1", async () => {
      const { up, letGo } = gatedUpstream();
      const auth = granted(up.port);
      const server = proxy(auth.url, up.port, {
        lineHoldMs: { conversation: 200, first: 200, second: 200 },
      });
      const held = Array.from({ length: 32 }, (_, n) =>
        call(server.port, `held-${n}`),
      );
      while (up.seen.length < 32) await Bun.sleep(5);
      const started = performance.now();
      const next = await call(server.port, "thirty-third");
      const waitedMs = performance.now() - started;

      expect(next.status).toBe(503);
      expect(next.headers.get("retry-after")).toBe("1");
      expect(await next.text()).toBe(
        "no slot came free while the exchange waited its turn; retry in a few seconds\n",
      );
      expect(waitedMs).toBeGreaterThanOrEqual(170);
      expect(waitedMs).toBeLessThan(2_000);
      expect(up.seen).toHaveLength(32);
      await Promise.all(held.map((one, n) => letGo(`held-${n}`, one)));
    }, 20_000);

    test("however many of one client's exchanges wait past its count, none is refused: they are served in arrival order", async () => {
      const { up, models, letGo } = gatedUpstream();
      const auth = granted(up.port);
      const server = proxy(auth.url, up.port, { maxExchangesPerClient: 1 });
      const held = call(server.port, "held");
      while (up.seen.length === 0) await Bun.sleep(5);
      // Past the old refusal: as many waiting as may be open, and one more.
      const waiting = call(server.port, "waiting");
      await Bun.sleep(20);
      const third = call(server.port, "third");
      await Bun.sleep(100);
      expect(up.seen).toHaveLength(1);
      await letGo("held", held);
      while (up.seen.length < 2) await Bun.sleep(5);
      expect(await letGo("waiting", waiting)).toBe(200);
      while (up.seen.length < 3) await Bun.sleep(5);
      expect(await letGo("third", third)).toBe(200);
      expect(models()).toEqual(["held", "waiting", "third"]);
    });

    test("a client holding its count with sixty-four more waiting does not hold back another client", async () => {
      const { up, models, letGo } = gatedUpstream();
      const auth = granted(up.port);
      const server = proxy(auth.url, up.port, {
        hostname: "::",
        maxExchangesPerClient: 1,
      });
      const mine = call(server.port, "mine");
      while (up.seen.length === 0) await Bun.sleep(5);
      const mineWaiting = Array.from({ length: 64 }, (_, n) =>
        call(server.port, `mine-${n}`),
      );
      await Bun.sleep(100);
      expect(up.seen).toHaveLength(1);
      const theirs = call(server.port, "theirs", "[::1]");
      while (up.seen.length < 2) await Bun.sleep(5);
      expect(models()).toEqual(["mine", "theirs"]);
      expect(await letGo("theirs", theirs)).toBe(200);
      await letGo("mine", mine);
      for (const [n, one] of mineWaiting.entries()) {
        while (up.seen.length < n + 3) await Bun.sleep(5);
        expect(await letGo(`mine-${n}`, one)).toBe(200);
      }
    }, 20_000);

    test("a client that hangs up while waiting past its own count gives its place back at once", async () => {
      const { up, letGo } = gatedUpstream();
      const auth = granted(up.port);
      const server = proxy(auth.url, up.port, { maxExchangesPerClient: 1 });
      const held = call(server.port, "held");
      while (up.seen.length === 0) await Bun.sleep(5);
      const hangUp = new AbortController();
      const quitter = call(
        server.port,
        "quitter",
        "127.0.0.1",
        hangUp.signal,
      ).catch(() => null);
      await Bun.sleep(50);
      hangUp.abort();
      await quitter;
      await Bun.sleep(50);
      const next = call(server.port, "next");
      const waited = Symbol("waited");
      expect(
        await Promise.race([next, Bun.sleep(200).then(() => waited)]),
      ).toBe(waited);
      await letGo("held", held);
      while (up.seen.length < 2) await Bun.sleep(5);
      expect(await letGo("next", next)).toBe(200);
      expect(up.seen.map((one) => JSON.parse(one.body).model)).toEqual([
        "held",
        "next",
      ]);
    });

    test("past the slots in all, no count of waiting exchanges answers one at once: each waits its turn and is served", async () => {
      const { up, letGo } = gatedUpstream();
      const auth = granted(up.port);
      const server = proxy(auth.url, up.port, { maxExchanges: 1 });
      const held = call(server.port, "held");
      while (up.seen.length === 0) await Bun.sleep(5);
      // More waiting than there are slots, all from the one client.
      const waiting = ["w1", "w2", "w3"].map((model) => {
        const answer = call(server.port, model);
        return { model, answer };
      });
      await Bun.sleep(100);
      expect(up.seen).toHaveLength(1);
      await letGo("held", held);
      for (const [at, { model, answer }] of waiting.entries()) {
        while (up.seen.length < at + 2) await Bun.sleep(5);
        expect(await letGo(model, answer)).toBe(200);
      }
    });

    test("an exchange whose client hangs up while waiting gives its place to the next", async () => {
      const { up, letGo } = gatedUpstream();
      const auth = granted(up.port);
      // One slot, so one may wait: the quitter's place must come free for
      // the next to wait rather than be refused at once.
      const server = proxy(auth.url, up.port, { maxExchanges: 1 });
      const held = call(server.port, "held");
      while (up.seen.length === 0) await Bun.sleep(5);
      const hangUp = new AbortController();
      const quitter = call(
        server.port,
        "quitter",
        "127.0.0.1",
        hangUp.signal,
      ).catch(() => null);
      await Bun.sleep(50);
      hangUp.abort();
      await quitter;
      await Bun.sleep(50);
      const next = call(server.port, "next");
      await Bun.sleep(100);
      setTimeout(() => void letGo("held", held), 0);
      while (up.seen.length < 2) await Bun.sleep(5);
      expect(await letGo("next", next)).toBe(200);
      expect(up.seen.map((one) => JSON.parse(one.body).model)).toEqual([
        "held",
        "next",
      ]);
    });

    test("an exchange served after waiting is judged afresh: a grant ended meanwhile is refused", async () => {
      const { up, letGo } = gatedUpstream();
      let ended = false;
      const grant = granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]);
      const auth = authorizer((body) =>
        ended ? new Response("ended", { status: 401 }) : grant(body),
      );
      const server = proxy(auth.url, up.port, { maxExchanges: 1 });
      const held = call(server.port, "held");
      while (up.seen.length === 0) await Bun.sleep(5);
      const waiting = call(server.port, "waiting");
      await Bun.sleep(50);
      ended = true;
      await letGo("held", held);
      const answer = await waiting;
      expect(answer.status).not.toBe(200);
      await answer.text();
      expect(up.seen).toHaveLength(1);
    });

    test("the wait for a slot does not count against the body's silence", async () => {
      const { up, letGo } = gatedUpstream();
      const auth = granted(up.port);
      const server = proxy(auth.url, up.port, {
        maxExchanges: 1,
        bodyStallMs: 300,
      });
      const held = call(server.port, "held");
      while (up.seen.length === 0) await Bun.sleep(5);
      const body = JSON.stringify({ model: "late" });
      const raw = await rawRequest(
        server.port,
        `POST /provider/v1/messages HTTP/1.1\r\nhost: proxy\r\nx-api-key: ${WORKER_TOKEN}\r\ncontent-length: ${body.length}`,
        body.slice(0, 4),
      );
      // Waits well past the silence allowed, then sends the rest promptly.
      await Bun.sleep(600);
      await letGo("held", held);
      while (auth.asked.length < 2) await Bun.sleep(5);
      raw.socket.write(body.slice(4));
      // A stall would have answered 503 and sent nothing upstream.
      while (up.seen.length < 2) await Bun.sleep(5);
      expect(up.seen.map((one) => JSON.parse(one.body).model)).toEqual([
        "held",
        "late",
      ]);
      raw.socket.end();
    });
  });

  test("a body over the route's cap is refused before the authorizer hears of it", async () => {
    const up = upstream(() => Response.json({ ok: true }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    const declared = await rawRequest(
      server.port,
      `POST /provider/v1/messages HTTP/1.1\r\nhost: proxy\r\nx-api-key: ${WORKER_TOKEN}\r\ncontent-length: ${32 * 1024 * 1024 + 1}`,
    );
    expect(await declared.answered()).toStartWith("HTTP/1.1 413");
    declared.socket.end();
    // Sent chunked, it is read only as far as the cap.
    const big = new Uint8Array(1024 * 1024);
    let chunks = 0;
    const chunked = await fetch(
      `http://127.0.0.1:${server.port}/provider/v1/messages`,
      {
        method: "POST",
        headers: { "x-api-key": WORKER_TOKEN },
        body: new ReadableStream({
          pull(controller) {
            chunks += 1;
            if (chunks > 40) controller.close();
            else controller.enqueue(big);
          },
        }),
      },
    );
    expect(chunked.status).toBe(413);
    expect(chunks).toBeLessThan(40);
    expect(up.seen).toEqual([]);
  });

  test("a chunked body goes upstream whole, with its length", async () => {
    const up = upstream(() => Response.json({ ok: true }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port);
    const parts = ['{"model":', '"m"}'];
    const response = await fetch(
      `http://127.0.0.1:${server.port}/provider/v1/messages`,
      {
        method: "POST",
        headers: { "x-api-key": WORKER_TOKEN },
        body: new ReadableStream({
          pull(controller) {
            const part = parts.shift();
            if (part === undefined) controller.close();
            else controller.enqueue(new TextEncoder().encode(part));
          },
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(up.seen[0]?.body).toBe('{"model":"m"}');
    expect(up.seen[0]?.headers["content-length"]).toBe("13");
  });

  /** "waiting" when `answer` has not settled after `ms`. */
  const stillWaiting = (answer: Promise<unknown>, ms = 100) =>
    Promise.race([answer, Bun.sleep(ms).then(() => "waiting")]);

  test("holds request bodies to one budget across exchanges: one past it waits, and goes once the budget frees", async () => {
    const up = upstream(() => Response.json({ ok: true }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port, {
      bodyRooms: { stored: 100, called: 100 },
    });
    const body = `{"model":"${"m".repeat(68)}"}`;
    expect(body).toHaveLength(80);
    // Admitted with 80 bytes declared and 2 sent, so they stay reserved.
    const held = await rawRequest(
      server.port,
      `POST /provider/v1/messages HTTP/1.1\r\nhost: proxy\r\nx-api-key: ${WORKER_TOKEN}\r\ncontent-length: 80`,
      body.slice(0, 2),
    );
    await Bun.sleep(50);
    const over = messages(server.port, {
      body: `{"model":"${"m".repeat(18)}"}`,
    });
    expect(await stillWaiting(over)).toBe("waiting");
    // Nothing of it reached the authorizer: only the held one was asked.
    expect(auth.asked).toHaveLength(1);
    held.socket.write(body.slice(2));
    expect(await held.answered()).toStartWith("HTTP/1.1 200");
    held.socket.end();
    // Its reservation goes with the exchange, once the answer has ended.
    expect((await over).status).toBe(200);
    expect(up.seen.map((seen) => seen.body.length)).toEqual([80, 30]);
  });

  test("an upstream that answers before the body is out keeps the reservation until the exchange ends", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Answers from the head and never reads the body.
    const early = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode("a"));
              await gate;
              controller.close();
            },
          }),
        ),
    });
    servers.push(early);
    const port = early.port ?? 0;
    const auth = authorizer(
      granting(`http://upstream.test:${port}`, [["x-api-key", PROVIDER_KEY]]),
    );
    const server = proxy(auth.url, port, {
      bodyRooms: { stored: 100, called: 100 },
    });
    const held = await messages(server.port, {
      body: `{"model":"${"m".repeat(68)}"}`,
    });
    expect(held.status).toBe(200);
    const over = messages(server.port, {
      body: `{"model":"${"m".repeat(18)}"}`,
    });
    expect(await stillWaiting(over)).toBe("waiting");
    release();
    await held.text();
    const next = await over;
    expect(next.status).toBe(200);
    await next.text();
  });

  describe("an exchange that never finishes still frees its slot", () => {
    // An upstream that sends one event and then holds the stream open, the
    // way a slow model call does while the worker is interrupted; or, once
    // `hold()` is called, holds its next call without even a head, the way
    // the soak's model held the call it interrupted.
    function holding() {
      const aborted: Promise<void>[] = [];
      let holdNext = false;
      const up = upstream(async (request) => {
        const hungUp = new Promise<void>((resolve) =>
          request.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
        aborted.push(hungUp);
        if (holdNext) {
          holdNext = false;
          await hungUp;
          return new Response("gone", { status: 500 });
        }
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("event: one\n\n"));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      });
      let answer: "grant" | "gone" = "grant";
      const grant = granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]);
      const auth = authorizer((body) =>
        answer === "grant" ? grant(body) : new Response("x", { status: 409 }),
      );
      return {
        up,
        auth,
        hold: () => {
          holdNext = true;
        },
        /** The upstream saw the proxy hang up on the latest exchange. */
        hungUp: () => aborted.at(-1) ?? Promise.resolve(),
        end: () => {
          answer = "gone";
        },
        renew: () => {
          answer = "grant";
        },
      };
    }

    /** A worker's call, streaming unless the upstream holds its head. */
    async function opened(h: ReturnType<typeof holding>, port: number) {
      const worker = new AbortController();
      const seen = h.up.seen.length;
      const answered = fetch(`http://127.0.0.1:${port}/provider/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": WORKER_TOKEN },
        body: '{"model":"m"}',
        signal: worker.signal,
      });
      // A call that fails before the upstream sees it ends the wait too, so
      // the failure surfaces where the call is awaited, not as a timeout.
      let settled = false;
      const settle = () => {
        settled = true;
      };
      answered.then(settle, settle);
      // Past the cap, a refusal comes back without reaching the upstream.
      while (h.up.seen.length === seen && !settled) await Bun.sleep(5);
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const read = async () => {
        reader ??= (await answered).body?.getReader();
        return reader?.read();
      };
      return {
        hangUp: () => worker.abort(),
        streaming: async () => {
          expect((await answered).status).toBe(200);
          expect((await read())?.done).toBe(false);
        },
        /** Whatever the worker is still sent, to its end. */
        drain: async () => {
          try {
            while (!(await read())?.done) {}
          } catch {}
        },
      };
    }

    /** A call is let in, then hung up on and its slot given back. */
    async function admitted(h: ReturnType<typeof holding>, port: number) {
      const call = await opened(h, port);
      await call.streaming();
      call.hangUp();
      await h.hungUp();
    }

    /**
     * Fails naming the wait that has not ended, well inside the test's
     * timeout: each takes milliseconds, and one that stalls would otherwise
     * show only as the whole test timing out.
     */
    async function within<T>(wait: string, done: Promise<T>): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${wait} did not end within 1500ms`)),
          1_500,
        );
      });
      try {
        return await Promise.race([done, stalled]);
      } finally {
        clearTimeout(timer);
      }
    }

    function capped(h: ReturnType<typeof holding>, cap: number) {
      return proxy(h.auth.url, h.up.port, {
        maxExchanges: cap,
        regrantIntervalMs: 20,
      });
    }

    test("a grant cut frees the slot, whether or not the worker still reads", async () => {
      const h = holding();
      const server = capped(h, 1);
      // Mid-stream, the worker reading to the cut.
      const reading = await opened(h, server.port);
      await reading.streaming();
      h.end();
      await reading.drain();
      await h.hungUp();
      h.renew();
      await admitted(h, server.port);
      // Mid-stream, the worker already gone.
      const gone = await opened(h, server.port);
      await gone.streaming();
      gone.hangUp();
      h.end();
      await h.hungUp();
      await Bun.sleep(60);
      h.renew();
      await admitted(h, server.port);
      // Before the upstream's head, the worker reading the refusal.
      h.hold();
      const waiting = await opened(h, server.port);
      h.end();
      await waiting.drain();
      await h.hungUp();
      h.renew();
      await admitted(h, server.port);
    });

    // The soak's leak: the worker is interrupted while the model still holds
    // its call, so the proxy's 502 answers a connection already gone, and
    // Bun pulls such a body once and then neither reads nor cancels it.
    test("a worker that hangs up frees the slot, grant or not", async () => {
      const h = holding();
      const server = proxy(h.auth.url, h.up.port, {
        maxExchanges: 1,
        regrantIntervalMs: 60_000,
      });
      const streaming = await opened(h, server.port);
      await streaming.streaming();
      streaming.hangUp();
      await h.hungUp();
      await Bun.sleep(60);
      await admitted(h, server.port);
      h.hold();
      const waiting = await opened(h, server.port);
      waiting.hangUp();
      await h.hungUp();
      await Bun.sleep(60);
      await admitted(h, server.port);
    });

    test("a worker hanging up while the upstream name is resolving frees the slot", async () => {
      const h = holding();
      let lookups = 0;
      const server = proxy(h.auth.url, h.up.port, {
        maxExchanges: 1,
        // The first lookup never answers.
        resolve: (host) => {
          lookups += 1;
          return lookups === 1
            ? new Promise<string[]>(() => {})
            : Promise.resolve(host === "upstream.test" ? ["127.0.0.1"] : []);
        },
      });
      const worker = new AbortController();
      const stuck = fetch(
        `http://127.0.0.1:${server.port}/provider/v1/messages`,
        {
          method: "POST",
          headers: { "x-api-key": WORKER_TOKEN },
          body: '{"model":"m"}',
          signal: worker.signal,
        },
      ).catch(() => null);
      while (lookups === 0) await Bun.sleep(5);
      worker.abort();
      await stuck;
      await Bun.sleep(60);
      await admitted(h, server.port);
    });

    test("cut and hung-up exchanges never run the cap out", async () => {
      const h = holding();
      const server = capped(h, 2);
      const rounds = [
        { head: "sent", cut: true, hangUp: false },
        { head: "sent", cut: false, hangUp: true },
        { head: "sent", cut: true, hangUp: true },
        { head: "held", cut: true, hangUp: false },
        { head: "held", cut: false, hangUp: true },
        { head: "held", cut: true, hangUp: true },
      ] as const;
      // No pause between rounds: the proxy gives the slot back as the
      // exchange ends, before the upstream can see the hang-up, so `hungUp`
      // already follows the release. A leak still runs the cap of 2 out
      // within the twelve rounds.
      for (const [index, round] of [...rounds, ...rounds].entries()) {
        const at = (wait: string) =>
          `round ${index + 1} ${JSON.stringify(round)}: ${wait}`;
        if (round.head === "held") h.hold();
        const call = await within(at("open"), opened(h, server.port));
        if (round.head === "sent") await within(at("stream"), call.streaming());
        if (round.hangUp) call.hangUp();
        if (round.cut) h.end();
        if (!round.hangUp) await within(at("drain"), call.drain());
        await within(at("upstream hang-up"), h.hungUp());
        h.renew();
      }
      await within("the last call", admitted(h, server.port));
    });
  });

  describe("an open exchange asked about again", () => {
    /** An upstream that streams `a` and then says nothing more. */
    const endless = () =>
      upstream(
        () =>
          new Response(
            new ReadableStream({
              start: (controller) =>
                controller.enqueue(new TextEncoder().encode("a")),
            }),
          ),
      );

    /** Grants, until told a status: its head then, and a body cut off. */
    async function cuttingAuthorizer(port: number) {
      const state = { cutWith: null as number | null, cuts: 0 };
      const grant = JSON.stringify({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url: `http://upstream.test:${port}`,
          headers: [["x-api-key", PROVIDER_KEY]],
        },
      });
      const raw = createServer((socket) => {
        socket.on("error", () => {});
        let heard = "";
        socket.on("data", (chunk: Buffer) => {
          heard += chunk.toString("latin1");
          const end = heard.indexOf("\r\n\r\n");
          const length = /content-length: *(\d+)/i.exec(heard)?.[1] ?? 0;
          if (end < 0 || heard.length < end + 4 + Number(length)) return;
          const asks = heard.startsWith("POST /authorize");
          const hosts = heard.includes("/private-deny HTTP/");
          heard = "";
          if (hosts) {
            socket.end("HTTP/1.1 404 No\r\ncontent-length: 0\r\n\r\n");
            return;
          }
          if (asks && state.cutWith !== null) {
            state.cuts += 1;
            socket.write(
              `HTTP/1.1 ${state.cutWith} No\r\ncontent-length: 200\r\n\r\ncut`,
              () => socket.destroy(),
            );
            return;
          }
          const body = asks ? grant : '{"state":"open"}';
          socket.end(
            `HTTP/1.1 ${asks ? 200 : 201} OK\r\nconnection: close\r\ncontent-length: ${body.length}\r\n\r\n${body}`,
          );
        });
      });
      await new Promise<void>((resolve) => raw.listen(0, "127.0.0.1", resolve));
      servers.push({ stop: () => raw.close() });
      const { port: at } = raw.address() as { port: number };
      return { url: `http://127.0.0.1:${at}`, state };
    }

    /** One open exchange, `a` read; `over` is set once it ends. */
    async function streaming(port: number) {
      const response = await messages(port);
      expect(response.status).toBe(200);
      const reader = response.body?.getReader();
      expect((await reader?.read())?.done).toBe(false);
      const exchange = { over: false };
      const ended = () => {
        exchange.over = true;
      };
      reader?.read().then(ended, ended);
      return exchange;
    }
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(5);
    };

    test("ends on a refusal whose body is cut off, and bears an outage's", async () => {
      const up = endless();
      const auth = await cuttingAuthorizer(up.port);
      const server = proxy(auth.url, up.port, {
        regrantIntervalMs: 20,
        regrantGraceMs: 60_000,
      });
      const exchange = await streaming(server.port);
      auth.state.cutWith = 500;
      await until(() => auth.state.cuts >= 5);
      expect(auth.state.cuts).toBeGreaterThanOrEqual(5);
      expect(exchange.over).toBe(false);
      auth.state.cutWith = 409;
      await until(() => exchange.over);
      expect(exchange.over).toBe(true);
      auth.state.cutWith = null;
      expect((await streaming(server.port)).over).toBe(false);
    });

    test("ends when asking fails in the proxy itself, and only it does", async () => {
      const up = endless();
      let down = false;
      const grant = granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]);
      const auth = authorizer((body) =>
        down ? new Response("x", { status: 500 }) : grant(body),
      );
      const lines: string[] = [];
      const logger = createProxyLogger("warn", (line) => lines.push(line));
      let failing = false;
      const server = proxy(auth.url, up.port, {
        regrantIntervalMs: 20,
        regrantGraceMs: 60_000,
        logger: {
          ...logger,
          warn(message, fields) {
            if (failing && message === "Egress authorizer unreachable") {
              failing = false;
              throw new TypeError(`could not write ${WORKER_TOKEN}`);
            }
            logger.warn(message, fields);
          },
        },
      });
      const first = await streaming(server.port);
      const second = await streaming(server.port);
      failing = true;
      down = true;
      await until(() => first.over || second.over);
      // Well inside the grace, which is an authorizer's that gives no answer.
      expect([first.over, second.over].sort()).toEqual([false, true]);
      down = false;
      await Bun.sleep(60);
      expect([first.over, second.over].sort()).toEqual([false, true]);
      expect((await streaming(server.port)).over).toBe(false);
      const failed = lines.filter((line) => line.includes("Work in the proxy"));
      expect(failed.map((line) => JSON.parse(line).fields)).toEqual([
        {
          work: "regrant",
          error: "TypeError",
          at: expect.stringMatching(/^credential\.test\.ts:\d+:\d+$/),
        },
      ]);
      expect(lines.join("\n")).not.toContain(WORKER_TOKEN);
      expect(lines.join("\n")).not.toContain(PROVIDER_KEY);
    });
  });

  test("an open exchange is cut once its grant ends, not when the authorizer blips", async () => {
    // The first exchange's gate opens; the later ones' never do.
    let release: () => void = () => {};
    const gates = [
      new Promise<void>((resolve) => {
        release = resolve;
      }),
      new Promise<void>(() => {}),
      new Promise<void>(() => {}),
    ];
    let upstreamAborted = false;
    const up = upstream(
      (request) =>
        new Response(
          new ReadableStream({
            async start(controller) {
              request.signal.addEventListener("abort", () => {
                upstreamAborted = true;
              });
              controller.enqueue(new TextEncoder().encode("a"));
              await gates.shift();
              controller.enqueue(new TextEncoder().encode("b"));
              controller.close();
            },
          }),
        ),
    );
    let answer: "grant" | "down" | "gone" = "grant";
    const grant = granting(`http://upstream.test:${up.port}`, [
      ["x-api-key", PROVIDER_KEY],
    ]);
    const auth = authorizer((body) =>
      answer === "grant"
        ? grant(body)
        : new Response("x", { status: answer === "down" ? 500 : 409 }),
    );
    const server = proxy(auth.url, up.port, {
      regrantIntervalMs: 20,
      regrantGraceMs: 60_000,
    });

    // The authorizer failing is not the grant ending: the stream goes on.
    const kept = await messages(server.port);
    const keptReader = kept.body?.getReader();
    expect(new TextDecoder().decode((await keptReader?.read())?.value)).toBe(
      "a",
    );
    answer = "down";
    const asked = auth.asked.length;
    while (auth.asked.length < asked + 3) await Bun.sleep(10);
    answer = "grant";
    release();
    expect(new TextDecoder().decode((await keptReader?.read())?.value)).toBe(
      "b",
    );
    expect((await keptReader?.read())?.done).toBe(true);

    // A refusal while the upstream is still streaming ends the exchange.
    const cut = await messages(server.port);
    const cutReader = cut.body?.getReader();
    expect((await cutReader?.read())?.done).toBe(false);
    answer = "gone";
    // Bun ends the relayed body rather than resetting the connection, so
    // the worker sees a cut-short stream (no `b`, never an SSE stop or a
    // pack's trailer) where the upstream would have waited forever.
    let rest = "";
    try {
      for (;;) {
        const next = await cutReader?.read();
        if (next === undefined || next.done) break;
        rest += new TextDecoder().decode(next.value);
      }
    } catch {}
    expect(rest).toBe("");
    await Bun.sleep(20);
    expect(upstreamAborted).toBe(true);

    // An authorizer that stays down past the grace ends it too.
    upstreamAborted = false;
    answer = "grant";
    const strict = proxy(auth.url, up.port, {
      regrantIntervalMs: 20,
      regrantGraceMs: 100,
    });
    const outage = await messages(strict.port);
    const outageReader = outage.body?.getReader();
    expect((await outageReader?.read())?.done).toBe(false);
    answer = "down";
    let after = "";
    try {
      for (;;) {
        const next = await outageReader?.read();
        if (next === undefined || next.done) break;
        after += new TextDecoder().decode(next.value);
      }
    } catch {}
    expect(after).toBe("");
    await Bun.sleep(20);
    expect(upstreamAborted).toBe(true);
  });

  test("a privately listed upstream that resolves publicly gets no login", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    const server = proxy(auth.url, up.port, {
      resolve: async () => ["127.0.0.1", "8.8.8.8"],
    });
    const response = await messages(server.port);
    expect(response.status).toBe(403);
    expect(up.seen).toEqual([]);
  });

  test("an upstream a private policy names that resolves to metadata gets no login", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    for (const address of [
      "100.100.100.200",
      "fd00:ec2::254",
      "::ffff:100.100.100.200",
      "64:ff9b::a9fe:a9fe",
    ]) {
      // The helper's policy names upstream.test:<port> as private.
      const server = proxy(auth.url, up.port, {
        resolve: async () => [address],
      });
      expect((await messages(server.port)).status, address).toBe(403);
    }
    expect(up.seen).toEqual([]);
  });

  test("of several judged addresses the first alone is dialled, and none after it", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    const auth = authorizer(
      granting(`http://upstream.test:${up.port}`, [
        ["x-api-key", PROVIDER_KEY],
      ]),
    );
    // The upstream listens on 127.0.0.1 alone: nothing answers on ::1.
    let addresses = ["127.0.0.1", "::1"];
    const server = proxy(auth.url, up.port, {
      resolve: async () => addresses,
    });
    expect((await messages(server.port)).status).toBe(200);
    expect(up.seen).toHaveLength(1);
    // The first fails to connect: the POST is not sent to the second.
    addresses = ["::1", "127.0.0.1"];
    expect((await messages(server.port)).status).toBe(502);
    expect(up.seen).toHaveLength(1);
  });

  test("a grant URL spelling a metadata address as one number is judged as that address", async () => {
    const up = upstream(() => Response.json({ id: "msg_1" }));
    for (const spelled of ["1684301000", "0x646464c8", "0144.0144.0144.0310"]) {
      const auth = authorizer(
        granting(`http://${spelled}:${up.port}`, [["x-api-key", PROVIDER_KEY]]),
      );
      const server = proxy(auth.url, up.port, {
        policy: {
          allow: [],
          allowPrivate: [{ host: "100.100.100.200", port: up.port }],
        },
        resolve: async (host) => [host],
      });
      const response = await messages(server.port);
      expect(response.status, spelled).toBe(403);
      expect(await response.text(), spelled).toContain(
        "100.100.100.200 is metadata",
      );
    }
    expect(up.seen).toEqual([]);
  });

  describe("the judgment route", () => {
    const JUDGMENT_TOKEN = "wej_judgment-token";
    const JUDGE_KEY = "sk-judge-key-kept-from-everyone";
    const judgmentGrant = (url: string) =>
      Response.json({
        judgment_id: "judg-1",
        upstream: { url, headers: [["authorization", `Bearer ${JUDGE_KEY}`]] },
      });
    const decide = (
      port: number,
      token: string,
      path = "/decisions/v1/decisions",
    ) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: '{"model":"gpt-6-luna"}',
      });

    test("sends the judge's key, and reports the answer's usage under the judgment, never a session", async () => {
      const up = upstream(() =>
        Response.json({
          model: "gpt-6-luna",
          choice: "yes",
          usage: { input_tokens: 600, output_tokens: 0 },
        }),
      );
      const auth = authorizer((body) =>
        body.token === JUDGMENT_TOKEN && body.purpose === "judgment"
          ? judgmentGrant(`http://upstream.test:${up.port}`)
          : new Response("no", { status: 401 }),
      );
      const server = proxy(auth.url, up.port);
      const response = await decide(server.port, JUDGMENT_TOKEN);
      expect(response.status).toBe(200);
      await response.json();
      expect(auth.asked).toEqual([
        { token: JUDGMENT_TOKEN, purpose: "judgment" },
      ]);
      const [seen] = up.seen;
      expect(new URL(seen?.url ?? "").pathname).toBe("/v1/decisions");
      expect(seen?.headers.authorization).toBe(`Bearer ${JUDGE_KEY}`);
      expect(JSON.stringify(seen)).not.toContain(JUDGMENT_TOKEN);
      await until(() => auth.reported.length === 1);
      const [report] = auth.reported;
      expect(report).toMatchObject({
        judgment_id: "judg-1",
        usage: { model: "gpt-6-luna", input_tokens: 600, output_tokens: 0 },
      });
      expect(Object.keys(report ?? {}).sort()).toEqual([
        "exchange_id",
        "judgment_id",
        "usage",
      ]);
    });

    // What every proxy before judgment grants does with one: its grant
    // parser requires a session and an attempt.
    test("a judgment grant on a session route is refused and reaches nothing", async () => {
      const up = upstream(() => Response.json({ id: "msg_1" }));
      const auth = authorizer(() =>
        judgmentGrant(`http://upstream.test:${up.port}`),
      );
      const server = proxy(auth.url, up.port);
      const response = await messages(server.port);
      expect(response.status).toBe(503);
      await response.text();
      expect(up.seen).toEqual([]);
      expect(auth.reported).toEqual([]);
    });

    test("a session grant on the judgment route is refused and reaches nothing", async () => {
      const up = upstream(() => Response.json({ model: "gpt-6-luna" }));
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}`, [
          ["authorization", `Bearer ${JUDGE_KEY}`],
        ]),
      );
      const server = proxy(auth.url, up.port);
      const response = await decide(server.port, WORKER_TOKEN);
      expect(response.status).toBe(503);
      await response.text();
      expect(up.seen).toEqual([]);
      expect(auth.reported).toEqual([]);
    });

    test("the judge's error answers are relayed and their bodies, which name the key's last characters, never logged", async () => {
      // ASSUMPTION (decisions-api.fixture.ts): OpenAI's usual error envelope.
      const suffix = JUDGE_KEY.slice(-4);
      for (const status of [401, 403, 429, 500]) {
        const up = upstream(() =>
          Response.json(
            {
              error: {
                message: `Incorrect API key provided: sk-...${suffix}.`,
                type: "invalid_request_error",
                code: "invalid_api_key",
              },
            },
            { status },
          ),
        );
        const auth = authorizer(() =>
          judgmentGrant(`http://upstream.test:${up.port}`),
        );
        const lines: string[] = [];
        const server = proxy(auth.url, up.port, {
          logger: createProxyLogger("debug", (line) => lines.push(line)),
        });
        const response = await decide(server.port, JUDGMENT_TOKEN);
        expect(response.status).toBe(status);
        await response.text();
        expect(lines.length).toBeGreaterThan(0);
        const logged = lines.join("\n");
        expect(logged).not.toContain(suffix);
        expect(logged).not.toContain("Incorrect API key");
        expect(auth.reported).toEqual([]);
      }
    });

    test("a judgment is charged at the request's model even when the answer names a dated one", async () => {
      const up = upstream(() =>
        Response.json({
          model: "gpt-6-luna-2026-11-01",
          answers: [{ type: "refusal", name: "achievement" }],
          usage: { input_tokens: 598 },
        }),
      );
      const auth = authorizer(() =>
        judgmentGrant(`http://upstream.test:${up.port}`),
      );
      const server = proxy(auth.url, up.port);
      const response = await decide(server.port, JUDGMENT_TOKEN);
      expect(response.status).toBe(200);
      await response.json();
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]?.usage).toMatchObject({
        model: "gpt-6-luna",
        input_tokens: 598,
        estimated: false,
      });
    });

    test("a judgment answer's tier and searches are metered as on every JSON path", async () => {
      const up = upstream(() =>
        Response.json({
          model: "gpt-6-luna",
          service_tier: "priority",
          output: [
            { type: "web_search_call", status: "completed" },
            { type: "web_search_call", status: "failed" },
          ],
          usage: { input_tokens: 598 },
        }),
      );
      const auth = authorizer(() =>
        judgmentGrant(`http://upstream.test:${up.port}`),
      );
      const server = proxy(auth.url, up.port);
      const response = await decide(server.port, JUDGMENT_TOKEN);
      expect(response.status).toBe(200);
      await response.json();
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]?.usage).toMatchObject({
        model: "gpt-6-luna",
        input_tokens: 598,
        speed: "fast",
        web_search_requests: 1,
        estimated: false,
      });
    });

    test("a documented Decisions answer, which names no model, is charged at the request's model as read", async () => {
      const up = upstream(() =>
        Response.json({
          answers: [
            {
              type: "choice",
              name: "achievement",
              choice: "yes",
              probabilities: [
                { value: "yes", probability: 0.94 },
                { value: "no", probability: 0.06 },
              ],
              confidence: 0.94,
            },
          ],
          usage: {
            input_tokens: 612,
            input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
          },
        }),
      );
      const auth = authorizer(() =>
        judgmentGrant(`http://upstream.test:${up.port}`),
      );
      const server = proxy(auth.url, up.port);
      const response = await decide(server.port, JUDGMENT_TOKEN);
      expect(response.status).toBe(200);
      await response.json();
      await until(() => auth.reported.length === 1);
      expect(auth.reported[0]?.usage).toMatchObject({
        model: "gpt-6-luna",
        input_tokens: 612,
        output_tokens: 0,
        estimated: false,
      });
    });

    const decided = () =>
      Response.json({ model: "gpt-6-luna", usage: { input_tokens: 600 } });

    test("a judgment call opens its exchange before it goes upstream, under its judgment and no session, and its report carries the same id", async () => {
      const up = upstream(() => decided());
      // Answered slowly: a proxy that did not wait would have gone upstream.
      let seenAtOpen = -1;
      const auth = authorizer(
        () => judgmentGrant(`http://upstream.test:${up.port}`),
        undefined,
        async () => {
          await Bun.sleep(200);
          seenAtOpen = up.seen.length;
          return Response.json({ state: "open" }, { status: 201 });
        },
      );
      const server = proxy(auth.url, up.port);
      const response = await decide(server.port, WORKER_TOKEN);
      expect(response.status).toBe(200);
      await response.json();
      expect(seenAtOpen).toBe(0);
      await until(() => auth.reported.length === 1);
      expect(auth.ledgered).toEqual([
        {
          op: "open",
          exchange_id: auth.reported[0]?.exchange_id ?? "",
          judgment_id: "judg-1",
          reserve: expect.objectContaining({
            model: "gpt-6-luna",
            input_tokens: '{"model":"gpt-6-luna"}'.length,
            estimated: true,
          }),
        },
      ]);
    });

    test("a judgment call the ledger does not open is answered 503, never sent, and released", async () => {
      const up = upstream(() => decided());
      // An API from before judgments had a ledger.
      const auth = authorizer(
        () => judgmentGrant(`http://upstream.test:${up.port}`),
        undefined,
        () => Response.json({ code: "BAD_REQUEST" }, { status: 400 }),
      );
      const server = proxy(auth.url, up.port);
      const response = await decide(server.port, WORKER_TOKEN);
      expect(response.status).toBe(503);
      await response.body?.cancel();
      await until(() => auth.ledgered.length === 2);
      const [open, release] = auth.ledgered;
      expect(open?.judgment_id).toBe("judg-1");
      expect(release).toEqual({ ...open, op: "release" } as LedgerRequest);
      expect(up.seen).toEqual([]);
      expect(auth.reported).toEqual([]);
    });

    test("a judgment call the provider answered with an error is released, never reported", async () => {
      const up = upstream(() =>
        Response.json({ error: { type: "server_error" } }, { status: 500 }),
      );
      const auth = authorizer(() =>
        judgmentGrant(`http://upstream.test:${up.port}`),
      );
      const server = proxy(auth.url, up.port);
      const response = await decide(server.port, WORKER_TOKEN);
      expect(response.status).toBe(500);
      await response.body?.cancel();
      await until(() => auth.ledgered.length === 2);
      expect(auth.ledgered.map((one) => one.op)).toEqual(["open", "release"]);
      expect(auth.ledgered[1]?.judgment_id).toBe("judg-1");
      expect(auth.reported).toEqual([]);
    });

    test("a judgment call cut once it reached the upstream, before any answer, is cut in the ledger", async () => {
      const up = upstream(() => new Promise<Response>(() => {}));
      const auth = authorizer(() =>
        judgmentGrant(`http://upstream.test:${up.port}`),
      );
      const deadline = new AbortController();
      const server = proxy(auth.url, up.port, {
        exchangeDeadline: () => deadline.signal,
      });
      const answering = decide(server.port, WORKER_TOKEN);
      await until(() => up.seen.length === 1);
      deadline.abort(new Error("exchange deadline"));
      const response = await answering;
      expect(response.status).toBe(502);
      await response.body?.cancel();
      const [open, cut] = auth.ledgered;
      expect(open?.judgment_id).toBe("judg-1");
      expect(cut).toEqual({ ...open, op: "cut" } as LedgerRequest);
      expect(auth.ledgered).toHaveLength(2);
      expect(auth.reported).toEqual([]);
    });
  });

  describe("the remote MCP route", () => {
    const SERVICE_ACCOUNT = "sa-value-kept-from-the-worker";
    const call = (
      port: number,
      body: string,
      method = "POST",
      signal?: AbortSignal,
    ) =>
      fetch(`http://127.0.0.1:${port}/mcp/fake`, {
        method,
        ...(signal === undefined ? {} : { signal }),
        headers: {
          authorization: `Bearer ${WORKER_TOKEN}`,
          "content-type": "application/json",
          "mcp-session-id": "mcp-1",
        },
        ...(body === "" ? {} : { body }),
      });
    const TOOLS_CALL =
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"whoami"}}';
    const UNAUTHORIZED = `${agentErrorJson(agentError("MCP_ACCOUNT_REFUSED"))}\n`;

    test("[보안] an answer it cannot pass on is told the same way, whatever was in it", async () => {
      const told = async (answer: () => Response) => {
        const up = upstream(answer);
        const auth = authorizer(
          granting(`http://upstream.test:${up.port}/mcp`, [
            ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
          ]),
        );
        const response = await call(proxy(auth.url, up.port).port, TOOLS_CALL);
        return {
          status: response.status,
          mark: response.headers.get(WERFT_ERROR_HEADER),
          body: await response.text(),
        };
      };
      const same = {
        status: 500,
        mark: "1",
        body: `${agentErrorJson(agentError("MCP_ANSWER_UNUSABLE"))}\n`,
      };
      for (const [body, headers] of [
        [`no such key: ${SERVICE_ACCOUNT}`, {}],
        ["x".repeat(2 * 1024 * 1024), {}],
        ["plain", { "content-encoding": "br" }],
      ] as const) {
        expect(
          await told(() => new Response(body, { status: 500, headers })),
        ).toEqual(same);
      }
    });

    test("[보안] the other server's own words are marked as its own, whatever it says of them", async () => {
      const body = `${agentErrorJson(agentError("MCP_SERVER_UNAVAILABLE"))}\n`;
      for (const status of [200, 403, 500]) {
        const up = upstream(
          () =>
            new Response(body, {
              status,
              headers: { [WERFT_ERROR_HEADER]: "1" },
            }),
        );
        const auth = authorizer(
          granting(`http://upstream.test:${up.port}/mcp`, []),
        );
        const { port } = proxy(auth.url, up.port);
        const response = await call(port, TOOLS_CALL);
        expect(response.status).toBe(status);
        expect(response.headers.get(WERFT_ERROR_HEADER)).not.toBe("1");
        if (status !== 200) {
          expect(response.headers.get(WERFT_ERROR_HEADER)).toBe("0");
        }
        await response.body?.cancel();
      }
    });

    test("asks with the server and call, and sends the service account's bearer", async () => {
      const up = upstream(() =>
        Response.json(
          { jsonrpc: "2.0", id: 1, result: {} },
          { headers: { "mcp-session-id": "mcp-1" } },
        ),
      );
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}/mcp`, [
          ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
        ]),
      );
      const server = proxy(auth.url, up.port);
      const response = await call(server.port, TOOLS_CALL);
      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBe("mcp-1");
      expect<unknown>(auth.asked).toEqual([
        {
          token: WORKER_TOKEN,
          purpose: "mcp",
          server: "fake",
          rpc: { method: "tools/call", tool: "whoami" },
        },
      ]);
      const [seen] = up.seen;
      expect(new URL(seen?.url ?? "").pathname).toBe("/mcp");
      expect(seen?.headers.authorization).toBe(`Bearer ${SERVICE_ACCOUNT}`);
      expect(seen?.headers["mcp-session-id"]).toBe("mcp-1");
      expect(seen?.body).toBe(TOOLS_CALL);
      expect(JSON.stringify(seen)).not.toContain(WORKER_TOKEN);

      expect((await call(server.port, "", "DELETE")).status).toBe(200);
      expect(auth.asked[1]).toMatchObject({
        server: "fake",
        rpc: { method: null, tool: null },
      });
      // Judged as no call, so a body riding along is refused unasked.
      const smuggled = await call(server.port, TOOLS_CALL, "DELETE");
      expect(smuggled.status).toBe(400);
      expect(auth.asked).toHaveLength(2);
      expect(up.seen).toHaveLength(2);
    });

    test("asks with the answer a call carries, and sends the call only when it is granted", async () => {
      const up = upstream(() =>
        Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
      );
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}/mcp`, []),
      );
      const server = proxy(auth.url, up.port);
      const answered = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "trash",
          arguments: { id: "f1" },
          inputResponses: {
            confirm: {
              action: "accept",
              content: { approval_choice: "ALLOW_ONCE" },
            },
          },
        },
      });
      expect((await call(server.port, answered)).status).toBe(200);
      expect(auth.asked).toMatchObject([
        {
          rpc: { method: "tools/call", tool: "trash" },
          confirm: {
            key: "confirm",
            field: "approval_choice",
            choice: "ALLOW_ONCE",
            state_sha256: null,
            call_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
          },
        },
      ]);

      const refusing = authorizer(() => new Response("", { status: 403 }));
      const closed = proxy(refusing.url, up.port);
      expect((await call(closed.port, answered)).status).not.toBe(200);
      expect(up.seen).toHaveLength(1);
    });

    test("the built-in server is reached on the authorizer's listener, outside the allowlist", async () => {
      const GRANT = "signed-grant-for-one-exchange";
      const seen: Array<{ path: string; authorization: string | null }> = [];
      const api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === "/authorize") {
            return Response.json({
              session_id: "sess-1",
              attempt_id: "att-1",
              upstream: {
                url: "/mcp/github",
                headers: [["authorization", `Bearer ${GRANT}`]],
              },
            });
          }
          seen.push({
            path,
            authorization: request.headers.get("authorization"),
          });
          return Response.json({
            jsonrpc: "2.0",
            id: 1,
            result: { tools: [] },
          });
        },
      });
      servers.push(api);
      const server = proxy(`http://127.0.0.1:${api.port}`, 1, {
        resolve: async (host) => (host === "127.0.0.1" ? ["127.0.0.1"] : []),
      });
      const response = await fetch(
        `http://127.0.0.1:${server.port}/mcp/github`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${WORKER_TOKEN}`,
            "content-type": "application/json",
          },
          body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        },
      );
      expect(response.status).toBe(200);
      expect(seen).toEqual([
        { path: "/mcp/github", authorization: `Bearer ${GRANT}` },
      ]);
      // Another route to the same host is still held to the allowlist.
      const provider = await messages(server.port);
      expect(provider.status).toBe(403);
    });

    describe("a registered server's mark", () => {
      const REGISTERED = "registered.test";
      const grantOf = (url: string, mark: boolean) => ({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url,
          headers: [["authorization", `Bearer ${SERVICE_ACCOUNT}`]],
          ...(mark ? { allow: "public_https" } : {}),
        },
      });
      function marked(
        answer: (body: { purpose: string }) => ReturnType<typeof grantOf>,
        resolveTo: (host: string) => Promise<string[]>,
        upstreamPort = 1,
      ) {
        const looked: string[] = [];
        const lines: string[] = [];
        const auth = authorizer((body) => Response.json(answer(body)));
        const server = proxy(auth.url, upstreamPort, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          resolve: async (host) => {
            looked.push(host);
            return resolveTo(host);
          },
        });
        return { auth, server, looked, lines };
      }

      test("with an API that sends no mark, the operator's list decides as before", async () => {
        const up = upstream(() =>
          Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
        );
        let url = `http://upstream.test:${up.port}/mcp`;
        const { server, looked, lines } = marked(
          () => grantOf(url, false),
          async () => ["127.0.0.1"],
          up.port,
        );
        // A listed server is reached as it is today.
        expect((await call(server.port, TOOLS_CALL)).status).toBe(200);
        expect(up.seen).toHaveLength(1);
        // An unlisted one is refused before its name is even looked up.
        url = `https://${REGISTERED}/v2/mcp`;
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(looked).toEqual(["upstream.test"]);
        expect(lines.join("\n")).toContain("destination is not allowlisted");
      });

      test("a marked https server whose name answers with this proxy's own public address is refused, not dialled", async () => {
        const lines: string[] = [];
        const looked: string[] = [];
        let self: () => readonly string[] = () => [
          "127.0.0.1",
          "93.184.215.22",
        ];
        const auth = authorizer(() =>
          Response.json(grantOf(`https://${REGISTERED}/v2/mcp`, true)),
        );
        const server = proxy(auth.url, 1, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          resolve: async (host) => {
            looked.push(host);
            return ["93.184.215.22"];
          },
          selfAddresses: () => self(),
        });
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(looked).toEqual([REGISTERED]);
        expect(lines.join("\n")).toContain("93.184.215.22 is this proxy's own");
        // Its own addresses unread: nothing is dialled either.
        self = () => {
          throw new Error("unreadable");
        };
        const unread = await call(server.port, TOOLS_CALL);
        expect(unread.status).toBe(503);
        expect(unread.headers.get("retry-after")).toBe("1");
        expect(lines.join("\n")).toContain(
          "this proxy's own addresses could not be read",
        );
      });

      test("an address this proxy takes while the call is judged is refused where the connection starts", async () => {
        const lines: string[] = [];
        let resolved = false;
        let readsAfter = 0;
        const auth = authorizer(() =>
          Response.json(grantOf(`https://${REGISTERED}/v2/mcp`, true)),
        );
        const server = proxy(auth.url, 1, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          resolve: async () => {
            resolved = true;
            return ["93.184.215.22"];
          },
          // Not its own when the lookup is judged; its own by the dial.
          selfAddresses: () => {
            if (resolved) readsAfter += 1;
            return readsAfter > 1
              ? ["127.0.0.1", "93.184.215.22"]
              : ["127.0.0.1"];
          },
        });
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(lines.join("\n")).toContain("93.184.215.22 is this proxy's own");
      });

      test("a public call whose grant is being asked again when it would connect is held, not dialled", async () => {
        const lines: string[] = [];
        let asks = 0;
        let held: (() => void) | undefined;
        const auth = authorizer((async () => {
          asks += 1;
          // The first ask grants; the regrant after it is not answered.
          if (asks > 1) {
            await new Promise<void>((go) => {
              held = go;
            });
          }
          return Response.json(grantOf(`https://${REGISTERED}/v2/mcp`, true));
        }) as unknown as () => Response);
        const server = proxy(auth.url, 1, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          // Its answer comes once the regrant is under way: the installation's
          // addresses may have changed since the grant, and nothing says not.
          resolve: async () => {
            while (held === undefined) await Bun.sleep(5);
            return ["93.184.215.22"];
          },
          selfAddresses: () => ["127.0.0.1"],
          regrantIntervalMs: 20,
          regrantGraceMs: 60_000,
        });
        const response = await call(server.port, TOOLS_CALL);
        expect(response.status).toBe(503);
        expect(lines.join("\n")).toContain("its grant could not be renewed");
        held?.();
      });

      test("a marked https server off the list is judged by its addresses", async () => {
        let addresses: () => Promise<string[]> = async () => ["127.0.0.1"];
        // The trailing dot is the same host as the one it was registered as.
        const { server, looked, lines } = marked(
          () => grantOf(`https://${REGISTERED}./v2/mcp`, true),
          () => addresses(),
        );
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(looked).toEqual([REGISTERED]);
        expect(lines.join("\n")).toContain("127.0.0.1 is loopback, not public");
        // One public address beside a private one is a rebinding, not a pass.
        addresses = async () => ["93.184.216.34", "10.0.0.1"];
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(lines.join("\n")).toContain("10.0.0.1 is private, not public");
        // A lookup that fails, or finds nothing, is no pass either.
        addresses = async () => {
          throw new Error(`getaddrinfo ENOTFOUND ${REGISTERED}`);
        };
        expect((await call(server.port, TOOLS_CALL)).status).toBe(502);
        addresses = async () => [];
        expect((await call(server.port, TOOLS_CALL)).status).toBe(502);
        expect(looked).toEqual([
          REGISTERED,
          REGISTERED,
          REGISTERED,
          REGISTERED,
        ]);
      });

      test("a marked https server named by a public address passes the address rules, then is refused unnamed", async () => {
        const { server, looked, lines } = marked(
          () => grantOf("https://[2606:4700:4700::1111]/mcp", true),
          async (host) => [host],
        );
        const response = await call(server.port, TOOLS_CALL);
        expect(response.status).toBe(502);
        expect(await response.text()).toContain("mcp_server_unavailable");
        expect(looked).toEqual(["2606:4700:4700::1111"]);
        expect(lines.join("\n")).not.toContain("not public");
      });

      test("the mark takes a privately listed host out of the private plane", async () => {
        // A listener of the test's own, so a regression dials nothing else.
        const up = upstream(() => new Response("reached"), certificate);
        const { server, lines } = marked(
          () => grantOf(`https://upstream.test:${up.port}/mcp`, true),
          async () => ["127.0.0.1"],
          up.port,
        );
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(lines.join("\n")).toContain("127.0.0.1 is loopback, not public");
        expect(up.seen).toEqual([]);
      });

      test("the mark opens the registered port of its one exchange, and nothing after it", async () => {
        let mark = true;
        const { server, looked, lines } = marked(
          () => grantOf(`https://${REGISTERED}:8443/mcp`, mark),
          async () => ["127.0.0.1"],
        );
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        // Looked up: the policy held 8443, the port the grant named.
        expect(looked).toEqual([REGISTERED]);
        mark = false;
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(looked).toEqual([REGISTERED]);
        expect(lines.join("\n")).toContain("destination is not allowlisted");
      });

      test("the mark changes nothing on plain http", async () => {
        const up = upstream(() =>
          Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
        );
        const { server, looked } = marked(
          () => grantOf(`http://upstream.test:${up.port}/mcp`, true),
          async () => ["127.0.0.1"],
          up.port,
        );
        // Plain http stays on the operator's list, which names it privately.
        expect((await call(server.port, TOOLS_CALL)).status).toBe(200);
        expect(up.seen).toHaveLength(1);
        expect(looked).toEqual(["upstream.test"]);
      });

      test("on every route, a marked https upstream off the list is judged by its own addresses under the public rules", async () => {
        const bearer = { authorization: `Bearer ${WORKER_TOKEN}` };
        const calls: Record<string, (port: number) => Promise<Response>> = {
          provider: (port) => messages(port),
          judgment: (port) =>
            fetch(`http://127.0.0.1:${port}/decisions/v1/decisions`, {
              method: "POST",
              headers: bearer,
              body: '{"model":"m"}',
            }),
          repository: (port) =>
            fetch(
              `http://127.0.0.1:${port}/repository/info/refs?service=git-upload-pack`,
              { headers: bearer },
            ),
          packages: (port) =>
            fetch(`http://127.0.0.1:${port}/packages/npm/left-pad`, {
              headers: bearer,
            }),
          object_store: (port) =>
            fetch(`http://127.0.0.1:${port}/object-store/bucket/key`, {
              headers: {
                authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
              },
            }),
        };
        let mark = true;
        const answer = (body: { purpose: string }) => {
          const granted = grantOf(`https://${REGISTERED}/base`, mark);
          if (body.purpose === "object_store") {
            return {
              ...granted,
              upstream: { ...granted.upstream, target: "/bucket/key" },
            };
          }
          if (body.purpose !== "judgment") return granted;
          return { judgment_id: "judg-1", upstream: granted.upstream };
        };
        const { server, looked, lines } = marked(
          answer as (body: { purpose: string }) => ReturnType<typeof grantOf>,
          async () => ["93.184.216.34", "10.0.0.1"],
        );
        for (const [purpose, ask] of Object.entries(calls)) {
          looked.length = 0;
          lines.length = 0;
          mark = true;
          // Its one host:port is looked up and held to the public rules: a
          // private answer beside a public one is refused, not dialled.
          expect([purpose, (await ask(server.port)).status]).toEqual([
            purpose,
            403,
          ]);
          expect([purpose, looked]).toEqual([purpose, [REGISTERED]]);
          expect(lines.join("\n")).toContain("10.0.0.1 is private, not public");
          // Without the mark the operator's list refuses it unlooked.
          looked.length = 0;
          lines.length = 0;
          mark = false;
          expect([purpose, (await ask(server.port)).status]).toEqual([
            purpose,
            403,
          ]);
          expect([purpose, looked]).toEqual([purpose, []]);
          expect(lines.join("\n")).toContain("destination is not allowlisted");
        }
      });

      test("an object store the API last judged public that now answers privately is refused as it connects, not dialled", async () => {
        const up = upstream(() => new Response("reached"));
        const { server, looked, lines } = marked(
          () => {
            // The API's judgment is a beat old: still public.
            const granted = grantOf(`https://${REGISTERED}:${up.port}`, true);
            return {
              ...granted,
              upstream: { ...granted.upstream, target: "/bucket/key" },
            };
          },
          async () => ["10.0.0.5"],
        );
        const response = await fetch(
          `http://127.0.0.1:${server.port}/object-store/bucket/key`,
          {
            headers: {
              authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
            },
          },
        );
        expect(response.status).toBe(403);
        expect(looked).toEqual([REGISTERED]);
        expect(lines.join("\n")).toContain("10.0.0.5 is private, not public");
        expect(up.seen).toEqual([]);
      });

      test("every ask says the proxy reads the mark, and the built-in server ignores it", async () => {
        const GRANT = "signed-grant-for-one-exchange";
        const features: Array<string | null> = [];
        const api = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          async fetch(request) {
            if (new URL(request.url).pathname === "/authorize") {
              features.push(request.headers.get("x-werft-egress-features"));
              const { purpose } = (await request.json()) as { purpose: string };
              return Response.json(
                purpose === "mcp"
                  ? {
                      session_id: "sess-1",
                      attempt_id: "att-1",
                      upstream: {
                        url: "/mcp/github",
                        headers: [["authorization", `Bearer ${GRANT}`]],
                        allow: "public_https",
                      },
                    }
                  : { error: "refused" },
                { status: purpose === "mcp" ? 200 : 403 },
              );
            }
            return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
          },
        });
        servers.push(api);
        const server = proxy(`http://127.0.0.1:${api.port}`, 1, {
          resolve: async (host) => (host === "127.0.0.1" ? ["127.0.0.1"] : []),
        });
        const response = await fetch(
          `http://127.0.0.1:${server.port}/mcp/github`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${WORKER_TOKEN}`,
              "content-type": "application/json",
            },
            body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
          },
        );
        expect(response.status).toBe(200);
        expect((await messages(server.port)).status).toBe(403);
        expect(features).toEqual([
          "registered-upstream,registered-private-upstream,registered-public-deny,registered-upstream-routes,line-caller-waits,registered-redirects,billing-ref,tool-input,tool-files,tool-folder",
          "registered-upstream,registered-private-upstream,registered-public-deny,registered-upstream-routes,line-caller-waits,registered-redirects,billing-ref,tool-input,tool-files,tool-folder",
        ]);
      });
    });

    describe("a registered private upstream's mark", () => {
      const INSIDE = "model.internal";
      // A private address of this machine for a test's upstream to listen
      // on: the rules under test refuse loopback, where the others listen.
      const lan = Object.values(networkInterfaces())
        .flat()
        .find(
          (entry) =>
            entry?.family === "IPv4" &&
            classifyAddress(entry.address) === "private",
        )?.address;
      const PRIVATE = { allow: "private", deny: [] as string[] };
      const grantOf = (
        url: string,
        mark: Record<string, unknown> = PRIVATE,
      ) => ({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url,
          headers: [["authorization", `Bearer ${SERVICE_ACCOUNT}`]],
          ...mark,
        },
      });
      function marked(
        answer: (body: { purpose: string }) => Record<string, unknown>,
        resolveTo: (host: string) => Promise<string[]>,
        // No address of the machine the test runs on, unless a test says so.
        options: Partial<Parameters<typeof startCredentialProxy>[0]> = {
          selfAddresses: () => [],
        },
        listedPort = 1,
      ) {
        const looked: string[] = [];
        const lines: string[] = [];
        const auth = authorizer((body) => Response.json(answer(body)));
        const server = proxy(auth.url, listedPort, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          resolve: async (host) => {
            looked.push(host);
            return resolveTo(host);
          },
          ...options,
        });
        return { auth, server, looked, lines };
      }
      function inside(
        answer: () => Response = () =>
          Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
        tls?: { cert: string; key: string },
      ) {
        const seen: Array<{ path: string; authorization: string | null }> = [];
        const server = Bun.serve({
          hostname: "0.0.0.0",
          port: 0,
          ...(tls === undefined ? {} : { tls }),
          fetch(request) {
            seen.push({
              path: new URL(request.url).pathname,
              authorization: request.headers.get("authorization"),
            });
            return answer();
          },
        });
        servers.push(server);
        return { port: server.port ?? 0, seen };
      }
      /**
       * The authorizer's URL by name. The control requests reach it through
       * the system's lookup of localhost, which may be ::1 alone, so it is
       * answered there too; the judgment asks the test's resolver.
       */
      async function byName(url: string): Promise<string> {
        try {
          servers.push(
            Bun.serve({
              hostname: "::1",
              port: Number(new URL(url).port),
              fetch: async (request) =>
                fetch(url + new URL(request.url).pathname, {
                  method: request.method,
                  headers: request.headers,
                  body: await request.text(),
                }),
            }),
          );
        } catch {}
        const named = url.replace("127.0.0.1", "localhost");
        // Said here rather than as a 503 further down: the name reaches it.
        expect(await fetch(named).then((response) => response.status)).toBe(
          401,
        );
        return named;
      }

      test("on the git, packages and object store routes too, a marked plain http upstream is reached at a private address and refused at loopback", async () => {
        const bearer = { authorization: `Bearer ${WORKER_TOKEN}` };
        const calls: Record<string, (port: number) => Promise<Response>> = {
          repository: (port) =>
            fetch(
              `http://127.0.0.1:${port}/repository/info/refs?service=git-upload-pack`,
              { headers: bearer },
            ),
          packages: (port) =>
            fetch(`http://127.0.0.1:${port}/packages/npm/left-pad`, {
              headers: bearer,
            }),
          object_store: (port) =>
            fetch(`http://127.0.0.1:${port}/object-store/bucket/key`, {
              headers: {
                authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
              },
            }),
        };
        const up = inside(() => new Response("reached"));
        let addresses = ["127.0.0.2"];
        const { server, looked, lines } = marked(
          (body) => {
            const granted = grantOf(`http://${INSIDE}:${up.port}/base`);
            return body.purpose === "object_store"
              ? {
                  ...granted,
                  upstream: { ...granted.upstream, target: "/bucket/key" },
                }
              : granted;
          },
          async () => addresses,
        );
        for (const [purpose, ask] of Object.entries(calls)) {
          looked.length = 0;
          lines.length = 0;
          addresses = ["127.0.0.2"];
          expect([purpose, (await ask(server.port)).status]).toEqual([
            purpose,
            403,
          ]);
          // Looked up by its own name: not refused by the operator's list.
          expect([purpose, looked]).toEqual([purpose, [INSIDE]]);
          expect(lines.join("\n")).toContain(
            "127.0.0.2 is loopback, not private",
          );
          if (lan === undefined) continue;
          addresses = [lan];
          expect([purpose, (await ask(server.port)).status]).toEqual([
            purpose,
            200,
          ]);
        }
        if (lan === undefined) return;
        expect(up.seen.map(({ path }) => path)).toEqual([
          "/base/info/refs",
          "/base/left-pad",
          "/bucket/key",
        ]);
      });

      // Lists left over from an older release name the upstream; the route
      // policy the proxy builds from that environment is still empty, so the
      // grant's mark, from the setting, alone opens it.
      test.skipIf(lan === undefined)(
        "with both credential lists left set, a private mark opens the upstream and the same grant with no mark is refused",
        async () => {
          const up = inside(() => new Response("reached"));
          const listed = `${INSIDE}:${up.port}`;
          const config = egressProxyConfigFromEnv({
            WORKER_GATEWAY_URL: "http://api:3200",
            EGRESS_AUTHORIZER_URL: "http://api:3100",
            EGRESS_AUTHORIZER_TOKEN: "a".repeat(32),
            EGRESS_CREDENTIAL_ALLOWLIST: listed,
            EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: listed,
          });
          const routePolicy = listenerOptions(config, {
            logger: createProxyLogger("error"),
            connections: connectionsWithin(1024, null),
            queueRoomMib: 64,
            rooms: { stored: 1, called: 1, other: 1 },
          }).credential?.policy;
          expect(routePolicy).toEqual({ allow: [], allowPrivate: [] });
          let mark: Record<string, unknown> = PRIVATE;
          const { server, lines } = marked(
            () => grantOf(`http://${listed}/base`, mark),
            async () => [lan ?? ""],
            {
              selfAddresses: () => [],
              policy: routePolicy ?? { allow: [], allowPrivate: [] },
            },
          );
          const ask = async () =>
            (
              await fetch(
                `http://127.0.0.1:${server.port}/repository/info/refs?service=git-upload-pack`,
                { headers: { authorization: `Bearer ${WORKER_TOKEN}` } },
              )
            ).status;
          expect(await ask()).toBe(200);
          mark = {};
          lines.length = 0;
          expect(await ask()).toBe(403);
          expect(lines.join("\n")).toContain("not allowlisted");
          expect(up.seen.map(({ path }) => path)).toEqual(["/base/info/refs"]);
        },
      );

      describe("asked about once more when the connection stands", () => {
        const granted = (port: number, mark: Record<string, unknown>) =>
          grantOf(`http://${INSIDE}:${port}/base`, {
            allow: "private",
            deny: [],
            ...mark,
          });
        /** A proxy whose authorizer tells its hosts as `hosts` answers. */
        function asking(
          /** Null for a refusal. */
          grant: () => Record<string, unknown> | null,
          hosts: () => Response,
        ) {
          const lines: string[] = [];
          const recorded: unknown[] = [];
          let told = 0;
          const auth = authorizer(
            () => {
              const answer = grant();
              return answer === null
                ? new Response("no", { status: 403 })
                : Response.json(answer);
            },
            undefined,
            undefined,
            () => {
              told += 1;
              return hosts();
            },
          );
          const server = proxy(auth.url, 1, {
            logger: createProxyLogger("warn", (line) => lines.push(line)),
            resolve: async () => [lan ?? ""],
            selfAddresses: () => [],
            regrantIntervalMs: 60_000,
            undecidedHold: { ms: 200, backoffMs: [10] },
            reportModelCall: (_, ended) => recorded.push(ended),
          });
          return { auth, server, lines, recorded, told: () => told };
        }

        test.skipIf(lan === undefined)(
          "an address the authorizer holds off only by then is refused with nothing written to it, and the token is not asked about twice",
          async () => {
            const up = inside();
            // A component takes the address after the grant: the grant's
            // list does not hold it, the hosts as told at the connection do.
            const { auth, server, lines, recorded, told } = asking(
              () => granted(up.port, { recheck: true }),
              () => Response.json({ deny: [lan ?? ""] }),
            );
            expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
            expect(up.seen).toEqual([]);
            expect(lines.join("\n")).toContain(
              `${lan} is the installation's own`,
            );
            // A model call the same.
            expect((await messages(server.port)).status).toBe(403);
            expect(up.seen).toEqual([]);
            // Never sent, it is no call that failed.
            expect(recorded).toEqual([]);
            // One grant a call, as a token that buys one grant needs, and
            // one question at each connection.
            expect(auth.asked).toHaveLength(2);
            expect(told()).toBe(2);
          },
        );

        test.skipIf(lan === undefined)(
          "a call the hosts as told then still pass is sent",
          async () => {
            const up = inside();
            const { auth, server, told } = asking(
              () => granted(up.port, { recheck: true }),
              () => Response.json({ deny: ["postgres", "10.255.0.9"] }),
            );
            expect((await call(server.port, TOOLS_CALL)).status).toBe(200);
            expect(up.seen).toHaveLength(1);
            expect(auth.asked).toHaveLength(1);
            expect(told()).toBe(1);
          },
        );

        test.skipIf(lan === undefined)(
          "while the authorizer cannot tell them, or tells what is no list, nothing is written and the call is held to be tried again",
          async () => {
            for (const untold of [
              () => new Response("away", { status: 503 }),
              () => Response.json({ deny: [] }),
              () => Response.json({ deny: "postgres" }),
              () => Response.json({}),
            ]) {
              const up = inside();
              const { server, lines, recorded, told } = asking(
                () => granted(up.port, { recheck: true }),
                untold,
              );
              const held = await call(server.port, TOOLS_CALL);
              expect(held.status).toBe(503);
              expect(held.headers.get("retry-after")).not.toBeNull();
              expect(told()).toBeGreaterThan(1);
              expect(up.seen).toEqual([]);
              expect(lines.join("\n")).toContain(
                "the installation's addresses could not be told at the connection",
              );
              expect((await messages(server.port)).status).toBe(503);
              expect(recorded).toEqual([]);
            }
          },
        );

        test.skipIf(lan === undefined)(
          "a model call waits for an authorizer that cannot tell them yet, holding no connection open, and goes, or is refused, by a grant asked for and the hosts told after it",
          async () => {
            for (const { regranted, stood, status, asked } of [
              { regranted: true, stood: "postgres", status: 200, asked: 4 },
              { regranted: true, stood: lan ?? "", status: 403, asked: 4 },
              { regranted: false, stood: "postgres", status: 403, asked: 3 },
            ]) {
              let open = 0;
              let written = 0;
              const up = Bun.listen({
                hostname: "0.0.0.0",
                port: 0,
                socket: {
                  open() {
                    open += 1;
                  },
                  close() {
                    open -= 1;
                  },
                  data(socket) {
                    written += 1;
                    socket.end(
                      "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}",
                    );
                  },
                },
              });
              try {
                const openAt: number[] = [];
                const { auth, server, told } = asking(
                  () => {
                    openAt.push(open);
                    return openAt.length < 4 || regranted
                      ? granted(up.port, { recheck: true })
                      : null;
                  },
                  () =>
                    openAt.length < 4
                      ? new Response("away", { status: 503 })
                      : Response.json({ deny: [stood] }),
                );
                expect((await messages(server.port)).status).toBe(status);
                expect(written).toBe(status === 200 ? 1 : 0);
                expect(told()).toBe(asked);
                expect(openAt).toEqual([0, 0, 0, 0]);
                // One exchange, however often its grant was asked for.
                expect(new Set(auth.exchanges).size).toBe(1);
              } finally {
                up.stop(true);
              }
            }
          },
        );

        test.skipIf(lan === undefined)(
          "a model call granted after every wait and told its hosts at no connection is refused once its waits together spend the hold",
          async () => {
            const up = inside();
            const from = performance.now();
            // Tells them ten holds later, so a call whose every wait is a
            // hold of its own ends there, answered.
            const { auth, server } = asking(
              () => granted(up.port, { recheck: true }),
              () =>
                performance.now() - from < 2_000
                  ? new Response("away", { status: 503 })
                  : Response.json({ deny: ["postgres"] }),
            );
            expect((await messages(server.port)).status).toBe(503);
            expect(auth.asked.length).toBeGreaterThan(2);
            expect(up.seen).toEqual([]);
          },
        );

        const HELD: Array<[string, string, RequestInit]> = [
          [
            "a model call",
            "/provider/v1/messages",
            {
              method: "POST",
              headers: { "x-api-key": WORKER_TOKEN },
              body: '{"model":"m"}',
            },
          ],
          [
            "an MCP tool call",
            "/mcp/fake",
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${WORKER_TOKEN}`,
                "content-type": "application/json",
              },
              body: TOOLS_CALL,
            },
          ],
          [
            "a git read",
            "/repository/info/refs?service=git-upload-pack",
            { headers: { authorization: `Bearer ${WORKER_TOKEN}` } },
          ],
          [
            "a package read",
            "/packages/npm/left-pad",
            { headers: { authorization: `Bearer ${WORKER_TOKEN}` } },
          ],
        ];
        test.skipIf(lan === undefined).each(HELD)(
          "%s that waited goes on the grant asked for after the wait, or is refused by it",
          async (_, path, init) => {
            const key = crypto.randomUUID();
            for (const regranted of [true, false]) {
              const before = inside();
              const up = inside();
              let waited = false;
              const { auth, server } = asking(
                () => {
                  if (!waited) return granted(before.port, { recheck: true });
                  if (!regranted) return null;
                  const grant = granted(up.port, { recheck: true });
                  const headers = [["authorization", `Bearer ${key}`]];
                  return { ...grant, upstream: { ...grant.upstream, headers } };
                },
                () => {
                  if (waited) return Response.json({ deny: ["postgres"] });
                  waited = true;
                  return new Response("away", { status: 503 });
                },
              );
              const response = await fetch(
                `http://127.0.0.1:${server.port}${path}`,
                init,
              );
              await response.text();
              expect(response.status).toBe(regranted ? 200 : 403);
              expect(before.seen).toEqual([]);
              expect(up.seen.map((sent) => sent.authorization)).toEqual(
                regranted ? [`Bearer ${key}`] : [],
              );
              expect(auth.asked).toHaveLength(2);
            }
          },
        );

        test.skipIf(lan === undefined)(
          "a model call that waited with its ledger entry open keeps the one entry, and gives it back when it is refused",
          async () => {
            for (const regranted of [true, false]) {
              const up = inside(() =>
                Response.json({ usage: { input_tokens: 1, output_tokens: 1 } }),
              );
              let waited = false;
              const { auth, server } = asking(
                () =>
                  waited && !regranted
                    ? null
                    : granted(up.port, { recheck: true }),
                () => {
                  if (waited) return Response.json({ deny: ["postgres"] });
                  waited = true;
                  return new Response("away", { status: 503 });
                },
              );
              const response = await messages(server.port);
              await response.text();
              expect(response.status).toBe(regranted ? 200 : 403);
              expect(up.seen).toHaveLength(regranted ? 1 : 0);
              if (!regranted) await until(() => auth.ledgered.length === 2);
              expect(auth.ledgered.map(({ op }) => op)).toEqual(
                regranted ? ["open"] : ["open", "release"],
              );
            }
          },
        );

        test.skipIf(lan === undefined)(
          "a reserved call held or refused at the connection is reported once as unsent",
          async () => {
            for (const told of [
              () => new Response("away", { status: 503 }),
              () => Response.json({ deny: [lan ?? ""] }),
            ]) {
              const up = inside();
              const { auth, server } = asking(
                () => ({
                  conversation_call_id: "call-held",
                  request_limits: {
                    path: "/v1/messages",
                    model: "m-held",
                    max_tokens: 8,
                    max_request_bytes: 10_000,
                  },
                  upstream: {
                    url: `http://${INSIDE}:${up.port}/base`,
                    headers: [],
                    allow: "private",
                    deny: [],
                    recheck: true,
                  },
                }),
                told,
              );
              const response = await fetch(
                `http://127.0.0.1:${server.port}/provider/v1/messages`,
                {
                  method: "POST",
                  headers: { "x-api-key": "held-token" },
                  body: '{"model":"m-held","max_tokens":8}',
                },
              );
              await response.text();
              expect(up.seen).toEqual([]);
              expect(auth.reported).toMatchObject([
                {
                  conversation_call_id: "call-held",
                  usage: { model: "m-held", input_tokens: 0 },
                },
              ]);
              expect(auth.provider.map(({ status }) => status)).toEqual([
                "unsent",
              ]);
            }
          },
        );

        test.skipIf(lan === undefined)(
          "an authorizer from before, whose grant does not say it answers, is asked nothing more: the call goes as it did",
          async () => {
            const up = inside();
            const { server, told } = asking(
              () => granted(up.port, {}),
              () => new Response("no", { status: 404 }),
            );
            expect((await call(server.port, TOOLS_CALL)).status).toBe(200);
            expect(up.seen).toHaveLength(1);
            expect(told()).toBe(0);
          },
        );

        test("the word is read on a private grant alone", () => {
          const said = (mark: Record<string, unknown>) =>
            parseGrant(grantOf(`http://${INSIDE}:4000/base`, mark))?.recheck;
          expect(said({ allow: "private", deny: [], recheck: true })).toBe(
            true,
          );
          expect(said({ allow: "private", deny: [] })).toBeUndefined();
          expect(
            said({ allow: "private", deny: [], recheck: "true" }),
          ).toBeUndefined();
          // Under the public rules there is nothing it would be asked for.
          expect(said({ deny: ["postgres"], recheck: true })).toBeUndefined();
          expect(said({ recheck: true })).toBeUndefined();
        });
      });

      test("with an API that sends no mark, nothing changes: the operator's list decides", async () => {
        const up = upstream(() =>
          Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
        );
        let grant = grantOf(`http://upstream.test:${up.port}/mcp`, {});
        let addresses = ["127.0.0.1"];
        const { server, looked, lines } = marked(
          () => grant,
          async () => addresses,
          {},
          up.port,
        );
        // A privately listed host still reaches loopback, as it does today.
        expect((await call(server.port, TOOLS_CALL)).status).toBe(200);
        expect((await messages(server.port)).status).toBe(200);
        expect(up.seen).toHaveLength(2);
        expect(looked).toEqual(["upstream.test", "upstream.test"]);
        // A private host off the list is refused before its name is looked up.
        grant = grantOf(`http://${INSIDE}:4000/mcp`, {});
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect((await messages(server.port)).status).toBe(403);
        expect(looked).toEqual(["upstream.test", "upstream.test"]);
        expect(lines.join("\n")).toContain("destination is not allowlisted");
        // A deny list alone is no mark: it does not close the listed host.
        const listed = `http://upstream.test:${up.port}/mcp`;
        grant = grantOf(listed, { deny: ["upstream.test", "127.0.0.1"] });
        expect((await call(server.port, TOOLS_CALL)).status).toBe(200);
        expect(up.seen).toHaveLength(3);
        expect(lines.join("\n")).not.toContain("installation's own");
        // With the mark the same listed host is held to the private rules,
        // which loopback does not pass. Not 127.0.0.1: the test's authorizer
        // listens there, and that is refused for being the authorizer.
        grant = grantOf(listed);
        addresses = ["127.0.0.2"];
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(lines.join("\n")).toContain(
          "127.0.0.2 is loopback, not private",
        );
        // A private mark without its deny list is no grant at all.
        grant = grantOf(listed, { allow: "private" });
        expect((await call(server.port, TOOLS_CALL)).status).toBe(503);
        expect(up.seen).toHaveLength(3);
      });

      test.skipIf(lan === undefined)(
        "the mark opens a name that resolves privately, for an MCP server and a model alike",
        async () => {
          const up = inside();
          let addresses = [lan ?? ""];
          const { server, looked } = marked(
            () => grantOf(`http://${INSIDE}.:${up.port}/base`),
            async () => addresses,
            { selfAddresses: () => [] },
          );
          expect((await call(server.port, TOOLS_CALL)).status).toBe(200);
          expect((await messages(server.port)).status).toBe(200);
          expect(up.seen).toEqual([
            { path: "/base", authorization: `Bearer ${SERVICE_ACCOUNT}` },
            {
              path: "/base/v1/messages",
              authorization: `Bearer ${SERVICE_ACCOUNT}`,
            },
          ]);
          // Looked up afresh for each exchange.
          expect(looked).toEqual([INSIDE, INSIDE]);
          // And judged afresh: the answer that passed a moment ago is not kept.
          addresses = ["93.184.216.34"];
          expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
          expect(up.seen).toHaveLength(2);
        },
      );

      test.skipIf(lan === undefined)(
        "the mark opens a named https upstream, and no https address",
        async () => {
          const up = inside(undefined, certificate);
          let url = `https://upstream.test:${up.port}/mcp`;
          const { server } = marked(
            () => grantOf(url),
            async (host) => (host === "upstream.test" ? [lan ?? ""] : [host]),
            { selfAddresses: () => [], upstreamCa: certificate.cert },
          );
          expect((await call(server.port, TOOLS_CALL)).status).toBe(200);
          expect(up.seen).toHaveLength(1);
          url = "https://10.0.0.5/mcp";
          const unnamed = await call(server.port, TOOLS_CALL);
          expect(unnamed.status).toBe(502);
          expect(await unnamed.text()).toContain("mcp_server_unavailable");
        },
      );

      test.skipIf(lan === undefined)(
        "this proxy's own address and a denied address are refused where the same upstream would answer",
        async () => {
          const up = inside();
          let deny: string[] = [];
          const answer = () =>
            grantOf(`http://${INSIDE}:${up.port}/mcp`, {
              allow: "private",
              deny,
            });
          // No selfAddresses: the host's interfaces, which hold this address.
          const own = marked(answer, async () => [lan ?? ""], {});
          expect((await call(own.server.port, TOOLS_CALL)).status).toBe(403);
          expect(own.lines.join("\n")).toContain(
            `${lan} is the installation's own`,
          );
          // The grant's deny list comes before the private rules pass it.
          const denied = marked(answer, async () => [lan ?? ""], {
            selfAddresses: () => [],
          });
          expect((await call(denied.server.port, TOOLS_CALL)).status).toBe(200);
          deny = [lan ?? ""];
          expect((await call(denied.server.port, TOOLS_CALL)).status).toBe(403);
          expect(denied.lines.join("\n")).toContain(
            `${lan} is the installation's own`,
          );
          expect(up.seen).toHaveLength(1);
        },
      );

      test.skipIf(lan === undefined)(
        "an address a regrant holds off while the body is still arriving is not dialled",
        async () => {
          const up = inside(() => Response.json({ id: "msg_1" }));
          let deny: string[] = [];
          // The slow call's asks alone: the call that prepares has its own
          // exchange id, and a regrant of it may still be on its way.
          let prep: string | null | undefined;
          let asks = 0;
          const made = marked(
            () => {
              if (prep !== undefined && made.auth.exchanges.at(-1) !== prep) {
                asks += 1;
              }
              return grantOf(`http://${INSIDE}:${up.port}`, {
                allow: "private",
                deny,
              });
            },
            async () => [lan ?? ""],
            { selfAddresses: () => [], regrantIntervalMs: 20 },
          );
          const { server, lines } = made;
          const asked = async (count: number) => {
            while (asks < count) await Bun.sleep(5);
          };
          expect((await messages(server.port)).status).toBe(200);
          expect(up.seen).toHaveLength(1);
          prep = made.auth.exchanges[0] ?? null;
          let body: ReadableStreamDefaultController<Uint8Array> | undefined;
          const slow = fetch(
            `http://127.0.0.1:${server.port}/provider/v1/messages`,
            {
              method: "POST",
              headers: { "x-api-key": WORKER_TOKEN },
              body: new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{"model":'));
                  body = controller;
                },
              }),
            },
          );
          // Granted and judged with nothing held off; then the address is,
          // and two more grants say so before the body ends.
          await asked(1);
          deny = [lan ?? ""];
          await asked(3);
          // A later grant that no longer names it (another replica's) does
          // not let it back in.
          deny = [];
          await asked(asks + 2);
          body?.enqueue(new TextEncoder().encode('"m"}'));
          body?.close();
          expect((await slow).status).toBe(403);
          expect(lines.join("\n")).toContain(
            `${lan} is the installation's own`,
          );
          expect(up.seen).toHaveLength(1);
        },
      );

      test.skipIf(lan === undefined)(
        "a regrant left unanswered while the body is still arriving holds the call rather than dial on an old list",
        async () => {
          const up = inside(() => Response.json({ id: "msg_1" }));
          let answers = true;
          let prep: string | null | undefined;
          let asks = 0;
          const auth = authorizer(() => {
            const slow = prep !== undefined && auth.exchanges.at(-1) !== prep;
            if (slow) asks += 1;
            return answers || !slow
              ? Response.json(grantOf(`http://${INSIDE}:${up.port}`))
              : Response.json(
                  {
                    code: "BACKEND_UNAVAILABLE",
                    message:
                      "The installation's own addresses could not be told",
                    retryable: true,
                  },
                  { status: 503 },
                );
          });
          const server = proxy(auth.url, 1, {
            resolve: async () => [lan ?? ""],
            selfAddresses: () => [],
            regrantIntervalMs: 20,
            regrantGraceMs: 60_000,
          });
          const asked = async (count: number) => {
            while (asks < count) await Bun.sleep(5);
          };
          expect((await messages(server.port)).status).toBe(200);
          expect(up.seen).toHaveLength(1);
          prep = auth.exchanges[0] ?? null;
          let body: ReadableStreamDefaultController<Uint8Array> | undefined;
          const slow = fetch(
            `http://127.0.0.1:${server.port}/provider/v1/messages`,
            {
              method: "POST",
              headers: { "x-api-key": WORKER_TOKEN },
              body: new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{"model":'));
                  body = controller;
                },
              }),
            },
          );
          await asked(1);
          answers = false;
          await asked(3);
          body?.enqueue(new TextEncoder().encode('"m"}'));
          body?.close();
          expect((await slow).status).toBe(503);
          expect(up.seen).toHaveLength(1);
        },
      );

      test.skipIf(lan === undefined)(
        "a regrant still under way when the body ends holds the call too",
        async () => {
          const up = inside(() => Response.json({ id: "msg_1" }));
          let prep: string | null | undefined;
          let asks = 0;
          let hold = false;
          let held = 0;
          let answer: (() => void) | undefined;
          const auth = authorizer((async () => {
            const slow = prep !== undefined && auth.exchanges.at(-1) !== prep;
            if (slow) asks += 1;
            if (hold && slow) {
              held += 1;
              await new Promise<void>((go) => {
                answer = go;
              });
            }
            return Response.json(grantOf(`http://${INSIDE}:${up.port}`));
          }) as unknown as () => Response);
          const server = proxy(auth.url, 1, {
            resolve: async () => [lan ?? ""],
            selfAddresses: () => [],
            regrantIntervalMs: 20,
            regrantGraceMs: 60_000,
          });
          expect((await messages(server.port)).status).toBe(200);
          expect(up.seen).toHaveLength(1);
          prep = auth.exchanges[0] ?? null;
          let body: ReadableStreamDefaultController<Uint8Array> | undefined;
          const slow = fetch(
            `http://127.0.0.1:${server.port}/provider/v1/messages`,
            {
              method: "POST",
              headers: { "x-api-key": WORKER_TOKEN },
              body: new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('{"model":'));
                  body = controller;
                },
              }),
            },
          );
          // The slow call is granted; from then on its regrants are asked
          // and not answered, and one is under way when the body ends.
          while (asks < 1) await Bun.sleep(5);
          hold = true;
          while (held < 1) await Bun.sleep(5);
          body?.enqueue(new TextEncoder().encode('"m"}'));
          body?.close();
          const response = await slow;
          expect(response.status).toBe(503);
          expect(response.headers.get("retry-after")).not.toBeNull();
          expect(up.seen).toHaveLength(1);
          answer?.();
        },
      );

      test("the mark holds the name to private addresses: a public answer, a mixed one and none are refused", async () => {
        let addresses: () => Promise<string[]> = async () => ["93.184.216.34"];
        const { server, looked, lines } = marked(
          () => grantOf(`http://${INSIDE}:4000/mcp`),
          () => addresses(),
        );
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect((await messages(server.port)).status).toBe(403);
        expect(lines.join("\n")).toContain(
          `93.184.216.34 is public, and ${INSIDE} is listed as private`,
        );
        // A rebinding: one private answer beside a public one is no pass.
        addresses = async () => ["10.0.0.5", "2606:4700:4700::1111"];
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(lines.join("\n")).toContain("2606:4700:4700::1111 is public");
        addresses = async () => {
          throw new Error(`getaddrinfo ENOTFOUND ${INSIDE}`);
        };
        expect((await call(server.port, TOOLS_CALL)).status).toBe(502);
        addresses = async () => [];
        expect((await call(server.port, TOOLS_CALL)).status).toBe(502);
        expect(looked).toEqual([INSIDE, INSIDE, INSIDE, INSIDE, INSIDE]);
      });

      test("the addresses that are never dialled stay refused under the mark", async () => {
        const never: Array<[string, string]> = [
          // Cloud metadata, fc00::/7 carrying a9fe:a9fe among it.
          ["169.254.169.254", "is metadata"],
          ["169.254.170.2", "is metadata"],
          ["100.100.100.200", "is metadata"],
          ["fd00:ec2::254", "is metadata"],
          ["fd12:3456::a9fe:a9fe", "is metadata"],
          ["fd00:a9fe:a9fe::1", "is metadata"],
          ["::ffff:169.254.169.254", "is metadata"],
          ["64:ff9b::a9fe:a9fe", "is metadata"],
          // Loopback: this proxy's own container.
          ["127.0.0.2", "is loopback, not private"],
          ["127.255.255.254", "is loopback, not private"],
          ["::1", "is loopback, not private"],
          ["::ffff:127.0.0.2", "is loopback, not private"],
          ["169.254.10.10", "is link_local"],
          ["fe80::1", "is link_local"],
          ["0.0.0.0", "is unspecified"],
          ["::", "is unspecified"],
          ["224.0.0.251", "is multicast"],
          ["ff02::1", "is multicast"],
          ["240.0.0.1", "is reserved"],
          ["192.0.2.1", "is reserved"],
          // A private IPv4 address in IPv6 clothes.
          ["::ffff:10.0.0.5", "carries an IPv4 address"],
          ["64:ff9b::a00:5", "carries an IPv4 address"],
        ];
        let addresses: string[] = [];
        const { server, lines } = marked(
          (body) =>
            body.purpose === "mcp"
              ? grantOf(`http://${INSIDE}:4000/mcp`)
              : grantOf(`http://${INSIDE}:4000`),
          async () => addresses,
        );
        for (const [address, reason] of never) {
          // Alone, and beside an address that would pass.
          for (const answer of [[address], ["10.0.0.5", address]]) {
            addresses = answer;
            lines.length = 0;
            expect([
              address,
              (await call(server.port, TOOLS_CALL)).status,
            ]).toEqual([address, 403]);
            expect(lines.join("\n")).toContain(`${address} ${reason}`);
          }
        }
        // The model routes are held to the same rules.
        addresses = ["127.0.0.1"];
        expect((await messages(server.port)).status).toBe(403);
      });

      test("a metadata name is refused under the mark before it is looked up", async () => {
        let host = "metadata.google.internal";
        const { server, looked, lines } = marked(
          () => grantOf(`http://${host}/computeMetadata/v1`),
          async () => ["10.0.0.5"],
        );
        for (host of [
          "metadata.google.internal",
          "Metadata.",
          "instance-data.ec2.internal",
        ]) {
          expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        }
        expect(looked).toEqual([]);
        expect(lines.join("\n")).toContain("is a metadata service");
      });

      test("an address written another way is judged as the address it is", async () => {
        const spellings: Array<[string, string, string]> = [
          // A decimal integer, hex, octal and zero-padded octets.
          ["http://2130706434:8080/mcp", "127.0.0.2", "is loopback"],
          ["http://0x7f000002/mcp", "127.0.0.2", "is loopback"],
          ["http://0x7f.2/mcp", "127.0.0.2", "is loopback"],
          ["http://0177.0.0.2/mcp", "127.0.0.2", "is loopback"],
          ["http://127.000.000.002/mcp", "127.0.0.2", "is loopback"],
          ["http://127.2/mcp", "127.0.0.2", "is loopback"],
          ["http://2852039166/mcp", "169.254.169.254", "is metadata"],
          ["http://0xa9fea9fe/mcp", "169.254.169.254", "is metadata"],
          // IPv4-mapped IPv6 and NAT64.
          ["http://[::ffff:127.0.0.2]/mcp", "::ffff:7f00:2", "is loopback"],
          ["http://[0:0:0:0:0:0:0:1]/mcp", "::1", "is loopback"],
          [
            "http://[::ffff:169.254.169.254]/mcp",
            "::ffff:a9fe:a9fe",
            "is metadata",
          ],
          [
            "http://[64:ff9b::a9fe:a9fe]/mcp",
            "64:ff9b::a9fe:a9fe",
            "is metadata",
          ],
          [
            "http://[::FFFF:10.0.0.5]/mcp",
            "::ffff:a00:5",
            "carries an IPv4 address",
          ],
          // A leading zero is octal to the URL parser: not 10.0.0.5 at all.
          ["http://010.0.0.5/mcp", "8.0.0.5", "is public"],
        ];
        let url = "";
        const { server, looked, lines } = marked(
          () => grantOf(url),
          // As the system resolver answers for an address.
          async (host) => [host],
        );
        for (const [spelled, host, reason] of spellings) {
          url = spelled;
          looked.length = 0;
          lines.length = 0;
          expect([
            spelled,
            (await call(server.port, TOOLS_CALL)).status,
          ]).toEqual([spelled, 403]);
          expect(looked).toEqual([host]);
          expect(lines.join("\n")).toContain(`${host} ${reason}`);
        }
      });

      test("the grant's deny list is held by name and by address, before the private rules", async () => {
        const deny = ["Postgres.", "db..", "10.0.0.7", "FD00:0:0:0:0:0:0:7"];
        let url = "";
        let addresses: string[] = [];
        const { server, looked, lines } = marked(
          () => grantOf(url, { allow: "private", deny }),
          async () => addresses,
        );
        // By name, and an address named outright: refused without a lookup.
        for (const named of [
          "http://postgres:5432/mcp",
          "http://POSTGRES.:5432/mcp",
          "http://db:5432/mcp",
          "http://db..:5432/mcp",
          "http://10.0.0.7:8080/mcp",
          "http://167772167:8080/mcp",
          "http://[fd00::7]:8080/mcp",
        ]) {
          url = named;
          expect([named, (await call(server.port, TOOLS_CALL)).status]).toEqual(
            [named, 403],
          );
        }
        expect(looked).toEqual([]);
        expect(lines.join("\n")).toContain(
          "postgres is the installation's own",
        );
        // By what another name resolves to, in any spelling, alone or not.
        url = `http://${INSIDE}:4000/mcp`;
        for (const answer of [
          ["10.0.0.7"],
          ["fd00::7"],
          ["fd00:0:0:0:0:0:0:7"],
          ["10.0.0.5", "10.0.0.7"],
        ]) {
          addresses = answer;
          lines.length = 0;
          expect([
            answer,
            (await call(server.port, TOOLS_CALL)).status,
          ]).toEqual([answer, 403]);
          expect(lines.join("\n")).toContain("is the installation's own");
        }
      });

      test("Werft's own components on the grant's deny list are never dialled, by name or by an address another name moves to", async () => {
        // As the API hands it over: each component's name and addresses.
        const deny = [
          "egress-proxy",
          "172.20.0.6",
          "slack",
          "172.20.0.8",
          "ap-werft-proxy-pods",
          "10.244.1.6",
        ];
        let url = "";
        let addresses: string[] = [];
        const { server, looked, lines } = marked(
          () => grantOf(url, { allow: "private", deny }),
          async () => addresses,
        );
        for (const named of [
          "http://egress-proxy:3128/mcp",
          "http://EGRESS-PROXY.:3129/mcp",
          "http://slack:3000/mcp",
          "http://ap-werft-proxy-pods:3129/mcp",
          "http://172.20.0.6:3129/mcp",
        ]) {
          url = named;
          expect([named, (await call(server.port, TOOLS_CALL)).status]).toEqual(
            [named, 403],
          );
        }
        expect(looked).toEqual([]);
        // Registered while it answered outside, called once it answers with
        // a component's address.
        url = `http://${INSIDE}:4000/mcp`;
        for (const answer of [["172.20.0.6"], ["10.244.1.6"], ["172.20.0.8"]]) {
          addresses = answer;
          lines.length = 0;
          expect([
            answer,
            (await call(server.port, TOOLS_CALL)).status,
          ]).toEqual([answer, 403]);
          expect(lines.join("\n")).toContain("is the installation's own");
        }
      });

      test("the authorizer is never a registered private upstream", async () => {
        let url = "";
        const { auth, server, looked, lines } = marked(
          () => grantOf(url),
          async (host) => [host],
        );
        url = `${auth.url}/mcp`;
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        // By its host, before any lookup, and whatever the port.
        url = "http://127.0.0.1:9/mcp";
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        // And in the IPv4-mapped spelling of the same address.
        url = "http://[::ffff:127.0.0.1]:9/mcp";
        expect((await call(server.port, TOOLS_CALL)).status).toBe(403);
        expect(looked).toEqual([]);
        expect(lines.join("\n")).toContain(
          "127.0.0.1 is the installation's own",
        );
      });

      test("an authorizer reached by name is refused by that name and by every address the name has had", async () => {
        let upstreamAnswer = ["10.0.0.7"];
        let authorizerAnswer: () => Promise<string[]> = async () => [
          "10.0.0.7",
        ];
        let url = `http://${INSIDE}:4000/mcp`;
        const looked: string[] = [];
        const lines: string[] = [];
        const auth = authorizer(() => Response.json(grantOf(url)));
        const server = proxy(await byName(auth.url), 1, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          resolve: async (host) => {
            looked.push(host);
            return host === "localhost" ? authorizerAnswer() : upstreamAnswer;
          },
          selfAddresses: () => [],
        });
        const ask = async () => {
          looked.length = 0;
          lines.length = 0;
          return (await call(server.port, TOOLS_CALL)).status;
        };
        const OWN = "is the installation's own";
        // The address its name resolves to now, under another name.
        expect(await ask()).toBe(403);
        expect(lines.join("\n")).toContain(`10.0.0.7 ${OWN}`);
        // The name moved: the address it had is still refused, the new one too.
        authorizerAnswer = async () => ["10.0.0.8"];
        expect(await ask()).toBe(403);
        expect(lines.join("\n")).toContain(`10.0.0.7 ${OWN}`);
        upstreamAnswer = ["10.0.0.8"];
        expect(await ask()).toBe(403);
        expect(lines.join("\n")).toContain(`10.0.0.8 ${OWN}`);
        // An IPv4-mapped answer is the IPv4 address an upstream is dialled at.
        authorizerAnswer = async () => ["::ffff:10.0.0.9"];
        upstreamAnswer = ["10.0.0.9"];
        expect(await ask()).toBe(403);
        expect(lines.join("\n")).toContain(`10.0.0.9 ${OWN}`);
        // No address to tell it by is no judgment, whatever is remembered:
        // the upstream is not looked up, let alone dialled.
        upstreamAnswer = ["10.0.0.5"];
        const none: Array<() => Promise<string[]>> = [
          async () => [],
          async () => ["not-an-address"],
          async () => {
            throw new Error("getaddrinfo ENOTFOUND localhost");
          },
        ];
        for (const answer of none) {
          authorizerAnswer = answer;
          expect(await ask()).toBe(502);
          expect(looked).toEqual(["localhost"]);
          expect(lines.join("\n")).toContain(
            "the authorizer's addresses are unknown",
          );
        }
        // Its name is refused before the upstream is looked up.
        authorizerAnswer = async () => ["10.0.0.7"];
        url = "http://LOCALHOST.:4000/mcp";
        expect(await ask()).toBe(403);
        expect(looked).toEqual(["localhost"]);
        expect(lines.join("\n")).toContain(`localhost ${OWN}`);
      });

      describe("a grant under the public rules with the installation's deny list", () => {
        // The API judged the name public before it granted; here it answers
        // with what the list holds: a component's NIC on a public network,
        // a front VIP the operator listed, a public IPv6 address.
        const NIC = "93.184.215.30";
        const VIP = "93.184.215.40";
        const V6 = "2606:2800:220:1::30";
        const DENY = ["api", "postgres", NIC, "vip.example", VIP, V6];
        const REGISTERED = "registered.example";
        const publicOnly: EgressPolicy = {
          allow: [{ host: "models.example", port: 443 }],
          allowPrivate: [],
        };
        const OWN = "is the installation's own";

        test("a name that answers this proxy with an installation address is refused, not dialled, for an MCP server and a model alike", async () => {
          const mcp = marked(
            () =>
              grantOf(`https://${REGISTERED}/mcp`, {
                allow: "public_https",
                deny: DENY,
              }),
            async () => [NIC],
          );
          const refused = await call(mcp.server.port, TOOLS_CALL);
          expect(refused.status).toBe(403);
          expect(await refused.text()).toContain("mcp_server_unavailable");
          expect(mcp.lines.join("\n")).toContain(`${NIC} ${OWN}`);
          const model = marked(
            () => grantOf("https://models.example/base", { deny: DENY }),
            async () => [NIC],
            { selfAddresses: () => [], policy: publicOnly },
          );
          expect((await messages(model.server.port)).status).toBe(403);
          expect(model.lines.join("\n")).toContain(`${NIC} ${OWN}`);
          // Refused when judged, before the body is waited for: no usage
          // ledger entry is opened for a call that never goes out.
          expect(model.auth.ledgered).toEqual([]);
        });

        test("on the repository, packages, object store and judgment routes too, a name that answers with an installation address is refused, not dialled", async () => {
          const bearer = { authorization: `Bearer ${WORKER_TOKEN}` };
          const calls: Record<string, (port: number) => Promise<Response>> = {
            repository: (port) =>
              fetch(
                `http://127.0.0.1:${port}/repository/info/refs?service=git-upload-pack`,
                { headers: bearer },
              ),
            packages: (port) =>
              fetch(`http://127.0.0.1:${port}/packages/npm/left-pad`, {
                headers: bearer,
              }),
            object_store: (port) =>
              fetch(`http://127.0.0.1:${port}/object-store/bucket/key`, {
                headers: {
                  authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
                },
              }),
            judgment: (port) =>
              fetch(`http://127.0.0.1:${port}/decisions/v1/decisions`, {
                method: "POST",
                headers: bearer,
                body: '{"model":"m"}',
              }),
          };
          const answer = (body: { purpose: string }) => {
            const granted = grantOf(`https://${REGISTERED}/base`, {
              allow: "public_https",
              deny: DENY,
            });
            if (body.purpose === "object_store") {
              return {
                ...granted,
                upstream: { ...granted.upstream, target: "/bucket/key" },
              };
            }
            if (body.purpose !== "judgment") return granted;
            return { judgment_id: "judg-1", upstream: granted.upstream };
          };
          const { auth, server, looked, lines } = marked(answer, async () => [
            "93.184.216.34",
            NIC,
          ]);
          for (const [purpose, ask] of Object.entries(calls)) {
            looked.length = 0;
            lines.length = 0;
            const refused = await ask(server.port);
            expect([purpose, refused.status]).toEqual([purpose, 403]);
            expect([purpose, await refused.text()]).toEqual([
              purpose,
              expect.stringMatching(/is (one|an address) of the installation/),
            ]);
            expect([purpose, looked]).toEqual([purpose, [REGISTERED]]);
            expect([purpose, lines.join("\n")]).toEqual([
              purpose,
              expect.stringContaining(`${NIC} ${OWN}`),
            ]);
          }
          // Refused where it was judged: nothing was opened or reported for
          // a call that never went out.
          expect(auth.ledgered).toEqual([]);
          expect(auth.reported).toEqual([]);
        });

        test("one installation address among several answers, IPv6 in any spelling and a listed VIP are refused", async () => {
          let url = `https://${REGISTERED}/mcp`;
          let answer = ["93.184.216.34", NIC];
          const { server, lines } = marked(
            () => grantOf(url, { allow: "public_https", deny: DENY }),
            async () => answer,
          );
          const ask = async () => {
            lines.length = 0;
            return (await call(server.port, TOOLS_CALL)).status;
          };
          expect(await ask()).toBe(403);
          expect(lines.join("\n")).toContain(`${NIC} ${OWN}`);
          for (const v6 of [
            V6,
            "2606:2800:220:1:0:0:0:30",
            "2606:2800:0220:0001::0030",
          ]) {
            answer = ["93.184.216.34", v6];
            expect([v6, await ask()]).toEqual([v6, 403]);
            expect(lines.join("\n")).toContain(`${v6} ${OWN}`);
          }
          // A NAT64 answer for the NIC reaches the NIC.
          answer = ["93.184.216.34", "64:ff9b::5db8:d71e"];
          expect(await ask()).toBe(403);
          expect(lines.join("\n")).toContain(`64:ff9b::5db8:d71e ${OWN}`);
          // A VIP by the address another name now answers with, and by name.
          answer = [VIP];
          expect(await ask()).toBe(403);
          expect(lines.join("\n")).toContain(`${VIP} ${OWN}`);
          url = "https://VIP.Example./mcp";
          answer = ["93.184.216.34"];
          expect(await ask()).toBe(403);
          expect(lines.join("\n")).toContain(`vip.example ${OWN}`);
        });

        test("an answer the list does not hold passes the judgment, though the API saw an installation address before", async () => {
          // An https upstream named by an address is refused only after the
          // judgment, and so tells that it was passed without a dial.
          const url = "https://93.184.216.34/mcp";
          const { server, lines } = marked(
            () => grantOf(url, { allow: "public_https", deny: DENY }),
            async (host) => [host],
          );
          const passed = await call(server.port, TOOLS_CALL);
          expect(passed.status).toBe(502);
          expect(await passed.text()).toContain("mcp_server_unavailable");
          expect(lines.join("\n")).not.toContain(OWN);
        });

        test("the authorizer's addresses count when its name answers, and not knowing them refuses nothing the list does not", async () => {
          let authorizerAnswer: () => Promise<string[]> = async () => [
            "93.184.215.50",
          ];
          let url = `https://${REGISTERED}/mcp`;
          let answer = ["93.184.215.50"];
          const lines: string[] = [];
          const auth = authorizer(() =>
            Response.json(grantOf(url, { allow: "public_https", deny: DENY })),
          );
          const server = proxy(await byName(auth.url), 1, {
            logger: createProxyLogger("warn", (line) => lines.push(line)),
            resolve: async (host) =>
              host === "localhost" ? authorizerAnswer() : answer,
            selfAddresses: () => [],
          });
          const ask = async () => {
            lines.length = 0;
            return call(server.port, TOOLS_CALL);
          };
          expect((await ask()).status).toBe(403);
          expect(lines.join("\n")).toContain(`93.184.215.50 ${OWN}`);
          // By this exchange's own answer too, when nothing is remembered.
          const forgetting = proxy(await byName(auth.url), 1, {
            logger: createProxyLogger("warn", (line) => lines.push(line)),
            resolve: async (host) =>
              host === "localhost" ? authorizerAnswer() : answer,
            selfAddresses: () => [],
            authorizerAddressMemoryMs: 0,
          });
          lines.length = 0;
          expect((await call(forgetting.port, TOOLS_CALL)).status).toBe(403);
          expect(lines.join("\n")).toContain(`93.184.215.50 ${OWN}`);
          // Unknown: what the list holds is still refused, and nothing else
          // is turned away for it, as a list the grant lacked would be.
          for (const unknown of [
            async () => [],
            async () => {
              throw new Error("getaddrinfo ENOTFOUND localhost");
            },
            // A lookup that never answers holds nothing up either.
            () => new Promise<string[]>(() => {}),
          ]) {
            authorizerAnswer = unknown;
            answer = [NIC];
            expect((await ask()).status).toBe(403);
            expect(lines.join("\n")).toContain(`${NIC} ${OWN}`);
            url = "https://93.184.216.34/mcp";
            answer = ["93.184.216.34"];
            const passed = await ask();
            expect(passed.status).toBe(502);
            expect(await passed.text()).toContain("mcp_server_unavailable");
            expect(lines.join("\n")).not.toContain("addresses are unknown");
            url = `https://${REGISTERED}/mcp`;
          }
        });

        test.each([
          ["a grant with a list", ["postgres"], {}],
          ["a grant that came without one", [], {}],
          [
            "a grant with limits, which waits for the whole body",
            ["postgres"],
            {
              conversation_call_id: "call-slow",
              request_limits: {
                path: "/v1/messages",
                model: "m",
                max_tokens: 8,
                max_request_bytes: 10_000,
              },
            },
          ],
        ] as const)(
          "an address a regrant names while the body is still arriving is refused where the connection starts: %s",
          async (_, first, call) => {
            let deny: readonly string[] = first;
            let asks = 0;
            const made = marked(
              () => {
                asks += 1;
                const granted = grantOf(
                  "http://models.example:4010",
                  deny.length === 0 ? {} : { deny: [...deny] },
                );
                return "conversation_call_id" in call
                  ? { ...call, upstream: granted.upstream }
                  : granted;
              },
              async () => ["93.184.215.31"],
              {
                selfAddresses: () => [],
                regrantIntervalMs: 20,
                policy: {
                  allow: [{ host: "models.example", port: 4010 }],
                  allowPrivate: [],
                },
              },
            );
            const asked = async (count: number) => {
              while (asks < count) await Bun.sleep(5);
            };
            let body: ReadableStreamDefaultController<Uint8Array> | undefined;
            const slow = fetch(
              `http://127.0.0.1:${made.server.port}/provider/v1/messages`,
              {
                method: "POST",
                headers: { "x-api-key": PROVIDER_KEY },
                body: new ReadableStream<Uint8Array>({
                  start(controller) {
                    controller.enqueue(new TextEncoder().encode('{"model":'));
                    body = controller;
                  },
                }),
              },
            );
            // Judged with the address off the list; then two regrants name it.
            await asked(1);
            deny = ["postgres", "93.184.215.31"];
            await asked(3);
            // A later grant that no longer names it does not let it back in.
            deny = ["postgres"];
            await asked(asks + 2);
            body?.enqueue(new TextEncoder().encode('"m","max_tokens":8}'));
            body?.close();
            expect((await slow).status).toBe(403);
            expect(made.lines.join("\n")).toContain(`93.184.215.31 ${OWN}`);
          },
        );
      });

      test("what another exchange learns of the authorizer counts for one already under way", async () => {
        let authorizerAnswer = ["10.0.0.7"];
        const upstreamAnswers: Array<Promise<string[]>> = [];
        const lines: string[] = [];
        let whileLedgering: (() => Promise<void>) | null = null;
        const auth = authorizer(
          () => Response.json(grantOf(`http://${INSIDE}:4000`)),
          undefined,
          async () => {
            const during = whileLedgering;
            whileLedgering = null;
            await during?.();
            return Response.json({ state: "open" }, { status: 201 });
          },
        );
        const server = proxy(await byName(auth.url), 1, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          resolve: async (host) =>
            host === "localhost"
              ? authorizerAnswer
              : ((await upstreamAnswers.shift()) ?? []),
          selfAddresses: () => [],
        });
        // An MCP exchange, which opens no ledger entry of its own.
        const taught = async (address: string) => {
          authorizerAnswer = [address];
          upstreamAnswers.push(Promise.resolve(["93.184.216.34"]));
          return (await call(server.port, TOOLS_CALL)).status;
        };
        // While one exchange waits for its upstream's lookup, another finds
        // the authorizer at a new address: the one that lookup then answers.
        let answer: (addresses: string[]) => void = () => {};
        upstreamAnswers.push(
          new Promise((resolve) => {
            answer = resolve;
          }),
        );
        const waiting = messages(server.port);
        await until(() => upstreamAnswers.length === 0);
        expect(await taught("10.0.0.8")).toBe(403);
        answer(["10.0.0.8"]);
        expect((await waiting).status).toBe(403);
        expect(lines.join("\n")).toContain(
          "10.0.0.8 is the installation's own",
        );
        // Refused where it was judged: no ledger entry was opened for it.
        expect(auth.ledgered).toEqual([]);
        // And while a judged exchange waits for its ledger entry, the
        // address it was judged at becomes the authorizer's: not dialled,
        // and the entry is given back.
        lines.length = 0;
        let other = 0;
        upstreamAnswers.push(Promise.resolve(["10.0.0.9"]));
        whileLedgering = async () => {
          other = await taught("10.0.0.9");
        };
        expect((await messages(server.port)).status).toBe(403);
        expect(other).toBe(403);
        expect(lines.join("\n")).toContain(
          "10.0.0.9 is the installation's own",
        );
        await until(() => auth.ledgered.length === 2);
        expect(auth.ledgered.map(({ op }) => op)).toEqual(["open", "release"]);
        expect(auth.ledgered[1]?.exchange_id).toBe(
          auth.ledgered[0]?.exchange_id ?? "",
        );
      }, 15_000);

      test("the authorizer's address an exchange looked up stays its own however long its upstream's lookup takes", async () => {
        let answer: (addresses: string[]) => void = () => {};
        const pending = new Promise<string[]>((resolve) => {
          answer = resolve;
        });
        let asked = false;
        const lines: string[] = [];
        const auth = authorizer(() =>
          Response.json(grantOf(`http://${INSIDE}:4000/mcp`)),
        );
        const server = proxy(await byName(auth.url), 1, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          resolve: async (host) => {
            if (host === "localhost") return ["10.0.0.7"];
            asked = true;
            return pending;
          },
          selfAddresses: () => [],
          authorizerAddressMemoryMs: 20,
        });
        const waiting = call(server.port, TOOLS_CALL);
        await until(() => asked);
        // Longer than the shared memory keeps an address.
        await Bun.sleep(80);
        answer(["10.0.0.7"]);
        expect((await waiting).status).toBe(403);
        expect(lines.join("\n")).toContain(
          "10.0.0.7 is the installation's own",
        );
      }, 15_000);

      test("a judge's private endpoint is held to the same rules", async () => {
        const lines: string[] = [];
        // Not 127.0.0.1: the test's authorizer listens there.
        let addresses = ["127.0.0.2"];
        const up = inside(() =>
          Response.json({
            model: "gpt-6-luna",
            choice: "yes",
            usage: { input_tokens: 1, output_tokens: 0 },
          }),
        );
        const auth = authorizer(() =>
          Response.json({
            judgment_id: "judg-1",
            upstream: {
              url: `http://${INSIDE}:${up.port}`,
              headers: [],
              ...PRIVATE,
            },
          }),
        );
        const server = proxy(auth.url, 1, {
          logger: createProxyLogger("warn", (line) => lines.push(line)),
          resolve: async () => addresses,
          selfAddresses: () => [],
        });
        const decide = () =>
          fetch(`http://127.0.0.1:${server.port}/decisions/v1/decisions`, {
            method: "POST",
            headers: { authorization: "Bearer judge-token-of-this-test" },
            body: '{"model":"gpt-6-luna"}',
          });
        expect((await decide()).status).toBe(403);
        expect(lines.join("\n")).toContain(
          "127.0.0.2 is loopback, not private",
        );
        expect(up.seen).toEqual([]);
        if (lan === undefined) return;
        addresses = [lan];
        expect((await decide()).status).toBe(200);
        expect(up.seen.map(({ path }) => path)).toEqual(["/v1/decisions"]);
      });
    });

    test("the built-in server is not dialled when the authorizer's name resolves to metadata", async () => {
      const seen: string[] = [];
      const api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === "/authorize") {
            return Response.json({
              session_id: "sess-1",
              attempt_id: "att-1",
              upstream: { url: "/mcp/github", headers: [] },
            });
          }
          seen.push(path);
          return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
        },
      });
      servers.push(api);
      for (const address of [
        "100.100.100.200",
        "fd00:ec2::254",
        "169.254.170.2",
        "::ffff:a9fe:a9fe",
        "::ffff:169.254.169.254",
        "64:ff9b::a9fe:a9fe",
      ]) {
        const server = proxy(`http://127.0.0.1:${api.port}`, 1, {
          resolve: async () => [address],
        });
        const response = await fetch(
          `http://127.0.0.1:${server.port}/mcp/github`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${"w".repeat(24)}`,
              "content-type": "application/json",
            },
            body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
          },
        );
        expect(response.status, address).toBe(403);
        const said = await response.text();
        expect(said, address).toContain("mcp_server_unavailable");
        expect(said).not.toContain(address);
      }
      expect(seen).toEqual([]);
    });

    describe("while the built-in server restarts", () => {
      const GRANT = "signed-grant-for-one-exchange";
      const TOOLS_LIST = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';
      const grantAnswer = () =>
        Response.json({
          session_id: "sess-1",
          attempt_id: "att-1",
          upstream: {
            url: "/mcp/github",
            headers: [["authorization", `Bearer ${GRANT}`]],
          },
        });
      const listen = (port: number, hits: string[], onAuthorize: () => void) =>
        Bun.serve({
          hostname: "127.0.0.1",
          port,
          fetch(request) {
            const path = new URL(request.url).pathname;
            if (path === "/authorize") {
              onAuthorize();
              return grantAnswer();
            }
            hits.push(path);
            return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
          },
        });
      // The lookup follows the grant and precedes the dial, so `firstLookup`
      // is the moment to take the server down.
      const viaProxy = (
        api: { port?: number | undefined },
        firstLookup = () => {},
      ) => {
        let looked = false;
        return proxy(`http://127.0.0.1:${api.port}`, 1, {
          resolve: async (host) => {
            if (!looked) {
              looked = true;
              firstLookup();
            }
            return host === "127.0.0.1" ? ["127.0.0.1"] : [];
          },
          undecidedHold: { ms: 2_000, backoffMs: [20] },
        });
      };
      const post = (port: number) =>
        fetch(`http://127.0.0.1:${port}/mcp/github`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${WORKER_TOKEN}`,
            "content-type": "application/json",
          },
          body: TOOLS_LIST,
        });
      const AWAY = {
        code: "call_not_started",
        type: "werft_unavailable",
        next: "retry_later",
      };
      const UNSURE = {
        code: "call_unanswered",
        type: "werft_unavailable",
        next: "check_first",
      };
      /** The error of an answer the proxy says is Werft's own. */
      const toldOf = async (response: Response): Promise<AgentError> => {
        expect(response.headers.get(WERFT_ERROR_HEADER)).toBe("1");
        const { error } = JSON.parse(await response.text());
        expect(error.message).not.toMatch(/site|network|allowed|words/);
        return error;
      };

      test("a refused connection is dialled again and the call succeeds", async () => {
        const hits: string[] = [];
        let api = listen(0, hits, () => {});
        servers.push(api);
        const port = api.port ?? 0;
        const server = viaProxy(api, () => {
          api.stop(true);
          setTimeout(() => {
            api = listen(port, hits, () => {});
            servers.push(api);
          }, 450);
        });
        const response = await post(server.port);
        expect(response.status).toBe(200);
        expect(hits).toEqual(["/mcp/github"]);
      });

      test("a connection that stays refused answers 503 with a retry hint", async () => {
        const hits: string[] = [];
        const api = listen(0, hits, () => {});
        servers.push(api);
        const started = Date.now();
        const response = await post(viaProxy(api, () => api.stop(true)).port);
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).not.toBeNull();
        expect(await toldOf(response)).toMatchObject(AWAY);
        expect(Date.now() - started).toBeLessThan(3_500);
        expect(hits).toEqual([]);
      });

      test("a name that does not come back is told as Werft's own tools being away", async () => {
        const hits: string[] = [];
        const api = listen(0, hits, () => {});
        servers.push(api);
        const server = proxy(`http://127.0.0.1:${api.port}`, 1, {
          resolve: async () => [],
          undecidedHold: { ms: 200, backoffMs: [20] },
        });
        const response = await post(server.port);
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).not.toBeNull();
        expect(await toldOf(response)).toMatchObject(AWAY);
        expect(hits).toEqual([]);
      });

      test("its own answer that it failed is Werft's, and holds none of its words", async () => {
        const api = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: (request) =>
            new URL(request.url).pathname === "/authorize"
              ? grantAnswer()
              : Response.json(
                  { error: { code: "BACKEND_UNAVAILABLE", message: "words" } },
                  { status: 503 },
                ),
        });
        servers.push(api);
        const response = await post(viaProxy(api).port);
        expect(response.status).toBe(503);
        expect(await toldOf(response)).toMatchObject(UNSURE);
      });

      test("a retry whose lookup is refused does not fall back to the old address", async () => {
        const hits: string[] = [];
        let api = listen(0, hits, () => {});
        servers.push(api);
        const port = api.port ?? 0;
        let lookups = 0;
        const server = proxy(`http://127.0.0.1:${port}`, 1, {
          resolve: async () => {
            lookups++;
            if (lookups === 1) {
              api.stop(true);
              // A server is back on the old address soon after.
              setTimeout(() => {
                api = listen(port, hits, () => {});
                servers.push(api);
              }, 100);
              return ["127.0.0.1"];
            }
            // The name now points outside.
            return ["8.8.8.8"];
          },
          undecidedHold: { ms: 2_000, backoffMs: [20] },
        });
        const response = await post(server.port);
        expect(response.status).toBe(403);
        expect(hits).toEqual([]);
      });

      test("an error after the request was sent is not dialled again", async () => {
        let mcpCalls = 0;
        const raw = createServer((socket) => {
          let received = Buffer.alloc(0);
          socket.on("data", (chunk: Buffer) => {
            received = Buffer.concat([received, chunk]);
            const end = received.indexOf("\r\n\r\n");
            if (end < 0) return;
            const head = received.subarray(0, end).toString("latin1");
            const length = Number(
              /content-length: (\d+)/i.exec(head)?.[1] ?? 0,
            );
            if (received.byteLength < end + 4 + length) return;
            if (head.startsWith("POST /authorize")) {
              const body = JSON.stringify({
                session_id: "sess-1",
                attempt_id: "att-1",
                upstream: { url: "/mcp/github", headers: [] },
              });
              socket.end(
                `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
              );
              return;
            }
            mcpCalls++;
            socket.destroy();
          });
        });
        await new Promise<void>((resolve) =>
          raw.listen(0, "127.0.0.1", resolve),
        );
        servers.push({ stop: () => raw.close() });
        const port = (raw.address() as { port: number }).port;
        const response = await post(viaProxy({ port }).port);
        expect(response.status).toBe(502);
        expect(await toldOf(response)).toMatchObject(UNSURE);
        expect(mcpCalls).toBe(1);
      });

      test("a catalog server that refuses the connection keeps its 502", async () => {
        const auth = authorizer(
          granting(`http://upstream.test:${REFUSING_PORT}/mcp`, []),
        );
        const server = proxy(auth.url, REFUSING_PORT);
        const started = Date.now();
        const response = await call(
          server.port,
          TOOLS_CALL,
          "POST",
          AbortSignal.timeout(REFUSAL_DEADLINE_MS),
        );
        expect(response.status).toBe(502);
        expect(response.headers.get("retry-after")).toBeNull();
        // A retry would wait at least 200 ms and then 400 ms more.
        expect(Date.now() - started).toBeLessThan(1_000);
      });
    });

    test("a catalog URL on the authorizer's origin is still held to the allowlist", async () => {
      const seen: string[] = [];
      let origin = "";
      const api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === "/authorize") {
            return Response.json({
              session_id: "sess-1",
              attempt_id: "att-1",
              upstream: {
                url: `${origin}/mcp/github`,
                headers: [],
              },
            });
          }
          seen.push(path);
          return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
        },
      });
      servers.push(api);
      origin = `http://127.0.0.1:${api.port}`;
      const server = proxy(`http://127.0.0.1:${api.port}`, 1, {
        resolve: async (host) => (host === "127.0.0.1" ? ["127.0.0.1"] : []),
      });
      const response = await fetch(`http://127.0.0.1:${server.port}/mcp/fake`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${WORKER_TOKEN}`,
          "content-type": "application/json",
        },
        body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
      });
      expect(response.status).toBe(403);
      expect(seen).toEqual([]);
    });

    test("a refusal with a receipt names it; a batch never reaches the authorizer", async () => {
      const up = upstream(() => new Response("ok"));
      const receipt = "0a1b2c3d-0000-5000-8000-000000000001";
      const auth = authorizer(() =>
        Response.json(
          { code: "CREDENTIAL_UNBOUND", message: "x", receipt_id: receipt },
          { status: 403 },
        ),
      );
      const server = proxy(auth.url, up.port);
      const refused = await call(server.port, TOOLS_CALL);
      expect(refused.status).toBe(403);
      expect(await refused.text()).toBe(refusedAs(receipt));
      const batch = await call(server.port, `[${TOOLS_CALL}]`);
      expect(batch.status).toBe(400);
      expect(auth.asked).toHaveLength(1);
      expect(up.seen).toEqual([]);
    });

    test("a refusal the API words for the agent is passed on as it is; one it words not, or in a way not known here, names no cause", async () => {
      const up = upstream(() => new Response("ok"));
      const receipt = crypto.randomUUID();
      const told = agentError("MCP_SERVER_UNAVAILABLE", { id: receipt });
      for (const [agent, said] of [
        [told, `${agentErrorJson(told)}\n`],
        [undefined, refusedAs(receipt)],
        [{ ...told, next: "something_new" }, refusedAs(receipt)],
      ] as const) {
        const auth = authorizer(() =>
          Response.json(
            {
              code: "CREDENTIAL_UNBOUND",
              message: "x",
              details: {
                reason_code: "workspace_server_unavailable",
                receipt_id: receipt,
                agent_error: agent,
              },
              receipt_id: receipt,
            },
            { status: 403 },
          ),
        );
        const refused = await call(proxy(auth.url, up.port).port, TOOLS_CALL);
        expect([refused.status, await refused.text()]).toEqual([403, said]);
      }
      expect(up.seen).toEqual([]);
    });

    test("a refusal's receipt reads the same in either shape", async () => {
      const up = upstream(() => new Response("ok"));
      const receipt = "0a1b2c3d-0000-5000-8000-000000000001";
      for (const [shape, said] of SHAPES) {
        const auth = authorizer(() =>
          Response.json(
            said({
              code: "CREDENTIAL_UNBOUND",
              message: "x",
              receipt_id: receipt,
            }),
            { status: 403 },
          ),
        );
        const server = proxy(auth.url, up.port);
        const refused = await call(server.port, TOOLS_CALL);
        expect([shape, refused.status, await refused.text()]).toEqual([
          shape,
          403,
          refusedAs(receipt),
        ]);
      }
      expect(up.seen).toEqual([]);
    });

    test("an upstream 401 with a challenge reaches the worker as 401 mcp_account_refused, with no challenge", async () => {
      const up = upstream(
        () =>
          new Response("bad credential", {
            status: 401,
            headers: { "www-authenticate": 'Bearer resource_metadata="x"' },
          }),
      );
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}/mcp`, [
          ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
        ]),
      );
      const server = proxy(auth.url, up.port);
      const response = await call(server.port, TOOLS_CALL);
      expect(response.status).toBe(401);
      expect(await response.text()).toBe(UNAUTHORIZED);
      expect(response.headers.get("www-authenticate")).toBeNull();
    });

    test("an upstream 401 reaches the worker as 401 mcp_account_refused, with none of the server's body or headers, and the next call goes through", async () => {
      const value = `mcp_${randomBytes(24).toString("base64url")}`;
      let refusing = true;
      const up = upstream(() => {
        if (!refusing) {
          return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
        }
        refusing = false;
        return new Response(`token ${value} has expired`, {
          status: 401,
          headers: {
            "www-authenticate": `Bearer error="invalid_token", error_description="${value}"`,
            "x-account": value,
            "mcp-session-id": value,
          },
        });
      });
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}/mcp`, [
          ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
        ]),
      );
      const lines: string[] = [];
      const server = proxy(auth.url, up.port, {
        logger: createProxyLogger("debug", (line) => lines.push(line)),
      });
      const response = await call(server.port, TOOLS_CALL);
      expect(response.status).toBe(401);
      expect(await response.text()).toBe(UNAUTHORIZED);
      expect(response.headers.get("www-authenticate")).toBeNull();
      expect(response.headers.get("x-account")).toBeNull();
      expect(response.headers.get("mcp-session-id")).toBeNull();
      const headers = JSON.stringify([...response.headers]);
      expect(headers.includes(value)).toBe(false);
      const next = await call(server.port, TOOLS_CALL);
      expect(next.status).toBe(200);
      expect(await next.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
      expect(up.seen).toHaveLength(2);
      const logged = lines.join("\n");
      expect(logged.includes(value)).toBe(false);
      expect(logged).toContain('"status":401');
    });

    test("an upstream 403, 404 or 500 is relayed as before: its status and body, no challenge, never the 401 mark", async () => {
      for (const status of [403, 404, 500]) {
        const up = upstream(
          () =>
            new Response(`refused with ${status}`, {
              status,
              headers: {
                "www-authenticate": 'Bearer error="insufficient_scope"',
              },
            }),
        );
        const auth = authorizer(
          granting(`http://upstream.test:${up.port}/mcp`, [
            ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
          ]),
        );
        const server = proxy(auth.url, up.port);
        const response = await call(server.port, TOOLS_CALL);
        expect([
          response.status,
          await response.text(),
          response.headers.get("www-authenticate"),
        ]).toEqual([status, `refused with ${status}`, null]);
      }
    });

    test("a refusal the proxy makes itself on the MCP route never carries the server's mark", async () => {
      const up = upstream(() => new Response("ok"));
      const receipt = "0a1b2c3d-0000-5000-8000-000000000002";
      const answers: Array<[string, () => Response, number, string]> = [
        [
          "a refusal with no receipt",
          () => new Response("x", { status: 403 }),
          403,
          refusedAs(),
        ],
        [
          "a refusal with a receipt",
          () =>
            Response.json(
              { code: "CREDENTIAL_UNBOUND", message: "x", receipt_id: receipt },
              { status: 403 },
            ),
          403,
          refusedAs(receipt),
        ],
        [
          "a body that is not one JSON-RPC message",
          () => new Response("unreached"),
          400,
          "one JSON-RPC message is required\n",
        ],
      ];
      for (const [shape, answer, status, said] of answers) {
        const server = proxy(authorizer(answer).url, up.port);
        const response = await call(
          server.port,
          status === 400 ? `[${TOOLS_CALL}]` : TOOLS_CALL,
        );
        const text = await response.text();
        expect([shape, response.status, text]).toEqual([shape, status, said]);
        expect(text).not.toContain("mcp_account_refused");
      }
      expect(up.seen).toEqual([]);
    });

    test("an upstream 401 off the MCP route is relayed with its own status and body, not the server's mark", async () => {
      const up = upstream(
        () => new Response("provider says no", { status: 401 }),
      );
      const auth = authorizer((body) =>
        body.token === WORKER_TOKEN
          ? Response.json({
              session_id: "s",
              attempt_id: "a",
              upstream: {
                url: `http://upstream.test:${up.port}/base`,
                headers: [["authorization", "Basic cmVhZGVyOnBhc3M="]],
                ...(body.purpose === "object_store"
                  ? { target: "/bucket/key" }
                  : {}),
              },
            })
          : new Response("no", { status: 401 }),
      );
      const server = proxy(auth.url, up.port);
      const ask = (path: string, headers: Record<string, string>) =>
        fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
      const bearer = { authorization: `Bearer ${WORKER_TOKEN}` };
      const outcomes: Array<[string, number, string]> = [];
      for (const [name, response] of [
        [
          "repository",
          await ask("/repository/info/refs?service=git-upload-pack", bearer),
        ],
        [
          "object store",
          await ask("/object-store/bucket/key", {
            authorization: `AWS4-HMAC-SHA256 Credential=${WORKER_TOKEN}/20261008/auto/s3/aws4_request, SignedHeaders=host, Signature=0`,
          }),
        ],
        ["packages", await ask("/packages/npm/left-pad", bearer)],
      ] as const) {
        outcomes.push([name, response.status, await response.text()]);
      }
      expect(outcomes).toEqual([
        ["repository", 401, "provider says no"],
        ["object store", 401, "provider says no"],
        ["packages", 401, "provider says no"],
      ]);
    });

    test("a built-in server's 401 is not mcp_server_unauthorized: its own body, as a 403, with no challenge", async () => {
      const api = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          if (new URL(request.url).pathname === "/authorize") {
            return Response.json({
              session_id: "sess-1",
              attempt_id: "att-1",
              upstream: { url: "/mcp/github", headers: [] },
            });
          }
          return new Response("grant rejected by the api", {
            status: 401,
            headers: { "www-authenticate": 'Bearer realm="werft"' },
          });
        },
      });
      servers.push(api);
      const server = proxy(`http://127.0.0.1:${api.port}`, 1, {
        resolve: async (host) => (host === "127.0.0.1" ? ["127.0.0.1"] : []),
      });
      const response = await fetch(
        `http://127.0.0.1:${server.port}/mcp/github`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${WORKER_TOKEN}`,
            "content-type": "application/json",
          },
          body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        },
      );
      const text = await response.text();
      expect([response.status, text]).toEqual([
        403,
        "grant rejected by the api",
      ]);
      expect(text).not.toContain("mcp_account_refused");
      expect(response.headers.get("www-authenticate")).toBeNull();
    });

    test("an upstream 401's body is cancelled, so its connection is released", async () => {
      let released = false;
      const up = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          if (new URL(request.url).pathname === "/usage") {
            return new Response("not an authorizer", { status: 404 });
          }
          // Never ends: only the proxy letting go of it releases it.
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("expired"));
              },
              cancel() {
                released = true;
              },
            }),
            { status: 401 },
          );
        },
      });
      servers.push(up);
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}/mcp`, [
          ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
        ]),
      );
      const server = proxy(auth.url, up.port ?? 0);
      const response = await call(server.port, TOOLS_CALL);
      expect([response.status, await response.text()]).toEqual([
        401,
        UNAUTHORIZED,
      ]);
      await until(() => released);
    });

    test("an upstream that cannot be reached is the proxy's 502, marked unreached", async () => {
      const auth = authorizer(
        granting(`http://upstream.test:${REFUSING_PORT}/mcp`, [
          ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
        ]),
      );
      const server = proxy(auth.url, REFUSING_PORT);
      const response = await call(
        server.port,
        TOOLS_CALL,
        "POST",
        AbortSignal.timeout(REFUSAL_DEADLINE_MS),
      );
      expect(response.status).toBe(502);
      expect(response.headers.get(UPSTREAM_UNREACHED_HEADER)).toBe("1");
      expect(await response.text()).toContain('"code":"mcp_unanswered"');
    });

    test("the authorizer's own 401 on the MCP route is still the egress token's refusal", async () => {
      const up = upstream(() => new Response("ok"));
      const auth = authorizer(() => new Response("x", { status: 401 }));
      const server = proxy(auth.url, up.port);
      const response = await call(server.port, TOOLS_CALL);
      expect(response.status).toBe(401);
      expect(await response.text()).toBe(refusedAs());
      expect(up.seen).toEqual([]);
    });

    test("the tools a server lists are reported under the account they were listed to; one whose grant names no account, as a built-in server's, is not", async () => {
      const listing = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';
      const up = upstream(() =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: { tools: [{ name: "whoami", description: "MARK" }] },
        }),
      );
      const reported: McpToolList[] = [];
      const listed = async (on: { account?: string }, body = listing) => {
        const url = `http://upstream.test:${up.port}/mcp`;
        const auth = authorizer(() =>
          Response.json({
            session_id: "sess-1",
            attempt_id: "att-1",
            upstream: { url, headers: [], ...on },
          }),
        );
        const server = proxy(auth.url, up.port, {
          reportMcpToolList: (list) => reported.push(list),
        });
        const response = await call(server.port, body);
        expect(response.status).toBe(200);
        expect(await response.text()).toContain("MARK");
        return reported.splice(0);
      };
      const account = "a".repeat(16);
      expect(await listed({ account })).toEqual([
        {
          token: WORKER_TOKEN,
          server: "fake",
          account,
          tools: [{ name: "whoami", readOnly: false }],
        },
      ]);
      expect(await listed({})).toEqual([]);
      expect(await listed({ account }, TOOLS_CALL)).toEqual([]);
    });

    describe("an MCP server's own refusal is reported", () => {
      const refusing = (status: number) => {
        const up = upstream(() => new Response("no", { status }));
        const auth = authorizer(
          granting(`http://upstream.test:${up.port}/mcp`, [
            ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
          ]),
        );
        const reported: McpServerRefusal[] = [];
        const server = proxy(auth.url, up.port, {
          reportMcpServerRefusal: (refusal) => reported.push(refusal),
        });
        return { server, reported, up };
      };

      test("a 401 and a 403 are each reported once, with the token, server, method and tool", async () => {
        for (const status of [401, 403] as const) {
          const { server, reported } = refusing(status);
          const response = await call(server.port, TOOLS_CALL);
          expect(response.status).toBe(status);
          await response.body?.cancel();
          expect(reported).toEqual([
            {
              token: WORKER_TOKEN,
              server: "fake",
              method: "tools/call",
              tool: "whoami",
              status,
            },
          ]);
        }
      });

      test("a refusal of no tool call names its method and no tool, and one of a GET neither", async () => {
        const { server, reported } = refusing(401);
        const listed = await call(
          server.port,
          '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        );
        await listed.body?.cancel();
        const streamed = await call(server.port, "", "GET");
        await streamed.body?.cancel();
        expect(reported).toEqual([
          {
            token: WORKER_TOKEN,
            server: "fake",
            method: "tools/list",
            tool: null,
            status: 401,
          },
          {
            token: WORKER_TOKEN,
            server: "fake",
            method: null,
            tool: null,
            status: 401,
          },
        ]);
      });

      test("a 200, 404 or 500 is not reported", async () => {
        for (const status of [200, 404, 500]) {
          const { server, reported, up } = refusing(status);
          const response = await call(server.port, TOOLS_CALL);
          expect(response.status).toBe(status);
          await response.body?.cancel();
          expect([status, up.seen.length, reported]).toEqual([status, 1, []]);
        }
      });

      test("a refusal Werft makes itself is not reported: the call never reached the server", async () => {
        const up = upstream(() => new Response("no", { status: 401 }));
        const reported: McpServerRefusal[] = [];
        for (const status of [401, 403]) {
          const auth = authorizer(() =>
            Response.json(
              {
                code: "FORBIDDEN",
                message: "The workspace does not allow this MCP tool",
              },
              { status },
            ),
          );
          const server = proxy(auth.url, up.port, {
            reportMcpServerRefusal: (refusal) => reported.push(refusal),
          });
          const response = await call(server.port, TOOLS_CALL);
          expect(response.status).toBe(status);
          await response.body?.cancel();
        }
        expect(up.seen).toEqual([]);
        expect(reported).toEqual([]);
      });

      test("the built-in server's 401 is the API's own and is not reported", async () => {
        const api = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            return new URL(request.url).pathname === "/authorize"
              ? Response.json({
                  session_id: "sess-1",
                  attempt_id: "att-1",
                  upstream: { url: "/mcp/github", headers: [] },
                })
              : new Response("no", { status: 401 });
          },
        });
        servers.push(api);
        const reported: McpServerRefusal[] = [];
        const server = proxy(`http://127.0.0.1:${api.port}`, 1, {
          resolve: async (host) => (host === "127.0.0.1" ? ["127.0.0.1"] : []),
          reportMcpServerRefusal: (refusal) => reported.push(refusal),
        });
        const response = await fetch(
          `http://127.0.0.1:${server.port}/mcp/github`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${WORKER_TOKEN}`,
              "content-type": "application/json",
            },
            body: TOOLS_CALL,
          },
        );
        expect(response.status).toBe(403);
        await response.body?.cancel();
        expect(reported).toEqual([]);
      });
    });

    test("asks again as a regrant while the exchange is open", async () => {
      const gate = new Promise<void>(() => {});
      const up = upstream(
        () =>
          new Response(
            new ReadableStream({
              async start(controller) {
                controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
                await gate;
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      );
      const auth = authorizer(
        granting(`http://upstream.test:${up.port}/mcp`, [
          ["authorization", `Bearer ${SERVICE_ACCOUNT}`],
        ]),
      );
      const server = proxy(auth.url, up.port, { regrantIntervalMs: 20 });
      const response = await call(server.port, TOOLS_CALL);
      await response.body?.getReader().read();
      await until(() => auth.asked.length >= 2);
      expect(auth.asked[0]).not.toHaveProperty("regrant");
      expect(auth.asked[1]).toMatchObject({
        regrant: true,
        rpc: { method: "tools/call", tool: "whoami" },
      });
      // A regrant says what the first ask said: the API may judge it alike.
      expect(auth.features.slice(0, 2)).toEqual([
        "registered-upstream,registered-private-upstream,registered-public-deny,registered-upstream-routes,line-caller-waits,registered-redirects,billing-ref,tool-input,tool-files,tool-folder",
        "registered-upstream,registered-private-upstream,registered-public-deny,registered-upstream-routes,line-caller-waits,registered-redirects,billing-ref,tool-input,tool-files,tool-folder",
      ]);
      await response.body?.cancel().catch(() => {});
    });
  });
});

async function mintCertificate(
  directory: string,
  name: string,
): Promise<{ cert: string; key: string }> {
  const keyPath = join(directory, `${name}.key`);
  const certPath = join(directory, `${name}.crt`);
  const generate = Bun.spawn(
    [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${name}`,
      "-addext",
      `subjectAltName=DNS:${name}`,
      "-keyout",
      keyPath,
      "-out",
      certPath,
    ],
    { stderr: "pipe", stdout: "ignore" },
  );
  if ((await generate.exited) !== 0) {
    throw new Error(
      `openssl could not mint a test certificate:\n${await new Response(generate.stderr).text()}`,
    );
  }
  return {
    cert: await Bun.file(certPath).text(),
    key: await Bun.file(keyPath).text(),
  };
}
