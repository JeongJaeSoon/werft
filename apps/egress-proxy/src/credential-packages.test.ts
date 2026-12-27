import { afterEach, describe, expect, test } from "bun:test";
import {
  type CredentialProxyServer,
  routeOf,
  startCredentialProxy,
  tokenOf,
} from "./credential.ts";
import { createProxyLogger } from "./logger.ts";

const AUTHORIZER_SECRET = "a".repeat(40);
const PACKAGES_TOKEN = "wek_packages-token-of-the-attempt";

describe("routeOf: packages", () => {
  test("routes reads under a registry name, nothing that writes", () => {
    expect(routeOf("GET", "/packages/npm/left-pad", "")).toEqual({
      purpose: "packages",
      registry: "npm",
      path: "/left-pad",
      search: "",
    });
    expect(routeOf("HEAD", "/packages/go/x/@v/list", "")?.registry).toBe("go");
    // A scoped npm package is one segment with an encoded slash; a registry
    // whose releases wait is asked the path as it is judged, decoded.
    expect(routeOf("GET", "/packages/npm/@types%2fnode", "")?.path).toBe(
      "/@types/node",
    );
    expect(routeOf("GET", "/packages/github-npm/@o%2fpkg", "")?.path).toBe(
      "/@o%2fpkg",
    );
    expect(routeOf("GET", "/packages/npm/a%2F%2Fb", "")).toBeNull();
    expect(
      routeOf("GET", "/packages/rubygems/gems/a%252D1.gem", ""),
    ).toBeNull();
    expect(routeOf("GET", "/packages/npm/", "?write=true")?.search).toBe(
      "?write=true",
    );
    for (const method of ["PUT", "POST", "DELETE", "PATCH"]) {
      expect(routeOf(method, "/packages/npm/left-pad", "")).toBeNull();
    }
    expect(routeOf("GET", "/packages/npm", "")).toBeNull();
    expect(routeOf("GET", "/packages/NPM/left-pad", "")).toBeNull();
    expect(routeOf("GET", "/packages/npm/%2e%2e/admin", "")).toBeNull();
    expect(routeOf("GET", "/packages/npm/a/%2E/b", "")).toBeNull();
    expect(routeOf("GET", "/packages/npm/%E0%A4%A", "")).toBeNull();
    expect(routeOf("GET", "/packages/npm//evil.example/x", "")).toBeNull();
    expect(routeOf("GET", "/packages/npm/a//b", "")).toBeNull();
  });

  test("cuts a path token from the path, and nothing that only looks like one", () => {
    expect(
      routeOf("GET", "/packages/go/_token/wek_a-B_9/golang.org/x/@v/list", ""),
    ).toEqual({
      purpose: "packages",
      registry: "go",
      pathToken: "wek_a-B_9",
      path: "/golang.org/x/@v/list",
      search: "",
    });
    expect(routeOf("GET", "/packages/go/_token/wek_a", "")).toBeNull();
    expect(routeOf("GET", "/packages/go/_token//x", "")).toBeNull();
    expect(routeOf("GET", "/packages/go/_token/a%2Fb/x", "")).toBeNull();
    expect(routeOf("GET", "/packages/go/_token/t/_token/u/x", "")).toBeNull();
    expect(routeOf("PUT", "/packages/go/_token/t/x", "")).toBeNull();
  });
});

describe("tokenOf: packages", () => {
  const h = (init: Record<string, string>) => new Headers(init);
  const basic = (pair: string) =>
    `Basic ${Buffer.from(pair).toString("base64")}`;

  test("takes a bearer, or a Basic password from a URL's userinfo", () => {
    expect(tokenOf(h({ authorization: "Bearer t1" }), "packages")).toBe("t1");
    expect(tokenOf(h({ authorization: basic("werft:t2") }), "packages")).toBe(
      "t2",
    );
    expect(tokenOf(h({ authorization: basic(":t3") }), "packages")).toBe("t3");
    expect(tokenOf(h({ authorization: basic("t4") }), "packages")).toBeNull();
    expect(tokenOf(h({ authorization: basic("u:") }), "packages")).toBeNull();
    expect(tokenOf(h({ "x-api-key": "t5" }), "packages")).toBeNull();
    // Basic stays a packages-only carrier.
    expect(
      tokenOf(h({ authorization: basic("werft:t6") }), "repository"),
    ).toBeNull();
  });
});

type Seen = { url: string; headers: Record<string, string>; method: string };

