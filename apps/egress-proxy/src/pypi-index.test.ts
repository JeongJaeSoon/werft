import { afterEach, describe, expect, test } from "bun:test";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import { filesThroughRoute } from "./pypi-index.ts";

const FILE = "packages/ab/cd/demo-1.0.tar.gz#sha256=00ff";

describe("filesThroughRoute", () => {
  test("points PyPI's file links, in HTML and JSON, at the packages route", () => {
    expect(
      filesThroughRoute(
        `<a href="https://files.pythonhosted.org/${FILE}">demo</a>` +
          `<a HREF='https://FILES.pythonhosted.org/${FILE}'>demo</a>`,
      ),
    ).toBe(
      `<a href="/packages/pypi-files/${FILE}">demo</a>` +
        `<a HREF='/packages/pypi-files/${FILE}'>demo</a>`,
    );
    expect(
      filesThroughRoute(
        `{"files":[{"url": "https://files.pythonhosted.org/${FILE}"}]}`,
      ),
    ).toBe(`{"files":[{"url": "/packages/pypi-files/${FILE}"}]}`);
  });

  test("leaves every other host's address as it is", () => {
    const others = [
      `<a href="https://files.pythonhosted.org.evil.example/${FILE}">x</a>`,
      `<a href="https://evil.example/?next=https://files.pythonhosted.org/${FILE}">x</a>`,
      `<a href="https://evil.example/https://files.pythonhosted.org/${FILE}">x</a>`,
      `<a href="http://files.pythonhosted.org/${FILE}">x</a>`,
      `<a href="https://user@files.pythonhosted.org/${FILE}">x</a>`,
      `{"url": "https://mirror.example/files.pythonhosted.org/${FILE}"}`,
      `{"home": "https://files.pythonhosted.org/${FILE}"}`,
    ];
    for (const other of others) expect(filesThroughRoute(other)).toBe(other);
  });

  test("the index's userinfo goes with a file link only to the proxy's own host", () => {
    // pip resolves a link against the index URL and sends the index's
    // credential to a link on the same host and port alone.
    const index =
      "http://werft:wpk_worker@127.0.0.1:8090/packages/pypi/simple/demo/";
    const page = filesThroughRoute(
      `<a href="https://files.pythonhosted.org/${FILE}">a</a>` +
        `<a href="https://evil.example/${FILE}">b</a>` +
        `<a href="https://files.pythonhosted.org.evil.example/${FILE}">c</a>`,
    );
    expect(page).not.toContain("wpk_worker");
    const links = [...page.matchAll(/href="([^"]+)"/g)].map(
      (match) => new URL(match[1] ?? "", index),
    );
    const own = links.filter((link) => link.host === "127.0.0.1:8090");
    expect(own.map((link) => link.pathname)).toEqual([
      "/packages/pypi-files/packages/ab/cd/demo-1.0.tar.gz",
    ]);
    for (const link of links) {
      if (link.host !== "127.0.0.1:8090") expect(link.password).toBe("");
    }
  });
});

type Seen = { url: string; headers: Record<string, string> };

