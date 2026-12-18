import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { egressProxyConfigFromEnv } from "./config.ts";

const GATEWAY = { WORKER_GATEWAY_URL: "http://api:3200" };

describe("egressProxyConfigFromEnv", () => {
  test("reads the worker gateway as the one destination, and the listen address", () => {
    expect(
      egressProxyConfigFromEnv({
        WORKER_GATEWAY_URL: "http://host.docker.internal:3000",
        EGRESS_PROXY_HOST: "127.0.0.1",
        EGRESS_PROXY_PORT: "8080",
        LOG_LEVEL: "warn",
      }),
    ).toEqual({
      allowPrivate: [{ host: "host.docker.internal", port: 3000 }],
      bodyRoomMib: {},
      credential: null,
      gateway: { host: "host.docker.internal", port: 3000 },
      hostname: "127.0.0.1",
      logLevel: "warn",
      port: 8080,
      removed: [],
    });
  });

  test("the worker gateway is read as the host and port a worker's request names", () => {
    const of = (value: string) =>
      egressProxyConfigFromEnv({ WORKER_GATEWAY_URL: value });
    expect(of("http://api:3200").gateway).toEqual({ host: "api", port: 3200 });
    expect(of("http://API.internal.:3200/").gateway).toEqual({
      host: "api.internal",
      port: 3200,
    });
    expect(of("http://gateway.example").gateway).toEqual({
      host: "gateway.example",
      port: 80,
    });
    expect(of("http://[::1]:3200").gateway).toEqual({
      host: "::1",
      port: 3200,
    });
    // A tunnelled gateway stands in no control line, and is still reached.
    expect(of("https://api:3200").gateway).toBeNull();
    expect(of("https://api:3200").allowPrivate).toEqual([
      { host: "api", port: 3200 },
    ]);
    expect(of("https://Gateway.example").allowPrivate).toEqual([
      { host: "gateway.example", port: 443 },
    ]);
    expect(() => of("not a url")).toThrow("WORKER_GATEWAY_URL is not a URL");
    // A bare host:port reads as a scheme, and names no gateway.
    expect(() => of("api:3200")).toThrow(
      "WORKER_GATEWAY_URL must be http or https",
    );
  });

  test("without the worker gateway the proxy does not start: every worker would fail silently", () => {
    for (const environment of [{}, { WORKER_GATEWAY_URL: "" }]) {
      expect(() => egressProxyConfigFromEnv(environment)).toThrow(
        "WORKER_GATEWAY_URL must name the worker gateway",
      );
    }
  });

  test("the trace ingest is the one destination after the gateway, its exact host and port, and only when set", () => {
    const of = (value?: string) =>
      egressProxyConfigFromEnv({ ...GATEWAY, TRACE_INGEST_URL: value });
    expect(of("http://api:4319").allowPrivate).toEqual([
      { host: "api", port: 3200 },
      { host: "api", port: 4319 },
    ]);
    expect(of("https://Ingest.example./v1").allowPrivate).toEqual([
      { host: "api", port: 3200 },
      { host: "ingest.example", port: 443 },
    ]);
    // It stands in no control line: that is the gateway's alone.
    expect(of("http://api:4319").gateway).toEqual({ host: "api", port: 3200 });
    for (const unset of [undefined, "", " "]) {
      expect(of(unset).allowPrivate).toEqual([{ host: "api", port: 3200 }]);
    }
    expect(() => of("api:4319")).toThrow(
      "TRACE_INGEST_URL must be http or https",
    );
    expect(() => of("not a url")).toThrow("TRACE_INGEST_URL is not a URL");
  });

  // Migrate and the API carried both lists into the workspaces' allowed
  // addresses, which the forward proxy asks the API for.
  test("the two forward lists are read no more: an entry on them opens nothing, a malformed one stops nothing, and each set one is named as removed", () => {
    const config = egressProxyConfigFromEnv({
      ...GATEWAY,
      EGRESS_ALLOWLIST: "api.anthropic.com:443,no-port",
      EGRESS_PRIVATE_ALLOWLIST: "wiki.corp.example:443,api:3200",
    });
    expect(config.allowPrivate).toEqual([{ host: "api", port: 3200 }]);
    expect(config.removed).toEqual([
      "EGRESS_ALLOWLIST",
      "EGRESS_PRIVATE_ALLOWLIST",
    ]);
    for (const unset of [
      {},
      { EGRESS_ALLOWLIST: "", EGRESS_PRIVATE_ALLOWLIST: " " },
    ]) {
      expect(
        egressProxyConfigFromEnv({ ...GATEWAY, ...unset }).removed,
      ).toEqual([]);
    }
  });

  test("defaults the port, address and level", () => {
    expect(egressProxyConfigFromEnv(GATEWAY)).toMatchObject({
      hostname: "0.0.0.0",
      logLevel: "info",
      port: 3128,
    });
  });

  test("a level that names none fails at startup instead of logging at info", () => {
    expect(() =>
      egressProxyConfigFromEnv({ ...GATEWAY, LOG_LEVEL: "verbose" }),
    ).toThrow('LOG_LEVEL must be one of debug|info|warn|error, got "verbose"');
  });

  test("the body room variables set only the rooms they name, and a value that is no positive whole number fails at startup", () => {
    const base = GATEWAY;
    expect(
      egressProxyConfigFromEnv({
        ...base,
        EGRESS_BODY_ROOM_OBJECT_STORE_MIB: "1024",
        EGRESS_BODY_ROOM_OTHER_MIB: "64",
      }).bodyRoomMib,
    ).toEqual({ stored: 1024, other: 64 });
    expect(
      egressProxyConfigFromEnv({ ...base, EGRESS_BODY_ROOM_MODEL_MIB: "256" })
        .bodyRoomMib,
    ).toEqual({ called: 256 });
    for (const value of ["0", "-1", "1.5", "lots"]) {
      expect(() =>
        egressProxyConfigFromEnv({
          ...base,
          EGRESS_BODY_ROOM_MODEL_MIB: value,
        }),
      ).toThrow(
        `EGRESS_BODY_ROOM_MODEL_MIB ${value} is not a positive whole number of MiB`,
      );
    }
  });

  test("a malformed port fails at startup", () => {
    expect(() =>
      egressProxyConfigFromEnv({ ...GATEWAY, EGRESS_PROXY_PORT: "70000" }),
    ).toThrow("EGRESS_PROXY_PORT");
  });

  test("the credential routes need the authorizer's address and token together", () => {
    const base = GATEWAY;
    const token = "authorizer-token-for-tests-0123456789";
    expect(
      egressProxyConfigFromEnv({
        ...base,
        EGRESS_AUTHORIZER_URL: "http://api:3100",
        EGRESS_AUTHORIZER_TOKEN: token,
      }).credential,
    ).toEqual({
      authorizerToken: token,
      authorizerUrl: "http://api:3100/",
      port: 3129,
    });
    expect(
      egressProxyConfigFromEnv({
        ...base,
        EGRESS_AUTHORIZER_URL: "http://api:3100",
        EGRESS_AUTHORIZER_TOKEN: token,
        EGRESS_CREDENTIAL_PORT: "4000",
      }).credential?.port,
    ).toBe(4000);
    // A credential list left set reaches neither listener.
    const routed = egressProxyConfigFromEnv({
      ...base,
      EGRESS_AUTHORIZER_URL: "http://api:3100",
      EGRESS_AUTHORIZER_TOKEN: token,
      EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "localstack:4566",
    });
    expect(routed.credential).not.toHaveProperty("allowPrivate");
    expect(routed.allowPrivate).toEqual([{ host: "api", port: 3200 }]);
    expect(routed.removed).toEqual(["EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST"]);
    expect(() =>
      egressProxyConfigFromEnv({
        ...base,
        EGRESS_AUTHORIZER_URL: "http://api:3100",
      }),
    ).toThrow("set together");
    expect(() =>
      egressProxyConfigFromEnv({ ...base, EGRESS_AUTHORIZER_TOKEN: token }),
    ).toThrow("set together");
    expect(() =>
      egressProxyConfigFromEnv({
        ...base,
        EGRESS_AUTHORIZER_URL: "http://api:3100",
        EGRESS_AUTHORIZER_TOKEN: "short",
      }),
    ).toThrow("at least 32");
    expect(() =>
      egressProxyConfigFromEnv({
        ...base,
        EGRESS_AUTHORIZER_URL: "file:///x",
        EGRESS_AUTHORIZER_TOKEN: token,
      }),
    ).toThrow("http or https");
  });

  // Bun prints a cause's own fields, and a URL's TypeError keeps its input,
  // userinfo included.
  test.each([
    ["WORKER_GATEWAY_URL", {}, "WORKER_GATEWAY_URL is not a URL"],
    [
      "EGRESS_AUTHORIZER_URL",
      {
        ...GATEWAY,
        EGRESS_AUTHORIZER_TOKEN: "t".repeat(32),
      },
      "EGRESS_AUTHORIZER_URL is not a URL",
    ],
  ])(
    "a %s that is not a URL is kept out of the error, its cause and its printout",
    (key, base, message) => {
      const secret = `FAKE_SECRET_${randomBytes(8).toString("hex")}`;
      let thrown: unknown;
      try {
        egressProxyConfigFromEnv({
          ...base,
          [key]: `http://operator:${secret}@gateway:99999999`,
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      const error = thrown as Error;
      expect(error.message).toBe(message);
      expect(error.cause).toBeUndefined();
      for (const shown of [String(error), Bun.inspect(error)])
        expect(shown).not.toContain(secret);
    },
  );
});

describe("forward and credential allowlists", () => {
  const routes = {
    EGRESS_AUTHORIZER_URL: "http://api:3100",
    EGRESS_AUTHORIZER_TOKEN: "t".repeat(32),
  };

  // A credential route's upstream is opened by its grant's mark alone; a
  // list left over from an older release, even one naming the gateway or
  // the trace ingest, is set aside and named, not obeyed or refused.
  test("the four lists are read no more: left set, they neither stop the start nor reach a listener, and are named as removed", () => {
    const left = egressProxyConfigFromEnv({
      ...routes,
      WORKER_GATEWAY_URL: "http://fake-git:3000",
      TRACE_INGEST_URL: "http://localstack:4566",
      EGRESS_ALLOWLIST: "api.anthropic.com:443",
      EGRESS_PRIVATE_ALLOWLIST: "fake-git:3000,LocalStack:4566",
      EGRESS_CREDENTIAL_ALLOWLIST: "api.anthropic.com:443",
      EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "fake-git:3000,localstack:4566",
    });
    expect(left.allowPrivate).toEqual([
      { host: "fake-git", port: 3000 },
      { host: "localstack", port: 4566 },
    ]);
    expect(Object.keys(left.credential ?? {}).sort()).toEqual([
      "authorizerToken",
      "authorizerUrl",
      "port",
    ]);
    expect(left.removed).toEqual([
      "EGRESS_ALLOWLIST",
      "EGRESS_PRIVATE_ALLOWLIST",
      "EGRESS_CREDENTIAL_ALLOWLIST",
      "EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST",
    ]);
    // A malformed list is not parsed, so it stops nothing either.
    expect(
      egressProxyConfigFromEnv({
        ...routes,
        ...GATEWAY,
        EGRESS_CREDENTIAL_ALLOWLIST: "not a destination",
      }).removed,
    ).toEqual(["EGRESS_CREDENTIAL_ALLOWLIST"]);
  });

  // The console's packages redirect hosts come on each grant; a list the
  // proxy kept of its own would be one more way out nobody saved.
  test("the packages redirect variable is read no more: it neither stops the start nor reaches the routes, and is named as removed", () => {
    const config = egressProxyConfigFromEnv({
      ...routes,
      ...GATEWAY,
      EGRESS_PACKAGES_REDIRECT_ALLOWLIST: "cdn.example.test:443",
    });
    expect(Object.keys(config.credential ?? {}).sort()).toEqual([
      "authorizerToken",
      "authorizerUrl",
      "port",
    ]);
    expect(config.removed).toEqual(["EGRESS_PACKAGES_REDIRECT_ALLOWLIST"]);
    for (const unset of [{}, { EGRESS_PACKAGES_REDIRECT_ALLOWLIST: " " }]) {
      expect(
        egressProxyConfigFromEnv({
          ...routes,
          ...unset,
          ...GATEWAY,
        }).removed,
      ).toEqual([]);
    }
  });
});