describe("the packages route", () => {
  const servers: Array<{ stop(force?: boolean): void }> = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.stop(true);
  });

  function upstream(handle: (request: Request) => Response): {
    port: number;
    seen: Seen[];
  } {
    const seen: Seen[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        seen.push({
          url: request.url,
          headers: Object.fromEntries(request.headers),
          method: request.method,
        });
        return handle(request);
      },
    });
    servers.push(server);
    return { port: server.port ?? 0, seen };
  }

  // Grants the packages token for the registry's upstream, with whatever
  // headers a later registry credential would add.
  function authorizer(
    registryUrl: string,
    headers: Array<[string, string]> = [],
    grantMore: Record<string, unknown> = {},
  ): { url: string; asked: Array<Record<string, unknown>> } {
    const asked: Array<Record<string, unknown>> = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (
          request.headers.get("authorization") !== `Bearer ${AUTHORIZER_SECRET}`
        ) {
          return new Response("no", { status: 401 });
        }
        const body = (await request.json()) as Record<string, unknown>;
        asked.push(body);
        return body.token === PACKAGES_TOKEN && body.purpose === "packages"
          ? Response.json({
              session_id: "sess-packages",
              attempt_id: "att-packages",
              upstream: { url: registryUrl, headers },
              ...grantMore,
            })
          : new Response("no", { status: 401 });
      },
    });
    servers.push(server);
    return { url: `http://127.0.0.1:${server.port}`, asked };
  }

  function proxy(
    authorizerUrl: string,
    registryPort: number,
    cdnAddresses: string[] = ["127.0.0.1"],
    more: Partial<
      Pick<
        Parameters<typeof startCredentialProxy>[0],
        "resolve" | "selfAddresses"
      >
    > = {},
  ): { server: CredentialProxyServer; logged: string[] } {
    const logged: string[] = [];
    const server = startCredentialProxy({
      authorizer: { url: authorizerUrl, token: AUTHORIZER_SECRET },
      hostname: "127.0.0.1",
      logger: createProxyLogger("info", (line) => logged.push(line)),
      policy: {
        allow: [],
        allowPrivate: [{ host: "registry.test", port: registryPort }],
      },
      port: 0,
      resolve:
        more.resolve ??
        (async (host) =>
          host === "registry.test"
            ? ["127.0.0.1"]
            : host === "cdn.test"
              ? cdnAddresses
              : []),
      ...(more.selfAddresses === undefined
        ? {}
        : { selfAddresses: more.selfAddresses }),
    });
    servers.push(server);
    return { server, logged };
  }

  test("reads a registry with no credential and logs the session", async () => {
    const registry = upstream(() => Response.json({ name: "left-pad" }));
    const auth = authorizer(`http://registry.test:${registry.port}`);
    const { server, logged } = proxy(auth.url, registry.port);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/packages/npm/left-pad`,
      { headers: { authorization: `Bearer ${PACKAGES_TOKEN}` } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: "left-pad" });
    expect(auth.asked).toEqual([
      {
        token: PACKAGES_TOKEN,
        purpose: "packages",
        registry: "npm",
        path: "/left-pad",
      },
    ]);
    expect(new URL(registry.seen[0]?.url ?? "").pathname).toBe("/left-pad");
    expect(registry.seen[0]?.headers.authorization).toBeUndefined();
    const line = logged
      .map((entry) => JSON.parse(entry))
      .find((entry) => entry.message === "Credential route");
    expect(line).toMatchObject({
      session_id: "sess-packages",
      attempt_id: "att-packages",
      fields: { purpose: "packages", registry: "npm", status: 200 },
    });
  });

  test("takes the token as a Basic password, as Bundler and Go send it", async () => {
    const registry = upstream(() => new Response("v1.0.0\n"));
    const auth = authorizer(`http://registry.test:${registry.port}`);
    const { server } = proxy(auth.url, registry.port);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/packages/go/example.com/m/@v/list`,
      {
        headers: {
          authorization: `Basic ${Buffer.from(`werft:${PACKAGES_TOKEN}`).toString("base64")}`,
        },
      },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("v1.0.0\n");
  });

  test("an encoded answer is refused, not passed on as plain bytes", async () => {
    const registry = upstream(
      () =>
        new Response(new Uint8Array([31, 139, 8, 0]), {
          headers: { "content-encoding": "gzip" },
        }),
    );
    const auth = authorizer(`http://registry.test:${registry.port}`);
    const { server } = proxy(auth.url, registry.port);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/packages/npm/left-pad/-/left-pad-1.3.0.tgz`,
      { headers: { authorization: `Bearer ${PACKAGES_TOKEN}` } },
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe(
      "upstream answered with an encoded body\n",
    );
  });

  test("takes a packages token from the path, as Go needs, and never passes it on", async () => {
    const registry = upstream(() => new Response("not here", { status: 404 }));
    const auth = authorizer(`http://registry.test:${registry.port}`);
    const { server, logged } = proxy(auth.url, registry.port);
    const base = `http://127.0.0.1:${server.port}/packages/go/_token`;
    const read = await fetch(
      `${base}/${PACKAGES_TOKEN}/golang.org/x/text/@v/v0.14.0.mod`,
    );
    expect(read.status).toBe(404);
    const body = await read.text();
    expect(auth.asked).toEqual([
      {
        token: PACKAGES_TOKEN,
        purpose: "packages",
        registry: "go",
        // The token segment is cut before the authorizer sees the path.
        path: "/golang.org/x/text/@v/v0.14.0.mod",
      },
    ]);
    expect(new URL(registry.seen[0]?.url ?? "").pathname).toBe(
      "/golang.org/x/text/@v/v0.14.0.mod",
    );
    // Another purpose's token in the same place is the authorizer's to refuse.
    const other = await fetch(
      `${base}/wpr_provider-token/golang.org/x/@v/list`,
    );
    expect(other.status).toBe(401);
    expect(auth.asked.at(-1)).toMatchObject({
      token: "wpr_provider-token",
      purpose: "packages",
    });
    // A path token beside a header is two carriers, refused before asking.
    const asked = auth.asked.length;
    const both = await fetch(`${base}/${PACKAGES_TOKEN}/golang.org/x/@v/list`, {
      headers: { authorization: `Bearer ${PACKAGES_TOKEN}` },
    });
    expect(both.status).toBe(401);
    expect(auth.asked).toHaveLength(asked);
    expect(registry.seen).toHaveLength(1);
    for (const text of [body, await other.text(), await both.text()]) {
      expect(text).not.toContain(PACKAGES_TOKEN);
      expect(text).not.toContain("provider-token");
    }
    expect(logged.join("\n")).not.toContain(PACKAGES_TOKEN);
    expect(logged.join("\n")).not.toContain("provider-token");
  });

  test("a publish never reaches the authorizer or the registry", async () => {
    const registry = upstream(() => new Response("published"));
    const auth = authorizer(`http://registry.test:${registry.port}`);
    const { server } = proxy(auth.url, registry.port);
    for (const method of ["PUT", "POST", "DELETE"]) {
      const response = await fetch(
        `http://127.0.0.1:${server.port}/packages/npm/left-pad`,
        {
          method,
          headers: { authorization: `Bearer ${PACKAGES_TOKEN}` },
          body: method === "DELETE" ? null : "{}",
        },
      );
      expect(response.status).toBe(404);
    }
    expect(auth.asked).toHaveLength(0);
    expect(registry.seen).toHaveLength(0);
  });

  test("a grant that names no redirect hosts is followed nowhere: the registry gets what the grant added, the host it redirects to nothing", async () => {
    const cdn = upstream(() => new Response("tarball-bytes"));
    const registry = upstream(
      () =>
        new Response(null, {
          status: 302,
          headers: {
            location: `http://cdn.test:${cdn.port}/blobs/left-pad.tgz?sig=1`,
          },
        }),
    );
    const auth = authorizer(`http://registry.test:${registry.port}`, [
      ["authorization", "Bearer registry-credential"],
    ]);
    const { server, logged } = proxy(auth.url, registry.port, [
      "93.184.215.22",
    ]);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/packages/npm/left-pad/-/left-pad-1.3.0.tgz`,
      {
        headers: {
          authorization: `Bearer ${PACKAGES_TOKEN}`,
          accept: "application/octet-stream",
        },
      },
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe(
      "upstream redirected to a host the packages route does not follow\n",
    );
    expect(registry.seen[0]?.headers.authorization).toBe(
      "Bearer registry-credential",
    );
    expect(cdn.seen).toHaveLength(0);
    expect(
      logged
        .map((entry) => JSON.parse(entry))
        .find(
          (entry) =>
            entry.message === "Credential route denied" &&
            entry.fields?.redirect === true,
        ),
    ).toMatchObject({
      session_id: "sess-packages",
      fields: {
        host: "cdn.test",
        port: cdn.port,
        reason: "destination is not allowlisted",
      },
    });
  });

  test("a redirect to a listed host that resolves to metadata is refused and not dialled", async () => {
    const cdn = upstream(() => new Response("should not be read"));
    const registry = upstream(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: `http://cdn.test:${cdn.port}/blobs/x.tgz` },
        }),
    );
    const auth = authorizer(`http://registry.test:${registry.port}`, [], {
      redirect_hosts: [`cdn.test:${cdn.port}`],
    });
    for (const address of ["100.100.100.200", "fd20:ce::254", "fd00:42::42"]) {
      const { server, logged } = proxy(auth.url, registry.port, [address]);
      const response = await fetch(
        `http://127.0.0.1:${server.port}/packages/npm/left-pad/-/left-pad-1.3.0.tgz`,
        { headers: { authorization: `Bearer ${PACKAGES_TOKEN}` } },
      );
      expect(response.status, address).toBe(502);
      expect(response.headers.get("location")).toBeNull();
      // The hop is refused by the policy, for being metadata.
      expect(
        logged
          .map((entry) => JSON.parse(entry))
          .find(
            (entry) =>
              entry.message === "Credential route denied" &&
              entry.fields?.redirect === true,
          )?.fields?.reason,
        address,
      ).toBe(`${address} is metadata`);
    }
    expect(cdn.seen).toHaveLength(0);
  });

  test("a redirect to a host the grant names that resolves to a private address is refused and not dialled", async () => {
    const cdn = upstream(() => new Response("should not be read"));
    const registry = upstream(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: `http://cdn.test:${cdn.port}/blobs/x.tgz` },
        }),
    );
    const auth = authorizer(`http://registry.test:${registry.port}`, [], {
      redirect_hosts: [`cdn.test:${cdn.port}`],
    });
    const { server, logged } = proxy(auth.url, registry.port, ["10.0.0.5"]);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/packages/npm/left-pad/-/left-pad-1.3.0.tgz`,
      { headers: { authorization: `Bearer ${PACKAGES_TOKEN}` } },
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe(
      "upstream redirected to a host the packages route does not follow\n",
    );
    expect(
      logged
        .map((entry) => JSON.parse(entry))
        .find(
          (entry) =>
            entry.message === "Credential route denied" &&
            entry.fields?.redirect === true,
        )?.fields?.reason,
    ).toBe("10.0.0.5 is private, not public");
    expect(cdn.seen).toHaveLength(0);
  });

  test("a redirect to a public host that is this proxy's own address by the time it connects is refused there, not dialled", async () => {
    const registry = upstream(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://cdn.test:8443/blobs/x.tgz" },
        }),
    );
    const auth = authorizer(`http://registry.test:${registry.port}`, [], {
      redirect_hosts: ["cdn.test:8443"],
    });
    let resolved = false;
    let readsAfter = 0;
    const { server, logged } = proxy(auth.url, registry.port, [], {
      resolve: async (host) => {
        if (host !== "cdn.test")
          return host === "registry.test" ? ["127.0.0.1"] : [];
        resolved = true;
        return ["93.184.215.22"];
      },
      // Not its own when the hop is judged; its own by the dial.
      selfAddresses: () => {
        if (resolved) readsAfter += 1;
        return readsAfter > 1 ? ["127.0.0.1", "93.184.215.22"] : ["127.0.0.1"];
      },
    });
    const response = await fetch(
      `http://127.0.0.1:${server.port}/packages/npm/left-pad/-/left-pad-1.3.0.tgz`,
      { headers: { authorization: `Bearer ${PACKAGES_TOKEN}` } },
    );
    expect(response.status).toBe(502);
    expect(
      logged
        .map((entry) => JSON.parse(entry))
        .find(
          (entry) =>
            entry.message === "Credential route denied" &&
            entry.fields?.redirect === true,
        )?.fields?.reason,
    ).toBe("93.184.215.22 is this proxy's own");
  });

  test("a redirect to an unlisted host is refused by the redirect list, says so, and is not dialled", async () => {
    const elsewhere = upstream(() => new Response("should not be read"));
    const registry = upstream(
      () =>
        new Response(null, {
          status: 307,
          headers: { location: `http://cdn.test:${elsewhere.port}/steal` },
        }),
    );
    const auth = authorizer(`http://registry.test:${registry.port}`);
    const { server, logged } = proxy(auth.url, registry.port);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/packages/rubygems/gems/rake-13.0.0.gem`,
      { headers: { authorization: `Bearer ${PACKAGES_TOKEN}` } },
    );
    expect(response.status).toBe(502);
    expect(await response.text()).toBe(
      "upstream redirected to a host the packages route does not follow\n",
    );
    expect(response.headers.get("location")).toBeNull();
    expect(
      logged
        .map((entry) => JSON.parse(entry))
        .find(
          (entry) =>
            entry.message === "Credential route denied" &&
            entry.fields?.redirect === true,
        )?.fields,
    ).toMatchObject({
      host: "cdn.test",
      reason: "destination is not allowlisted",
    });
    expect(elsewhere.seen).toHaveLength(0);
  });

  describe("a grant that names where its redirects go", () => {
    const redirectRefusal = async (
      redirectHosts: unknown,
      to: { host: string; port: number },
    ) => {
      const registry = upstream(
        () =>
          new Response(null, {
            status: 302,
            headers: { location: `https://${to.host}:${to.port}/blobs/x.tgz` },
          }),
      );
      const auth = authorizer(`http://registry.test:${registry.port}`, [], {
        redirect_hosts: redirectHosts,
      });
      const { server, logged } = proxy(auth.url, registry.port, [], {
        resolve: async (host) =>
          host === "registry.test" ? ["127.0.0.1"] : ["93.184.215.22"],
        // Public, but this proxy's own: refused before any dial.
        selfAddresses: () => ["127.0.0.1", "93.184.215.22"],
      });
      const response = await fetch(
        `http://127.0.0.1:${server.port}/packages/npm/left-pad/-/left-pad-1.3.0.tgz`,
        { headers: { authorization: `Bearer ${PACKAGES_TOKEN}` } },
      );
      return {
        status: response.status,
        registryAsked: registry.seen.length,
        reason: logged
          .map((entry) => JSON.parse(entry))
          .find(
            (entry) =>
              entry.message === "Credential route denied" &&
              entry.fields?.redirect === true,
          )?.fields?.reason,
      };
    };

    test("follows to a host it names, under the public rules", async () => {
      expect(
        await redirectRefusal(["cdn.test:8443"], {
          host: "cdn.test",
          port: 8443,
        }),
      ).toEqual({
        status: 502,
        registryAsked: 1,
        reason: "93.184.215.22 is this proxy's own",
      });
    });

    test("follows to no host it leaves out, nor to the same host on another port; an empty list, to none", async () => {
      for (const named of [["other.test:443"], ["cdn.test:443"], []]) {
        expect(
          await redirectRefusal(named, { host: "cdn.test", port: 8443 }),
        ).toEqual({
          status: 502,
          registryAsked: 1,
          reason: "destination is not allowlisted",
        });
      }
    });

    test("a list it cannot read is a grant it cannot keep to", async () => {
      for (const named of [
        "cdn.test:8443",
        ["cdn.test"],
        ["cdn.test:0"],
        [8443],
        Array.from({ length: 257 }, (_, i) => `h${i}.test:443`),
      ]) {
        const { status, registryAsked } = await redirectRefusal(named, {
          host: "cdn.test",
          port: 8443,
        });
        expect([named, status, registryAsked]).toEqual([named, 503, 0]);
      }
    });
  });

  test("a revalidation's 304 reaches the client, and HEAD reads too", async () => {
    const registry = upstream((request) =>
      request.headers.get("if-none-match") === '"v1"'
        ? new Response(null, { status: 304, headers: { etag: '"v1"' } })
        : new Response("rake", { headers: { etag: '"v1"' } }),
    );
    const auth = authorizer(`http://registry.test:${registry.port}`);
    const { server } = proxy(auth.url, registry.port);
    const url = `http://127.0.0.1:${server.port}/packages/rubygems/info/rake`;
    const bearer = `Bearer ${PACKAGES_TOKEN}`;
    const revalidated = await fetch(url, {
      headers: { authorization: bearer, "if-none-match": '"v1"' },
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("etag")).toBe('"v1"');
    const head = await fetch(url, {
      method: "HEAD",
      headers: { authorization: bearer },
    });
    expect(head.status).toBe(200);
    expect(registry.seen.map((seen) => seen.method)).toEqual(["GET", "HEAD"]);
  });

  test("a GitHub registry is asked with its path and query, and gets the granted credential alone", async () => {
    const bot = "fake-bot-credential-for-tests";
    const registry = upstream(
      () => new Response(`index for ${bot}`, { status: 200 }),
    );
    const auth = authorizer(`http://registry.test:${registry.port}`, [
      ["authorization", `Bearer ${bot}`],
    ]);
    const { server } = proxy(auth.url, registry.port);
    const response = await fetch(
      `http://127.0.0.1:${server.port}/packages/github-rubygems/acme/api/v1/dependencies?gems=acme-auth`,
      { headers: { authorization: `Bearer ${PACKAGES_TOKEN}` } },
    );
    expect(auth.asked).toEqual([
      {
        token: PACKAGES_TOKEN,
        purpose: "packages",
        registry: "github-rubygems",
        path: "/acme/api/v1/dependencies?gems=acme-auth",
      },
    ]);
    expect(registry.seen[0]?.headers.authorization).toBe(`Bearer ${bot}`);
    // A body that echoes the bot token never reaches the session.
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("upstream connection failed\n");
  });
});
