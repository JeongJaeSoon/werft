import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import type { PackageHold } from "./package-security/package-hold-report.ts";

const ROUTE_KEY = "r".repeat(40);
const AUTHORIZER_KEY = "authorizer-test-bearer";
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

type Seen = { method: string; path: string; headers: Record<string, string> };

/** The go.mod files read, not only asked for their date. */
const modsRead = (seen: readonly Seen[]) =>
  seen
    .filter(({ method, path }) => method === "GET" && path.endsWith(".mod"))
    .map(({ path }) => path)
    .sort();
type Logged = {
  level: string;
  message: string;
  fields: Record<string, unknown>;
};

describe("the packages route's wait on new releases: RubyGems and Go", () => {
  const servers: Array<{ stop(force?: boolean): void }> = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.stop(true);
  });

  // rack 1.0.0 a month old and 2.0.0 two days old; on Go,
  // example.com/Azure/mod v1.0.0 a month old and v1.1.0 two days old.
  function registry(): { port: number; seen: Seen[] } {
    const seen: Seen[] = [];
    const [month, twoDays, today] = [ago(30), ago(2), ago(0)];
    // As proxy.golang.org answers: a `.info` tells the commit's time and has
    // no date of its own, and a version's other files the day it got them.
    const info = (version: string) =>
      Response.json({ Version: version, Time: ago(900).toISOString() });
    const dated = (at: Date | undefined) =>
      new Response(null, {
        headers: at === undefined ? {} : { "last-modified": at.toUTCString() },
      });
    // Go modules whose highest version's go.mod retracts v1.0.0, read or not.
    const retracting = "module example.com/m\n\nretract v1.0.0 // broken\n";
    const young: Array<[string, Date?]> = [
      ["v0.9.0", month],
      ["v1.0.0", month],
      ["v1.0.1", twoDays],
    ];
    // go's latest is v1.1.1 (a release beside an older release candidate, or
    // beside a +incompatible major with no go.mod); its go.mod retracts v1.1.0.
    const latestRetracts = (version: string) =>
      new Response(
        version === "v1.1.1"
          ? "module example.com/m\n\nretract v1.1.0\n"
          : "module example.com/m\n",
      );
    const hotfix = (above: string): Array<[string, Date?]> => [
      ["v1.1.0", month],
      ["v1.1.1", twoDays],
      [above, month],
    ];
    const modules: Record<
      string,
      {
        /** Each version and when the mirror got it, for one it can tell of. */
        list: Array<[string, Date?]>;
        mod: (version: string) => Response | Promise<Response>;
      }
    > = {
      candidate: { list: hotfix("v1.2.0-rc.1"), mod: latestRetracts },
      incompatible: {
        list: hotfix("v2.0.0+incompatible"),
        mod: latestRetracts,
      },
      // Both sources held back: the release's go.mod reads, the candidate's fails.
      partial: {
        list: [
          ["v1.0.0", month],
          ["v1.1.0", month],
          ["v1.1.1", twoDays],
          ["v1.2.0-rc.1", twoDays],
        ],
        mod: (version) =>
          version === "v1.1.1"
            ? latestRetracts(version)
            : new Response("no", { status: 500 }),
      },
      // Past go's own 16 MiB bound on a go.mod, or labelled with a coding the
      // proxy asked not to get (here over readable bytes): unread.
      huge: {
        list: young,
        mod: () =>
          new Response(`${retracting}${"/".repeat(16 * 1024 * 1024)}\n`),
      },
      gzipped: {
        list: young,
        mod: () =>
          new Response(retracting, {
            headers: { "content-encoding": "gzip" },
          }),
      },
      // Every version left is retracted: go then asks @latest, still held.
      emptied: {
        list: [
          ["v1.0.0", month],
          ["v1.0.1", twoDays],
        ],
        mod: () => new Response(retracting),
      },
      retract: { list: young, mod: () => new Response(retracting) },
      old: {
        list: [
          ["v1.0.0", month],
          ["v1.1.0", month],
        ],
        mod: () => new Response(retracting),
      },
      failing: { list: young, mod: () => new Response("no", { status: 500 }) },
      garbled: {
        list: young,
        mod: () => new Response("module example.com/m\nretract [v1.0.0\n"),
      },
      stalled: { list: young, mod: () => new Promise<Response>(() => {}) },
      undated: {
        list: [["v1.0.0", month], ["v1.1.0"]],
        mod: () => new Response("module example.com/m\n"),
      },
    };
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      // A stalled answer stays stalled: only the proxy's own deadline ends it.
      idleTimeout: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        const { method } = request;
        seen.push({
          method,
          path,
          headers: Object.fromEntries(request.headers),
        });
        const file = {
          headers: { "last-modified": today.toUTCString() },
        };
        const [, name = "", latest, version = "", ext] =
          /^\/example\.com\/([a-z]+)\/mod\/(?:(@latest)|@v\/(?:list|(.+)\.(info|mod)))$/.exec(
            path,
          ) ?? [];
        const module = modules[name];
        if (module !== undefined) {
          const last = module.list.at(-1);
          if (latest !== undefined && last !== undefined) return info(last[0]);
          const listed = module.list.find(([v]) => v === version);
          if (ext === "mod" && method === "HEAD") return dated(listed?.[1]);
          if (ext === "mod") return module.mod(version);
          if (listed !== undefined) return info(version);
          return new Response(module.list.map(([v]) => `${v}\n`).join(""));
        }
        switch (path) {
          case "/info/rack":
            return new Response(
              `---\n1.0.0 |checksum:aa,created_at:${month.toISOString()}\n2.0.0 |checksum:bb,created_at:${twoDays.toISOString()}\n`,
              {
                headers: {
                  etag: '"upstream"',
                  "repr-digest": 'sha-256="upstream"',
                  "accept-ranges": "bytes",
                },
              },
            );
          case "/example.com/!azure/mod/@v/list":
            return new Response("v1.0.0\nv1.1.0\n");
          case "/example.com/!azure/mod/@v/v1.0.0.info":
            return info("v1.0.0");
          case "/example.com/!azure/mod/@v/v1.1.0.info":
          case "/example.com/!azure/mod/@latest":
            return info("v1.1.0");
          case "/example.com/!azure/mod/@v/v1.0.0.mod":
            return dated(month);
          case "/example.com/!azure/mod/@v/v1.1.0.mod":
            return new Response("module example.com/Azure/mod\n", {
              headers: { "last-modified": twoDays.toUTCString() },
            });
          default:
            return new Response("file", file);
        }
      },
    });
    servers.push(server);
    return { port: server.port ?? 0, seen };
  }

  function authorizer(registryUrl: string): string {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (
          request.headers.get("authorization") !== `Bearer ${AUTHORIZER_KEY}`
        ) {
          return new Response("no", { status: 401 });
        }
        const body = (await request.json()) as Record<string, unknown>;
        return body.token === ROUTE_KEY && body.purpose === "packages"
          ? Response.json({
              session_id: "sess-age",
              attempt_id: "att-age",
              upstream: { url: registryUrl, headers: [] },
              min_release_age_days: 7,
            })
          : new Response("no", { status: 401 });
      },
    });
    servers.push(server);
    return `http://127.0.0.1:${server.port}`;
  }

  function proxy(
    registryPort: number,
    goRetractionsTimeoutMs?: number,
  ): {
    get: (path: string, headers?: Record<string, string>) => Promise<Response>;
    logged: Logged[];
    held: PackageHold[];
  } {
    const logged: Logged[] = [];
    const held: PackageHold[] = [];
    const server = startCredentialProxy({
      authorizer: {
        url: authorizer(`http://registry.test:${registryPort}`),
        token: AUTHORIZER_KEY,
      },
      ...(goRetractionsTimeoutMs === undefined
        ? {}
        : { goRetractionsTimeoutMs }),
      hostname: "127.0.0.1",
      logger: createProxyLogger("info", (line) =>
        logged.push(JSON.parse(line)),
      ),
      policy: {
        allow: [],
        allowPrivate: [{ host: "registry.test", port: registryPort }],
      },
      port: 0,
      resolve: async (host) => (host === "registry.test" ? ["127.0.0.1"] : []),
      reportPackageHold: (hold) => held.push(hold),
    });
    servers.push(server);
    return {
      get: (path, headers = {}) =>
        fetch(`http://127.0.0.1:${server.port}/packages${path}`, {
          headers: { authorization: `Bearer ${ROUTE_KEY}`, ...headers },
        }),
      logged,
      held,
    };
  }

  const holdOf = (registry: string, name: string, version: string) => ({
    token: ROUTE_KEY,
    attemptId: "att-age",
    registry,
    package: name,
    version,
    publishedAt: expect.any(String),
    minReleaseAgeDays: 7,
  });

  test("a RubyGems /info leaves out a young line, asked whole, with the digest Bundler checks", async () => {
    const gems = registry();
    const { get, logged } = proxy(gems.port);
    const response = await get("/rubygems/info/rack", {
      range: "bytes=40-",
      "if-none-match": '"upstream"',
    });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toStartWith("---\n1.0.0 |checksum:aa,created_at:");
    expect(body).not.toContain("2.0.0");
    const digest = `sha-256="${createHash("sha256").update(body).digest("base64")}"`;
    expect(response.headers.get("repr-digest")).toBe(digest);
    expect(response.headers.get("digest")).toBe(digest);
    expect(response.headers.get("etag")).toMatch(/^"werft-/);
    expect(response.headers.get("accept-ranges")).toBeNull();
    expect(gems.seen[0]?.headers.range).toBeUndefined();
    expect(gems.seen[0]?.headers["if-none-match"]).toBeUndefined();
    expect(
      logged.find(
        (line) => line.message === "Credential route releases withheld",
      )?.fields,
    ).toMatchObject({
      registry: "rubygems",
      package: "rack",
      versions: ["2.0.0"],
    });
  });

  test("a .gem of a young release is refused with its reason, its time read from /info", async () => {
    const gems = registry();
    const { get, held } = proxy(gems.port);
    const response = await get("/rubygems/gems/rack-2.0.0.gem");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain(
      "this installation uses a release once it is 7 days old",
    );
    expect(held).toEqual([holdOf("rubygems", "rack", "2.0.0")]);
    expect(gems.seen.map((seen) => seen.path)).toEqual([
      "/gems/rack-2.0.0.gem",
      "/info/rack",
    ]);
    const old = await get("/rubygems/downloads/rack-1.0.0.gem");
    expect(old.status).toBe(200);
    expect(await old.text()).toBe("file");
  });

  test("a Go list leaves out a version the mirror got lately, whatever time its commit has", async () => {
    const go = registry();
    const { get } = proxy(go.port);
    const response = await get("/go/example.com/!azure/mod/@v/list");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("v1.0.0\n");
    expect(
      go.seen.map(({ method, path }) => `${method} ${path}`).sort(),
    ).toEqual([
      "GET /example.com/!azure/mod/@v/list",
      "GET /example.com/!azure/mod/@v/v1.1.0.mod",
      "HEAD /example.com/!azure/mod/@v/v1.0.0.mod",
      "HEAD /example.com/!azure/mod/@v/v1.1.0.mod",
    ]);
  });

  test("a Go version the mirror gives no date of waits: left out of the list, and refused by name", async () => {
    const { get, held } = proxy(registry().port);
    const list = await get("/go/example.com/undated/mod/@v/list");
    expect(await list.text()).toBe("v1.0.0\n");
    for (const path of ["@latest", "@v/v1.1.0.info", "@v/v1.1.0.mod"]) {
      const response = await get(`/go/example.com/undated/mod/${path}`);
      expect(response.status).toBe(502);
      expect(await response.text()).toContain(
        "example.com/undated/mod@v1.1.0: it could not check it, because when it was published could not be confirmed.",
      );
    }
    expect(held).toHaveLength(3);
    expect(held[0]).toMatchObject({ version: "v1.1.0", publishedAt: null });
  });

  test("a Go list leaves out what its held-back highest version retracts, read from that version's go.mod", async () => {
    const go = registry();
    const { get, logged } = proxy(go.port);
    const response = await get("/go/example.com/retract/mod/@v/list");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("v0.9.0\n");
    expect(modsRead(go.seen)).toEqual([
      "/example.com/retract/mod/@v/v1.0.1.mod",
    ]);
    expect(
      logged.find(
        (line) =>
          line.message === "Credential route retracted versions withheld",
      )?.fields,
    ).toMatchObject({
      registry: "go",
      package: "example.com/retract/mod",
      version: "v1.0.1",
      versions: ["v1.0.0"],
    });
  });

  test("a Go list whose highest version is not held back reads no go.mod", async () => {
    const go = registry();
    const { get } = proxy(go.port);
    const response = await get("/go/example.com/old/mod/@v/list");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("v1.0.0\nv1.1.0\n");
    expect(modsRead(go.seen)).toEqual([]);
  });

  test("a Go list reads the retractions of go's latest, the highest release, when an older release candidate tops it", async () => {
    const go = registry();
    const { get } = proxy(go.port);
    const response = await get("/go/example.com/candidate/mod/@v/list");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("v1.2.0-rc.1\n");
    expect(modsRead(go.seen)).toEqual([
      "/example.com/candidate/mod/@v/v1.1.1.mod",
    ]);
  });

  test("a Go list reads the retractions of the highest module-aware release when a +incompatible major tops it", async () => {
    const go = registry();
    const { get } = proxy(go.port);
    const response = await get("/go/example.com/incompatible/mod/@v/list");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("v2.0.0+incompatible\n");
    expect(modsRead(go.seen)).toEqual([
      "/example.com/incompatible/mod/@v/v1.1.1.mod",
    ]);
  });

  test("a Go list with one go.mod unread still leaves out what the go.mod it read retracts, and warns of the other", async () => {
    const go = registry();
    const { get, logged } = proxy(go.port);
    const response = await get("/go/example.com/partial/mod/@v/list");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("v1.0.0\n");
    expect(modsRead(go.seen)).toEqual([
      "/example.com/partial/mod/@v/v1.1.1.mod",
      "/example.com/partial/mod/@v/v1.2.0-rc.1.mod",
    ]);
    expect(
      logged
        .filter(
          (line) => line.message === "Credential route Go retractions unread",
        )
        .map((line) => [line.level, line.fields.version]),
    ).toEqual([["warn", "v1.2.0-rc.1"]]);
  });

  test("a Go list its retractions empty sends go to @latest, refused while held with the day it is taken and how to name an older version", async () => {
    const go = registry();
    const { get } = proxy(go.port);
    const list = await get("/go/example.com/emptied/mod/@v/list");
    expect(list.status).toBe(200);
    expect(await list.text()).toBe("");
    const latest = await get("/go/example.com/emptied/mod/@latest");
    expect(latest.status).toBe(403);
    const text = await latest.text();
    expect(text).toContain("example.com/emptied/mod v1.0.1 out: ");
    expect(text).toMatch(
      /can be installed from \d{4}-\d\d-\d\dT[^ ]+\. A version that has waited is still taken when named, as in go get example\.com\/emptied\/mod@<version>\."/,
    );
  });

  test("a Go list whose held-back go.mod fails, is garbled, stalls, is past 16 MiB or says it is compressed is answered with only the young versions out, and a warning", async () => {
    const go = registry();
    const { get, logged } = proxy(go.port, 200);
    for (const name of ["failing", "garbled", "stalled", "huge", "gzipped"]) {
      const response = await get(`/go/example.com/${name}/mod/@v/list`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("v0.9.0\nv1.0.0\n");
    }
    expect(
      logged
        .filter(
          (line) => line.message === "Credential route Go retractions unread",
        )
        .map((line) => [line.level, line.fields.package, line.fields.version]),
    ).toEqual([
      ["warn", "example.com/failing/mod", "v1.0.1"],
      ["warn", "example.com/garbled/mod", "v1.0.1"],
      ["warn", "example.com/stalled/mod", "v1.0.1"],
      ["warn", "example.com/huge/mod", "v1.0.1"],
      ["warn", "example.com/gzipped/mod", "v1.0.1"],
    ]);
  });

  test("a Go .info or @latest of a young release is refused in plain text Go prints; an old one is relayed", async () => {
    const go = registry();
    const { get, held } = proxy(go.port);
    // Only @latest, which go asks when a list is empty, says how to go on.
    const refusal = String.raw`example\.com/Azure/mod v1\.1\.0 out: it was published on \d{4}-\d\d-\d\dT[^ ]+, and this installation uses a release once it is 7 days old\. It can be installed from \d{4}-\d\d-\d\dT[^ ]+\.`;
    const how =
      " A version that has waited is still taken when named, as in go get example\\.com/Azure/mod@<version>\\.";
    for (const [path, note] of [
      ["@v/v1.1.0.info", ""],
      ["@latest", how],
    ]) {
      const response = await get(`/go/example.com/!azure/mod/${path}`);
      expect(response.status).toBe(403);
      expect(response.headers.get("content-type")).toStartWith("text/plain");
      expect(await response.text()).toMatch(
        new RegExp(`${refusal}${note}","next":"retry_later",.*\\n$`),
      );
    }
    expect(held).toEqual([
      holdOf("go", "example.com/Azure/mod", "v1.1.0"),
      holdOf("go", "example.com/Azure/mod", "v1.1.0"),
    ]);
    const old = await get("/go/example.com/!azure/mod/@v/v1.0.0.info");
    expect(old.status).toBe(200);
    expect(((await old.json()) as { Version: string }).Version).toBe("v1.0.0");
  });

  test("a Go .zip or .mod of a young release is refused; an old one passes", async () => {
    const go = registry();
    const { get, held } = proxy(go.port);
    for (const ext of ["zip", "mod"]) {
      const response = await get(`/go/example.com/!azure/mod/@v/v1.1.0.${ext}`);
      expect(response.status).toBe(403);
      await response.body?.cancel();
    }
    expect(held).toHaveLength(2);
    // The second was not looked up: the first one's time was kept.
    expect(go.seen.filter(({ method }) => method === "HEAD")).toHaveLength(1);
    const old = await get("/go/example.com/!azure/mod/@v/v1.0.0.zip");
    expect(old.status).toBe(200);
    expect(await old.text()).toBe("file");
  });

  test("an encoded spelling of a young release's path is refused as the plain one, and the registry is asked the plain path", async () => {
    const reg = registry();
    const { get, held } = proxy(reg.port);
    for (const path of [
      "/rubygems/gems/rack%2D2.0.0.gem",
      "/rubygems/gems/rack%2d2.0.0.gem",
      "/rubygems/gems/r%61ck-2.0.0.gem",
      "/rubygems/gems/rack-2.0.0%2Egem",
      "/go/example.com/!azure/mod/%40v/v1.1.0.zip",
      "/go/example.com/!azure/mod/@v/v1.1.0%2Ezip",
      "/go/example.com/!azure/mod/@v/v1.1.0%2einfo",
      "/go/example.com/!azure/mod/%40v/v1.1.0.mod",
      "/go/example.com/!azure/mod/%40latest",
    ]) {
      const response = await get(path);
      const text = await response.text();
      expect({
        path,
        status: response.status,
        published: text.includes("was published"),
      }).toEqual({ path, status: 403, published: true });
    }
    expect(held).toHaveLength(9);
    const list = await get("/go/example.com/!azure/mod/%40v/list");
    expect(await list.text()).toBe("v1.0.0\n");
    const info = await get("/rubygems/info/r%61ck");
    expect(await info.text()).not.toContain("2.0.0");
    expect(reg.seen.filter((seen) => seen.path.includes("%"))).toEqual([]);
  });

  test("a path encoded twice, or one that decodes to more than a path, is refused before the registry is asked", async () => {
    const reg = registry();
    const { get } = proxy(reg.port);
    for (const path of [
      "/rubygems/gems/rack%252D2.0.0.gem",
      "/go/example.com/!azure/mod/%2540v/v1.1.0.zip",
      "/rubygems/gems/rack-2.0.0.gem%3Fx=1",
      "/go/example.com/!azure/mod/@v/v1.1.0.zip%23x",
    ]) {
      const response = await get(path);
      await response.body?.cancel();
      expect({ path, status: response.status }).toEqual({ path, status: 404 });
    }
    expect(reg.seen).toEqual([]);
  });

  test("a package file or listing path the wait cannot read is refused, not relayed", async () => {
    const reg = registry();
    const { get, logged } = proxy(reg.port);
    for (const path of [
      "/rubygems/info/rack/",
      "/go/example.com/!azure/mod/@v/list/",
      "/go/example.com/!azure/mod/@latest/",
    ]) {
      const response = await get(path);
      expect({
        path,
        status: response.status,
        text: await response.text(),
      }).toEqual({
        path,
        status: 403,
        text: expect.stringContaining(
          "which version this path reads cannot be told",
        ),
      });
    }
    expect(reg.seen).toEqual([]);
    expect(
      logged.filter(
        (line) => line.message === "Credential route package path not judged",
      ),
    ).toHaveLength(3);
  });

  test("the go checksum database is not filtered", async () => {
    const go = registry();
    const { get } = proxy(go.port);
    const response = await get("/gosum/lookup/example.com/!azure/mod@v1.1.0");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("file");
  });
});
