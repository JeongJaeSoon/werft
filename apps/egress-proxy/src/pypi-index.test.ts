import { afterEach, describe, expect, test } from "bun:test";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import type { PackageHold } from "./package-hold-report.ts";
import {
  filesThroughRoute,
  pypiFileOf,
  withholdYoungFiles,
} from "./pypi-index.ts";

const FILE = "packages/ab/cd/demo-1.0.tar.gz#sha256=00ff";
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

// PEP 691's JSON index, with PEP 700's upload times.
const fileEntry = (filename: string, at?: Date) => ({
  filename,
  url: `https://files.pythonhosted.org/packages/ab/cd/${filename}`,
  hashes: { sha256: "00ff" },
  ...(at === undefined ? {} : { "upload-time": at.toISOString() }),
});

describe("pypiFileOf", () => {
  test("reads a wheel's and an sdist's project and version, the project named as PEP 503 names it", () => {
    expect(pypiFileOf("Demo_Pkg-1.0-py3-none-any.whl")).toEqual({
      name: "demo-pkg",
      version: "1.0",
    });
    expect(
      pypiFileOf("demo_pkg-2!1.0.0rc1.post2.dev3+local.1-1-cp312-abi3-any.whl"),
    ).toEqual({ name: "demo-pkg", version: "2!1.0.0rc1.post2.dev3+local.1" });
    expect(pypiFileOf("zope.interface-6.0.tar.gz")).toEqual({
      name: "zope-interface",
      version: "6.0",
    });
    expect(pypiFileOf("my-dashed-pkg-1.0.zip")).toEqual({
      name: "my-dashed-pkg",
      version: "1.0",
    });
    expect(pypiFileOf("demo-1.0-py3-none-any.whl.metadata")).toEqual({
      name: "demo",
      version: "1.0",
    });
  });

  test("a name that holds no version reads as nothing", () => {
    for (const filename of [
      "demo-latest.tar.gz",
      "demo-1.0.exe",
      "demo-1.0.egg",
      "demo.tar.gz",
      "demo-1.0-py3-none.whl",
      "demo-x1.0-py3-none-any.whl",
    ]) {
      expect({ filename, file: pypiFileOf(filename) }).toEqual({
        filename,
        file: null,
      });
    }
  });
});