describe("the packages route: PyPI", () => {
  const servers: Array<{ stop(force?: boolean): void }> = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.stop(true);
  });
  const workerToken = "wpk_pypi_worker";
  const authorizerToken = "authorizer-pypi";

  function upstream(handle: (request: Request) => Response) {
    const seen: Seen[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        seen.push({
          url: request.url,
          headers: Object.fromEntries(request.headers),
        });
        return handle(request);
      },
    });
    servers.push(server);
    return { port: server.port ?? 0, seen };
  }

  function start(
    index: (request: Request) => Response,
    grantMore: Record<string, unknown> = {},
  ) {
    const pypi = upstream(index);
    const files = upstream(() => new Response("tarball bytes"));
    const auth = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (
          request.headers.get("authorization") !== `Bearer ${authorizerToken}`
        )
          return new Response("no", { status: 401 });
        const body = (await request.json()) as Record<string, unknown>;
        if (body.token !== workerToken)
          return new Response("no", { status: 401 });
        const url =
          body.registry === "pypi"
            ? `http://pypi.test:${pypi.port}`
            : `http://files.test:${files.port}`;
        return Response.json({
          session_id: "sess-pypi",
          attempt_id: "att-pypi",
          upstream: { url, headers: [] },
          ...grantMore,
        });
      },
    });
    servers.push(auth);
    const server = startCredentialProxy({
      authorizer: {
        url: `http://127.0.0.1:${auth.port}`,
        token: authorizerToken,
      },
      hostname: "127.0.0.1",
      logger: createProxyLogger("error", () => {}),
      policy: {
        allow: [],
        allowPrivate: [
          { host: "pypi.test", port: pypi.port },
          { host: "files.test", port: files.port },
        ],
      },
      packagesRedirect: { allow: [], allowPrivate: [] },
      port: 0,
      resolve: async (host) =>
        host === "pypi.test" || host === "files.test" ? ["127.0.0.1"] : [],
    });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;
    const headers = {
      authorization: `Basic ${Buffer.from(`werft:${workerToken}`).toString("base64")}`,
    };
    return { pypi, files, base, headers };
  }

  test("an index's file links go through the route, and the file is read there without the worker's credential", async () => {
    const { pypi, files, base, headers } = start(
      () =>
        new Response(
          `<a href="https://files.pythonhosted.org/${FILE}">demo</a>` +
            `<a href="https://evil.example/${FILE}">other</a>`,
          { headers: { "content-type": "text/html", etag: '"upstream"' } },
        ),
    );
    const indexUrl = `${base}/packages/pypi/simple/demo/`;
    const index = await fetch(indexUrl, { headers });
    expect(index.status).toBe(200);
    const page = await index.text();
    expect(page).toBe(
      `<a href="/packages/pypi-files/${FILE}">demo</a>` +
        `<a href="https://evil.example/${FILE}">other</a>`,
    );
    const etag = index.headers.get("etag") ?? "";
    expect(etag).toStartWith('"werft-');
    const again = await fetch(indexUrl, {
      headers: { ...headers, "if-none-match": etag },
    });
    expect(again.status).toBe(304);

    const link = new URL(/href="([^"]+)"/.exec(page)?.[1] ?? "", indexUrl);
    const file = await fetch(link, { headers });
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("tarball bytes");
    expect(new URL(files.seen[0]?.url ?? "").pathname).toBe(
      "/packages/ab/cd/demo-1.0.tar.gz",
    );
    for (const seen of [...pypi.seen, ...files.seen]) {
      expect(seen.headers.authorization).toBeUndefined();
      expect(JSON.stringify(seen)).not.toContain(workerToken);
    }
  });

  test("a part of an index is refused, never relayed with PyPI's own links", async () => {
    const { base, headers } = start(
      () =>
        new Response(`<a href="https://files.pythonhosted.org/${FILE}">`, {
          status: 206,
          headers: { "content-range": "bytes 0-40/900" },
        }),
    );
    const response = await fetch(`${base}/packages/pypi/simple/demo/`, {
      headers: { ...headers, range: "bytes=0-40" },
    });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("files.pythonhosted.org");
  });

  test("an agent whose releases wait reads neither PyPI's index nor its files", async () => {
    const { pypi, files, base, headers } = start(() => new Response("index"), {
      min_release_age_days: 7,
    });
    for (const path of [
      "/packages/pypi/simple/demo/",
      "/packages/pypi/pypi/demo/json",
      "/packages/pypi-files/packages/ab/cd/demo-1.0.tar.gz",
    ]) {
      const response = await fetch(`${base}${path}`, { headers });
      expect(response.status).toBe(403);
    }
    expect(pypi.seen).toEqual([]);
    expect(files.seen).toEqual([]);
  });
});
