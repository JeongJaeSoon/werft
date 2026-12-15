import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { egressProxyConfigFromEnv } from "./config.ts";

describe("egressProxyConfigFromEnv", () => {
  test("reads both lists and the listen address", () => {
    expect(
      egressProxyConfigFromEnv({
        EGRESS_ALLOWLIST: "api.anthropic.com:443,github.com:443",
        EGRESS_PRIVATE_ALLOWLIST: "host.docker.internal:3000",
        EGRESS_PROXY_HOST: "127.0.0.1",
        EGRESS_PROXY_PORT: "8080",
        LOG_LEVEL: "warn",
      }),
    ).toEqual({
      allow: [
        { host: "api.anthropic.com", port: 443 },
        { host: "github.com", port: 443 },
      ],
      allowPrivate: [{ host: "host.docker.internal", port: 3000 }],
      bodyRoomMib: {},
      credential: null,
      gateway: null,
      hostname: "127.0.0.1",
      logLevel: "warn",
      port: 8080,
      removed: [],
    });
  });

  test("the worker gateway is read as the host and port a worker's request names", () => {
    const base = { EGRESS_PRIVATE_ALLOWLIST: "api:3200" };
    const gatewayOf = (value: string) =>
      egressProxyConfigFromEnv({ ...base, WORKER_GATEWAY_URL: value }).gateway;
    expect(gatewayOf("http://api:3200")).toEqual({ host: "api", port: 3200 });
    expect(gatewayOf("http://API.internal.:3200/")).toEqual({
      host: "api.internal",
      port: 3200,
    });
    expect(gatewayOf("http://gateway.example")).toEqual({
      host: "gateway.example",
      port: 80,
    });
    expect(gatewayOf("http://[::1]:3200")).toEqual({ host: "::1", port: 3200 });
    // Unset or empty there is none, and none for a tunnelled gateway.
    expect(egressProxyConfigFromEnv(base).gateway).toBeNull();
    expect(gatewayOf("")).toBeNull();
    expect(gatewayOf("https://api:3200")).toBeNull();
    expect(() => gatewayOf("not a url")).toThrow(
      "WORKER_GATEWAY_URL is not a URL",
    );
    // A bare host:port reads as a scheme, and names no gateway.
    expect(() => gatewayOf("api:3200")).toThrow(
      "WORKER_GATEWAY_URL must be http or https",
    );
  });

  test("defaults the port, address and level", () => {
    expect(
      egressProxyConfigFromEnv({ EGRESS_ALLOWLIST: "api.anthropic.com:443" }),
    ).toMatchObject({ hostname: "0.0.0.0", logLevel: "info", port: 3128 });
  });

  test("a level that names none fails at startup instead of logging at info", () => {
    expect(() =>
      egressProxyConfigFromEnv({
        EGRESS_ALLOWLIST: "api.anthropic.com:443",
        LOG_LEVEL: "verbose",
      }),
    ).toThrow('LOG_LEVEL must be one of debug|info|warn|error, got "verbose"');
  });

  test("the body room variables set only the rooms they name, and a value that is no positive whole number fails at startup", () => {
    const base = { EGRESS_ALLOWLIST: "a.test:443" };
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

  test("an empty policy is a misconfiguration, not a lockdown", () => {
    expect(() => egressProxyConfigFromEnv({})).toThrow("at least one");
  });

  test("a malformed entry or port fails at startup", () => {
    expect(() =>
      egressProxyConfigFromEnv({ EGRESS_ALLOWLIST: "api.anthropic.com" }),
    ).toThrow("EGRESS_ALLOWLIST");
    expect(() =>
      egressProxyConfigFromEnv({
        EGRESS_ALLOWLIST: "a.test:443",
        EGRESS_PROXY_PORT: "70000",
      }),
    ).toThrow("EGRESS_PROXY_PORT");
  });

  test("the credential routes need the authorizer's address and token together", () => {
    const base = { EGRESS_ALLOWLIST: "a.test:443" };
    const token = "authorizer-token-for-tests-0123456789";
    expect(
      egressProxyConfigFromEnv({
        ...base,
        EGRESS_AUTHORIZER_URL: "http://api:3100",
        EGRESS_AUTHORIZER_TOKEN: token,
      }).credential,
    ).toEqual({
      allow: [],
      allowPrivate: [],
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
    // The object store is reached by the credential routes only.
    const routed = egressProxyConfigFromEnv({
      ...base,
      EGRESS_AUTHORIZER_URL: "http://api:3100",
      EGRESS_AUTHORIZER_TOKEN: token,
      EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "localstack:4566",
    });
    expect(routed.credential?.allowPrivate).toEqual([
      { host: "localstack", port: 4566 },
    ]);
    expect(routed.allowPrivate).toEqual([]);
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
    [
      "WORKER_GATEWAY_URL",
      { EGRESS_PRIVATE_ALLOWLIST: "api:3200" },
      "WORKER_GATEWAY_URL is not a URL",
    ],
    [
      "EGRESS_AUTHORIZER_URL",
      {
        EGRESS_ALLOWLIST: "a.test:443",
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

  // An installation upgraded with its old allowlists kept them on the
  // forward proxy, where a worker reaches them without the route.
  test("refuse to start when a credential route's upstream is also forwarded", () => {
    expect(() =>
      egressProxyConfigFromEnv({
        ...routes,
        EGRESS_ALLOWLIST: "api.anthropic.com:443",
        EGRESS_PRIVATE_ALLOWLIST: "api:3000,fake-git:3000,LocalStack:4566",
        EGRESS_CREDENTIAL_ALLOWLIST: "api.anthropic.com:443",
        EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "fake-git:3000,localstack:4566",
      }),
    ).toThrow(
      "api.anthropic.com:443, fake-git:3000, localstack:4566 must be on EGRESS_CREDENTIAL_(PRIVATE_)ALLOWLIST alone",
    );
    const split = egressProxyConfigFromEnv({
      ...routes,
      EGRESS_PRIVATE_ALLOWLIST: "api:3000",
      EGRESS_CREDENTIAL_ALLOWLIST: "api.anthropic.com:443",
      EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: "fake-git:3000,localstack:4566",
    });
    expect(split.allowPrivate).toEqual([{ host: "api", port: 3000 }]);
    // Without the routes there is nothing to go round.
    expect(
      egressProxyConfigFromEnv({ EGRESS_PRIVATE_ALLOWLIST: "fake-git:3000" })
        .allowPrivate,
    ).toEqual([{ host: "fake-git", port: 3000 }]);
  });

  // The console's packages redirect hosts come on each grant; a list the
  // proxy kept of its own would be one more way out nobody saved.
  test("the packages redirect variable is read no more: it neither stops the start nor reaches the routes, and is named as removed", () => {
    const config = egressProxyConfigFromEnv({
      ...routes,
      EGRESS_ALLOWLIST: "cdn.example.test:443",
      EGRESS_PACKAGES_REDIRECT_ALLOWLIST: "cdn.example.test:443",
    });
    expect(Object.keys(config.credential ?? {}).sort()).toEqual([
      "allow",
      "allowPrivate",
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
          EGRESS_ALLOWLIST: "a.test:443",
        }).removed,
      ).toEqual([]);
    }
  });
});
