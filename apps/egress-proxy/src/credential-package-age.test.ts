import { afterEach, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { parseGrant, startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import { MAX_PACKUMENT_BYTES } from "./package-security/package-age.ts";
import type { PackageHold } from "./package-security/package-hold-report.ts";

const PROXY_BEARER = "p".repeat(40);
const SESSION_KEY = "wek_age-test";
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

type Seen = { path: string; headers: Record<string, string> };

describe("the packages route's wait on new releases", () => {
  const servers: Array<{ stop(force?: boolean): void }> = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.stop(true);
  });

  // A registry with one package: 1.0.0 a month old, 2.0.0 two days old.
  function registry(
    options: { tarballDate?: Date; document?: number; tarballs?: boolean } = {},
  ): {
    port: number;
    seen: Seen[];
  } {
    const seen: Seen[] = [];
    const [month, twoDays, today] = [ago(30), ago(2), ago(0)];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        seen.push({ path, headers: Object.fromEntries(request.headers) });
        if (path === "/left-pad" || path === "/left-pad/") {
          if (options.document !== undefined) {
            return new Response("gone", { status: options.document });
          }
          return Response.json(
            {
              name: "left-pad",
              "dist-tags": { latest: "2.0.0" },
              versions: options.tarballs
                ? {
                    "0.9.0": {
                      dist: {
                        integrity: "sha512-mirror",
                        tarball:
                          "https://mirror.example.test/left-pad-0.9.0.tgz",
                      },
                    },
                    "1.0.0": {
                      dist: {
                        integrity: "sha512-one",
                        tarball:
                          "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
                      },
                    },
                    "2.0.0": { dist: { integrity: "sha512-two" } },
                  }
                : {
                    "1.0.0": { dist: { integrity: "sha512-one" } },
                    "2.0.0": { dist: { integrity: "sha512-two" } },
                  },
              time: {
                ...(options.tarballs ? { "0.9.0": month.toISOString() } : {}),
                "1.0.0": month.toISOString(),
                "2.0.0": twoDays.toISOString(),
              },
            },
            { headers: { etag: '"upstream"', "cache-control": "max-age=300" } },
          );
        }
        const asked = /^\/left-pad\/([^/-][^/]*)\/?$/.exec(path)?.[1];
        if (asked !== undefined) {
          return Response.json(
            { name: "left-pad", version: asked === "latest" ? "2.0.0" : asked },
            { headers: { "last-modified": today.toUTCString() } },
          );
        }
        return new Response("tarball", {
          headers: {
            "last-modified": (options.tarballDate ?? today).toUTCString(),
          },
        });
      },
    });
    servers.push(server);
    return { port: server.port ?? 0, seen };
  }

  function authorizer(registryUrl: string, days: number | null): string {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (request.headers.get("authorization") !== `Bearer ${PROXY_BEARER}`) {
          return new Response("no", { status: 401 });
        }
        const body = (await request.json()) as Record<string, unknown>;
        return body.token === SESSION_KEY && body.purpose === "packages"
          ? Response.json({
              session_id: "sess-age",
              attempt_id: "att-age",
              upstream: { url: registryUrl, headers: [] },
              ...(days === null ? {} : { min_release_age_days: days }),
            })
          : new Response("no", { status: 401 });
      },
    });
    servers.push(server);
    return `http://127.0.0.1:${server.port}`;
  }

  function proxy(
    registryPort: number,
    days: number | null = 7,
  ): {
    get: (
      path: string,
      headers?: Record<string, string>,
      init?: RequestInit,
    ) => Promise<Response>;
    logged: string[];
    held: PackageHold[];
    /** What the agent was told: by whose token, the code and what it names. */
    kept: string[][];
  } {
    const kept: string[][] = [];
    const logged: string[] = [];
    const held: PackageHold[] = [];
    const server = startCredentialProxy({
      authorizer: {
        url: authorizer(`http://registry.test:${registryPort}`, days),
        token: PROXY_BEARER,
      },
      hostname: "127.0.0.1",
      logger: createProxyLogger("info", (line) => logged.push(line)),
      policy: {
        allow: [],
        allowPrivate: [{ host: "registry.test", port: registryPort }],
      },
      port: 0,
      resolve: async (host) => (host === "registry.test" ? ["127.0.0.1"] : []),
      reportPackageHold: (hold) => held.push(hold),
      tellAgent: async (token, told) => {
        for (const { error, names } of told) {
          kept.push([token, error.code, ...names]);
        }
      },
    });
    servers.push(server);
    return {
      kept,
      get: (path, headers = {}, init = {}) =>
        fetch(`http://127.0.0.1:${server.port}/packages/npm${path}`, {
          ...init,
          headers: { authorization: `Bearer ${SESSION_KEY}`, ...headers },
        }),
      logged,
      held,
    };
  }

  const messages = (logged: string[]) =>
    logged.map(
      (line) =>
        JSON.parse(line) as {
          message: string;
          fields: Record<string, unknown>;
        },
    );

  test("a package document leaves out a young release, asked whole and never revalidated", async () => {
    const npm = registry();
    const { get, logged } = proxy(npm.port);
    const response = await get("/left-pad", {
      accept:
        "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8",
      "if-none-match": '"upstream"',
    });
    expect(response.status).toBe(200);
    const doc = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(doc.versions as object)).toEqual(["1.0.0"]);
    expect(Object.keys(doc.time as object)).toEqual(["1.0.0"]);
    expect(doc["dist-tags"]).toEqual({ latest: "1.0.0" });
    expect(response.headers.get("etag")).toMatch(/^"werft-/);
    expect(npm.seen[0]?.headers.accept).toBe("application/json");
    expect(npm.seen[0]?.headers["if-none-match"]).toBeUndefined();
    expect(
      messages(logged).find(
        (line) => line.message === "Credential route releases withheld",
      ),
    ).toMatchObject({
      session_id: "sess-age",
      fields: {
        package: "left-pad",
        min_release_age_days: 7,
        withheld: 1,
        versions: ["2.0.0"],
      },
    });
  });

  test("a package document asked with a trailing slash leaves out a young release too", async () => {
    const npm = registry();
    const { get, kept } = proxy(npm.port);
    const response = await get("/left-pad/");
    expect(response.status).toBe(200);
    // The client only says there is no such version.
    expect(kept).toEqual([
      [SESSION_KEY, "release_too_new", "left-pad", "2.0.0"],
    ]);
    const doc = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(doc.versions as object)).toEqual(["1.0.0"]);
    expect(doc["dist-tags"]).toEqual({ latest: "1.0.0" });
  });

  test("a version document of a young release, asked by version or by tag, is refused with its reason; an old one passes", async () => {
    const npm = registry();
    const { get, held, kept } = proxy(npm.port);
    for (const path of ["/left-pad/2.0.0", "/left-pad/latest"]) {
      kept.length = 0;
      const response = await get(path);
      expect(response.status).toBe(403);
      const { error } = (await response.json()) as { error: string };
      expect(error).toContain("left-pad 2.0.0 out: it was published on ");
      expect(kept).toEqual([[SESSION_KEY, "release_too_new", "left-pad"]]);
    }
    expect(held.map((hold) => hold.version)).toEqual(["2.0.0", "2.0.0"]);
    const old = await get("/left-pad/1.0.0");
    expect(old.status).toBe(200);
    expect(await old.json()).toEqual({ name: "left-pad", version: "1.0.0" });
    // The release times came from the package document, asked once.
    expect(npm.seen.filter((seen) => seen.path === "/left-pad")).toHaveLength(
      1,
    );
  });

  test("an encoded spelling of a young release's tarball or version document is refused as the plain one", async () => {
    const npm = registry();
    const { get } = proxy(npm.port);
    for (const path of [
      "/left-pad/-/left%2Dpad-2.0.0.tgz",
      "/left-pad/-/left-pad-2.0.0%2Etgz",
      "/left%2dpad/2.0.0",
      "/left-pad/2.0.0/",
    ]) {
      const response = await get(path);
      const { error } = (await response.json()) as { error: string };
      expect({ path, status: response.status }).toEqual({ path, status: 403 });
      expect(error).toContain("left-pad 2.0.0 out: it was published on ");
    }
    const twice = await get("/left-pad/-/left%252Dpad-2.0.0.tgz");
    await twice.body?.cancel();
    expect(twice.status).toBe(404);
    expect(npm.seen.filter((seen) => seen.path.includes("%"))).toEqual([]);
  });

  test("a tarball path in another case or with a parameter is refused, never relayed", async () => {
    const npm = registry();
    const { get } = proxy(npm.port);
    for (const path of [
      "/left-pad/-/left-pad-2.0.0.TGZ",
      "/left-pad/-/left-pad-2.0.0.tgz;",
      "/left-pad/-/left-pad-2.0.0.tgz;x=1",
    ]) {
      const response = await get(path);
      await response.body?.cancel();
      expect({ path, status: response.status }).toEqual({ path, status: 403 });
    }
    expect(npm.seen.filter((seen) => seen.path.includes(";"))).toEqual([]);
  });

  test("a revalidation with the filtered document's validator is answered 304", async () => {
    const npm = registry();
    const { get } = proxy(npm.port);
    const first = await get("/left-pad");
    const etag = first.headers.get("etag") ?? "";
    await first.body?.cancel();
    const again = await get("/left-pad", { "if-none-match": etag });
    expect(again.status).toBe(304);
    expect(again.headers.get("etag")).toBe(etag);
  });

  test("a download of a young release is refused with its reason and reported", async () => {
    const npm = registry();
    const { get, held, logged } = proxy(npm.port);
    const response = await get("/left-pad/-/left-pad-2.0.0.tgz");
    expect(response.status).toBe(403);
    const { error } = (await response.json()) as { error: string };
    expect(error).toContain("left-pad 2.0.0 out: it was published on ");
    expect(error).toContain(
      "this installation uses a release once it is 7 days old",
    );
    expect(held).toEqual([
      {
        token: SESSION_KEY,
        attemptId: "att-age",
        registry: "npm",
        package: "left-pad",
        version: "2.0.0",
        publishedAt: expect.any(String),
        minReleaseAgeDays: 7,
      },
    ]);
    expect(
      messages(logged).find(
        (line) => line.message === "Credential route release held",
      )?.fields,
    ).toMatchObject({
      package: "left-pad",
      version: "2.0.0",
      min_release_age_days: 7,
    });
    // The document asked for the release time came from the same registry.
    expect(npm.seen.map((seen) => seen.path)).toEqual([
      "/left-pad/-/left-pad-2.0.0.tgz",
      "/left-pad",
    ]);
  });

  test("a download whose file date is past the wait passes without asking the document", async () => {
    const npm = registry({ tarballDate: ago(30) });
    const { get, held } = proxy(npm.port);
    const response = await get("/left-pad/-/left-pad-1.0.0.tgz");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("tarball");
    expect(npm.seen.map((seen) => seen.path)).toEqual([
      "/left-pad/-/left-pad-1.0.0.tgz",
    ]);
    expect(held).toEqual([]);
  });

  test("an old release with a fresh file date passes once its document says so, and is remembered", async () => {
    const npm = registry();
    const { get } = proxy(npm.port);
    for (let i = 0; i < 2; i++) {
      const response = await get("/left-pad/-/left-pad-1.0.0.tgz");
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    expect(npm.seen.filter((seen) => seen.path === "/left-pad")).toHaveLength(
      1,
    );
  });

  test("a download whose release age cannot be told is refused, and reported once the registry was asked and gave none", async () => {
    for (const [options, version, reported] of [
      [{ document: 404 }, "1.0.0", []],
      [{}, "0.8.0", [{ version: "0.8.0", publishedAt: null }]],
    ] as const) {
      const { get, held } = proxy(registry(options).port);
      const response = await get(`/left-pad/-/left-pad-${version}.tgz`);
      expect(response.status).toBe(502);
      expect(await response.text()).toContain("could not be confirmed");
      expect(held).toMatchObject([...reported]);
      expect(held).toHaveLength(reported.length);
    }
  });

  describe("a package document not read to its end is not handed on, and the log tells why", () => {
    const reasonsIn = (logged: string[]) =>
      messages(logged)
        .filter(
          ({ message }) =>
            message === "Credential route package document unusable",
        )
        .map(({ fields }) => fields.reason);
    /** Answers every request with `bytes` of a body said to be `length` long. */
    async function answering(
      bytes: number,
      length: number,
      then: (socket: Socket) => void,
    ): Promise<number> {
      const server = createServer((request, response) => {
        response.writeHead(200, {
          "content-length": length,
          "content-type": "application/json",
        });
        response.write(Buffer.alloc(bytes, " "), () => then(request.socket));
      });
      servers.push({
        stop: () => {
          server.closeAllConnections();
          server.close();
        },
      });
      await once(server.listen(0, "127.0.0.1"), "listening");
      return (server.address() as AddressInfo).port;
    }

    test("one that is too large is refused for good, one that broke off is to be asked for again", async () => {
      const large = MAX_PACKUMENT_BYTES + 1;
      for (const [port, reason, code] of [
        [
          await answering(large, large, () => {}),
          "too_large",
          "package_not_checkable",
        ],
        [
          await answering(10, 1_000, (socket) => socket.destroy()),
          "cut_off",
          "package_not_checked",
        ],
      ] as const) {
        const { get, kept, logged } = proxy(port);
        const response = await get("/left-pad");
        expect(response.status).toBe(502);
        await response.body?.cancel();
        expect(kept).toEqual([[SESSION_KEY, code, "left-pad"]]);
        expect(reasonsIn(logged)).toEqual([reason]);
      }
    });

    test("one whose client left before its end is told to no agent", async () => {
      let left = new AbortController();
      let stay = 25;
      const port = await answering(10, 1_000, () => {
        setTimeout(() => left.abort(), stay);
      });
      const { get, kept, logged } = proxy(port);
      // Nothing outside the proxy shows that it reads the document by now. One
      // left before that is logged as another failure: the next stays longer.
      const early = () =>
        messages(logged).filter(
          ({ message }) => message === "Credential route upstream failed",
        ).length;
      for (let tried = 1; reasonsIn(logged).length === 0; tried += 1) {
        left = new AbortController();
        await expect(
          get("/npm", {}, { signal: left.signal }),
        ).rejects.toMatchObject({ name: "AbortError" });
        while (reasonsIn(logged).length === 0 && early() < tried) {
          await Bun.sleep(5);
        }
        stay *= 2;
      }
      await Bun.sleep(50);
      expect(reasonsIn(logged)).toEqual(["client_left"]);
      expect(kept).toEqual([]);
    });
  });

  const BUN = { "user-agent": "Bun/1.3.14" };
  const NPM = { "user-agent": "npm/11.6.2 node/v24.11.1 linux x64" };
  const distOf = (doc: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(doc.versions as Record<string, { dist: unknown }>).map(
        ([version, entry]) => [version, entry.dist],
      ),
    );

  test("Bun gets the document without the public registry's tarball addresses; npm gets them as written", async () => {
    const npm = registry({ tarballs: true });
    const { get } = proxy(npm.port);
    const bun = await get("/left-pad", BUN);
    expect(bun.headers.get("vary")?.toLowerCase()).toContain("user-agent");
    expect(distOf((await bun.json()) as Record<string, unknown>)).toEqual({
      "0.9.0": {
        integrity: "sha512-mirror",
        tarball: "https://mirror.example.test/left-pad-0.9.0.tgz",
      },
      "1.0.0": { integrity: "sha512-one" },
    });
    const npmDoc = (await (await get("/left-pad", NPM)).json()) as Record<
      string,
      unknown
    >;
    expect(distOf(npmDoc)["1.0.0"]).toEqual({
      integrity: "sha512-one",
      tarball: "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
    });
  });

  test("with the wait off Bun's document still has no public tarball address, and npm's is relayed as it answers", async () => {
    const npm = registry({ tarballs: true });
    const { get } = proxy(npm.port, null);
    const bun = (await (await get("/left-pad", BUN)).json()) as Record<
      string,
      unknown
    >;
    expect(distOf(bun)["1.0.0"]).toEqual({ integrity: "sha512-one" });
    expect(Object.keys(bun.versions as object)).toEqual([
      "0.9.0",
      "1.0.0",
      "2.0.0",
    ]);
    const relayed = await get("/left-pad", NPM);
    expect(relayed.headers.get("etag")).toBe('"upstream"');
  });

  test("the download Bun asks for once the address is gone still waits out a young release", async () => {
    const npm = registry({ tarballs: true });
    const { get, held } = proxy(npm.port);
    await get("/left-pad", BUN);
    const refused = await get("/left-pad/-/left-pad-2.0.0.tgz", BUN);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toContain(
      "left-pad 2.0.0 out: it was published",
    );
    expect(held.map((hold) => hold.version)).toEqual(["2.0.0"]);
  });

  test("a grant without the wait relays the registry as it answers", async () => {
    const npm = registry();
    const { get } = proxy(npm.port, null);
    const doc = (await (
      await get("/left-pad", { accept: "application/vnd.npm.install-v1+json" })
    ).json()) as Record<string, unknown>;
    expect(Object.keys(doc.versions as object)).toEqual(["1.0.0", "2.0.0"]);
    expect(npm.seen[0]?.headers.accept).toBe(
      "application/vnd.npm.install-v1+json",
    );
    expect((await get("/left-pad/-/left-pad-2.0.0.tgz")).status).toBe(200);
  });
});

describe("parseGrant: min_release_age_days", () => {
  const grant = {
    session_id: "s",
    attempt_id: "a",
    upstream: { url: "https://registry.npmjs.org", headers: [] },
  };

  test("is kept as a whole number of days", () => {
    expect(
      parseGrant({ ...grant, min_release_age_days: 7 })?.minReleaseAgeDays,
    ).toBe(7);
    expect(parseGrant(grant)?.minReleaseAgeDays).toBeUndefined();
  });

  test("a value it cannot keep to refuses the grant", () => {
    for (const days of [0, -1, 1.5, "7", null]) {
      expect(parseGrant({ ...grant, min_release_age_days: days })).toBeNull();
    }
  });
});