describe("withholdYoungFiles", () => {
  const cutoff = ago(7).getTime();
  const index = (files: unknown[]) =>
    JSON.stringify({ meta: { "api-version": "1.1" }, name: "demo", files });

  test("leaves out every file of a version whose newest file is young, and keeps the versions' times", () => {
    const [month, twoDays] = [ago(30), ago(2)];
    const out = withholdYoungFiles(
      index([
        fileEntry("demo-1.0.tar.gz", month),
        fileEntry("demo-1.0-py3-none-any.whl", month),
        // An old release's file added two days ago makes the release young.
        fileEntry("demo-2.0.tar.gz", month),
        fileEntry("demo-2.0-py3-none-any.whl", twoDays),
      ]),
      cutoff,
    );
    expect(
      (
        JSON.parse(out?.text ?? "{}") as { files: Array<{ filename: string }> }
      ).files.map((file) => file.filename),
    ).toEqual(["demo-1.0.tar.gz", "demo-1.0-py3-none-any.whl"]);
    expect(out?.held).toEqual(["2.0"]);
    expect(out?.times).toEqual(
      new Map([
        [
          "demo",
          new Map([
            ["1.0", month.getTime()],
            ["2.0", twoDays.getTime()],
          ]),
        ],
      ]),
    );
  });

  test("a version with a file of no upload time, and a file whose name holds no version, are left out with no time", () => {
    const month = ago(30);
    const out = withholdYoungFiles(
      index([
        fileEntry("demo-1.0.tar.gz", month),
        fileEntry("demo-3.0.tar.gz", month),
        fileEntry("demo-3.0-py3-none-any.whl"),
        { ...fileEntry("demo-4.0.tar.gz"), "upload-time": "yesterday" },
        fileEntry("demo-latest.tar.gz", month),
        { url: "https://files.pythonhosted.org/x" },
      ]),
      cutoff,
    );
    expect(
      (
        JSON.parse(out?.text ?? "{}") as { files: Array<{ filename: string }> }
      ).files.map((file) => file.filename),
    ).toEqual(["demo-1.0.tar.gz"]);
    expect(out?.held).toEqual([]);
    expect(out?.times).toEqual(
      new Map([["demo", new Map([["1.0", month.getTime()]])]]),
    );
  });

  test("a release an hour younger than the cutoff is held, one an hour older or exactly at it is kept", () => {
    const hour = 3_600_000;
    const at = (offset: number) => new Date(cutoff + offset);
    const out = withholdYoungFiles(
      index([
        fileEntry("demo-1.0.tar.gz", at(-hour)),
        fileEntry("demo-2.0.tar.gz", at(0)),
        fileEntry("demo-3.0.tar.gz", at(hour)),
      ]),
      cutoff,
    );
    expect(
      (
        JSON.parse(out?.text ?? "{}") as { files: Array<{ filename: string }> }
      ).files.map((file) => file.filename),
    ).toEqual(["demo-1.0.tar.gz", "demo-2.0.tar.gz"]);
    expect(out?.held).toEqual(["3.0"]);
  });

  test("a body that is no JSON index reads as nothing", () => {
    for (const body of ["<html></html>", "null", "[]", '{"files":{}}']) {
      expect(withholdYoungFiles(body, cutoff)).toBeNull();
    }
  });
});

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
    file: (request: Request) => Response = () => new Response("tarball bytes"),
  ) {
    const pypi = upstream(index);
    const files = upstream(file);
    const logged: Array<{ message: string; fields: Record<string, unknown> }> =
      [];
    const held: PackageHold[] = [];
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
      logger: createProxyLogger("info", (line) =>
        logged.push(JSON.parse(line)),
      ),
      reportPackageHold: (hold) => held.push(hold),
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
    return { pypi, files, base, headers, logged, held };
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

  const JSON_INDEX = "application/vnd.pypi.simple.v1+json";

  // demo 1.0 a month old; 2.0's sdist a month old and its wheel two days;
  // 3.0's wheel names no upload time. Every file was last modified today but
  // 0.9's, a month ago, which the index does not list.
  function waiting() {
    const [month, twoDays] = [ago(30), ago(2)];
    const index = {
      meta: { "api-version": "1.1" },
      name: "demo",
      versions: ["1.0", "2.0", "3.0"],
      files: [
        fileEntry("demo-1.0.tar.gz", month),
        fileEntry("demo-1.0-py3-none-any.whl", month),
        fileEntry("demo-2.0.tar.gz", month),
        fileEntry("demo-2.0-py3-none-any.whl", twoDays),
        fileEntry("demo-3.0.tar.gz", month),
        fileEntry("demo-3.0-py3-none-any.whl"),
      ],
    };
    return start(
      (request) =>
        request.headers.get("accept")?.includes(JSON_INDEX)
          ? new Response(JSON.stringify(index), {
              headers: { "content-type": JSON_INDEX, etag: '"upstream"' },
            })
          : new Response(
              `<a href="https://files.pythonhosted.org/${FILE}">demo</a>`,
              { headers: { "content-type": "text/html" } },
            ),
      { min_release_age_days: 7 },
      (request) =>
        new Response("tarball bytes", {
          headers: {
            "last-modified": (request.url.includes("demo-0.9")
              ? month
              : ago(0)
            ).toUTCString(),
          },
        }),
    );
  }

  const holdOf = (version: string) => ({
    token: workerToken,
    attemptId: "att-pypi",
    registry: "pypi",
    package: "demo",
    version,
    publishedAt: expect.any(String),
    minReleaseAgeDays: 7,
  });

  test("a JSON index leaves out every file of a young release and of one with no upload time, asked whole", async () => {
    const { pypi, base, headers, logged } = waiting();
    const response = await fetch(`${base}/packages/pypi/simple/demo/`, {
      headers: {
        ...headers,
        accept: JSON_INDEX,
        range: "bytes=40-",
        "if-none-match": '"upstream"',
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toMatch(/^"werft-/);
    const index = (await response.json()) as {
      versions: string[];
      files: Array<{ filename: string; url: string }>;
    };
    expect(index.files.map((file) => [file.filename, file.url])).toEqual([
      [
        "demo-1.0.tar.gz",
        "/packages/pypi-files/packages/ab/cd/demo-1.0.tar.gz",
      ],
      [
        "demo-1.0-py3-none-any.whl",
        "/packages/pypi-files/packages/ab/cd/demo-1.0-py3-none-any.whl",
      ],
    ]);
    expect(index.versions).toEqual(["1.0", "2.0", "3.0"]);
    expect(pypi.seen[0]?.headers.range).toBeUndefined();
    expect(pypi.seen[0]?.headers["if-none-match"]).toBeUndefined();
    expect(
      logged.find(
        (line) => line.message === "Credential route releases withheld",
      )?.fields,
    ).toMatchObject({
      package: "demo",
      min_release_age_days: 7,
      withheld: 1,
      versions: ["2.0"],
    });
  });

  test("a file of a young release is refused with its reason, its time read from the index; an old release's file is relayed", async () => {
    const { files, base, headers, held } = waiting();
    const index = await fetch(`${base}/packages/pypi/simple/demo/`, {
      headers: { ...headers, accept: JSON_INDEX },
    });
    await index.body?.cancel();
    const filesAt = `${base}/packages/pypi-files/packages/ab/cd`;
    const young = await fetch(`${filesAt}/demo-2.0.tar.gz`, { headers });
    expect(young.status).toBe(403);
    const reason = await young.text();
    expect(reason).toContain("demo@2.0 was published ");
    expect(reason).toContain(
      "this installation takes a release once it is 7 days old",
    );
    expect(held).toEqual([holdOf("2.0")]);
    const old = await fetch(`${filesAt}/demo-1.0-py3-none-any.whl`, {
      headers,
    });
    expect(old.status).toBe(200);
    expect(await old.text()).toBe("tarball bytes");
    expect(files.seen.map((seen) => new URL(seen.url).pathname)).toEqual([
      "/packages/ab/cd/demo-2.0.tar.gz",
      "/packages/ab/cd/demo-1.0-py3-none-any.whl",
    ]);
  });

  test("a file whose release time is unknown is refused: before its index is read, with a file of no upload time, or with no version in its name", async () => {
    const { files, base, headers, held, logged } = waiting();
    const get = async (name: string) => {
      const response = await fetch(
        `${base}/packages/pypi-files/packages/ab/cd/${name}`,
        { headers },
      );
      return { name, status: response.status, text: await response.text() };
    };
    expect(await get("demo-1.0.tar.gz")).toEqual({
      name: "demo-1.0.tar.gz",
      status: 403,
      text: expect.stringContaining(
        "the release age of demo@1.0 could not be confirmed",
      ),
    });
    const index = await fetch(`${base}/packages/pypi/simple/demo/`, {
      headers: { ...headers, accept: JSON_INDEX },
    });
    await index.body?.cancel();
    expect(await get("demo-3.0.tar.gz")).toEqual({
      name: "demo-3.0.tar.gz",
      status: 403,
      text: expect.stringContaining(
        "the release age of demo@3.0 could not be confirmed",
      ),
    });
    expect(await get("demo-latest.tar.gz")).toEqual({
      name: "demo-latest.tar.gz",
      status: 403,
      text: "the packages route cannot tell this path's release age\n",
    });
    expect(held).toEqual([]);
    expect(files.seen.map((seen) => new URL(seen.url).pathname)).toEqual([
      "/packages/ab/cd/demo-1.0.tar.gz",
      "/packages/ab/cd/demo-3.0.tar.gz",
    ]);
    expect(
      logged.filter(
        (line) => line.message === "Credential route release age unknown",
      ),
    ).toHaveLength(2);
  });

  test("a file last modified before the wait passes without its index", async () => {
    const { pypi, base, headers } = waiting();
    const response = await fetch(
      `${base}/packages/pypi-files/packages/ab/cd/demo-0.9.tar.gz`,
      { headers },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("tarball bytes");
    expect(pypi.seen).toEqual([]);
  });

  test("PyPI's HTML index and its JSON API are refused while releases wait: neither names a file's upload time", async () => {
    const { pypi, base, headers, logged } = waiting();
    const html = await fetch(`${base}/packages/pypi/simple/demo/`, {
      headers: { ...headers, accept: "text/html" },
    });
    expect(html.status).toBe(403);
    const text = await html.text();
    expect(text).toContain(`Accept: ${JSON_INDEX}`);
    expect(text).not.toContain("files.pythonhosted.org");
    const api = await fetch(`${base}/packages/pypi/pypi/demo/json`, {
      headers,
    });
    expect(api.status).toBe(403);
    await api.body?.cancel();
    expect(pypi.seen.map((seen) => new URL(seen.url).pathname)).toEqual([
      "/simple/demo/",
    ]);
    expect(
      logged.filter(
        (line) => line.message === "Credential route package path not judged",
      ),
    ).toHaveLength(2);
  });
});
