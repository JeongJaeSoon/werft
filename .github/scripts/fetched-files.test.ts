import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import {
  asked,
  askOf,
  COMMANDS,
  type FetchedFile,
  type FetchedFileList,
  NO_LIST,
  type Plan,
  packFetchedFiles,
  readSeen,
  runsOnInstall,
  type Seen,
  settled,
  sha256At,
  unpackFetchedFiles,
  versionsToTry,
  WAIT_MS,
} from "./fetched-files.ts";
import { saidOf } from "./fetched-files-install.ts";
import { answer, listen, type Note } from "./fetched-files-proxy.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const hashOf = (text: string, kind = "sha256") =>
  createHash(kind).update(text).digest("hex");
const NOW = Date.parse("2027-01-20T00:00:00Z");
const DAY = 86_400_000;
const URL_ = "https://cdn.example.com/engine/1.0.0/engine.zip";
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const line = (more: Partial<FetchedFile> = {}): FetchedFile => ({
  sha256: hashOf("engine"),
  bytes: 6,
  at: ago(WAIT_MS),
  state: "waiting",
  since: ago(WAIT_MS),
  vouched: false,
  from: ["engine@1.0.0"],
  ...more,
});
const list = (files: FetchedFileList["files"] = {}): FetchedFileList => ({
  ...NO_LIST,
  files,
});
const plan = (more: Partial<Plan> = {}): Plan => {
  const asks = [
    { name: "engine", downloads: true, versions: ["1.1.0", "1.0.0"] },
  ];
  return {
    installs: { "linux-x64": asks, "linux-arm64": asks },
    again: [],
    ...more,
  };
};
const seen = (
  content: string,
  more: Partial<Seen["files"][number]> = {},
): Seen => ({
  platform: "linux-x64",
  installs: [{ from: "engine@1.0.0", ok: true }],
  files: [
    {
      url: URL_,
      sha256: hashOf(content),
      bytes: content.length,
      from: "engine@1.0.0",
      ...more,
    },
  ],
});
const settle = (
  held: FetchedFileList,
  found: {
    seen?: Seen[];
    again?: string;
    malicious?: string[];
  },
) =>
  settled(held, {
    plan: plan({
      again:
        found.again === undefined
          ? []
          : [{ url: URL_, sha256: hashOf(found.again) }],
    }),
    seen: found.seen ?? [],
    advisories: {
      malicious: (_, name, version) =>
        found.malicious?.includes(`${name}@${version}`)
          ? { id: "MAL-1", everyVersion: false }
          : null,
    },
    now: NOW,
  });

describe("a file an install downloaded", () => {
  test("waits with its hash, its size and where it came from", () => {
    const { list: next, failed } = settle(NO_LIST, { seen: [seen("engine")] });
    expect(next.files[URL_]).toEqual(line({ at: ago(0), since: ago(0) }));
    expect(next.tried).toEqual({ "engine@1.0.0": { "linux-x64": 0 } });
    expect(failed).toEqual([]);
  });

  test("is listed when the same bytes come again a week later", () => {
    const { list: next } = settle(list({ [URL_]: line() }), {
      again: "engine",
    });
    expect(next.files[URL_]).toEqual(line({ state: "listed", since: ago(0) }));
  });

  test("is not listed before the week is over", () => {
    const held = list({ [URL_]: line({ at: ago(WAIT_MS - 1) }) });
    expect(settle(held, { again: "engine" }).list).toBe(held);
  });

  test("is not listed when other bytes come a week later, and that is told once", () => {
    const first = settle(list({ [URL_]: line() }), { again: "other" });
    expect(first.list.files[URL_]).toEqual(
      line({ state: "changed", since: ago(0) }),
    );
    expect(first.failed).toHaveLength(1);
    const second = settle(first.list, {
      again: "engine",
      seen: [seen("other")],
    });
    expect(second.list.files[URL_]).toEqual(first.list.files[URL_]);
    expect(second.failed).toEqual([]);
  });

  test("keeps the hash it was listed with when other bytes come, and that is told", () => {
    const held = list({ [URL_]: line({ state: "listed" }) });
    const { list: next, failed } = settle(held, { seen: [seen("other")] });
    expect(next.files).toEqual(held.files);
    expect(failed).toHaveLength(1);
  });

  test("is vouched for by its maker's checksum, and not listed against it", () => {
    const same = settle(NO_LIST, { seen: [seen("engine", { maker: "same" })] });
    expect(same.list.files[URL_]).toMatchObject({
      state: "waiting",
      vouched: true,
    });
    const other = settle(list({ [URL_]: line() }), {
      seen: [seen("engine", { maker: "other" })],
      again: "engine",
    });
    expect(other.list.files[URL_]?.state).toBe("disowned");
    expect(other.failed).toHaveLength(1);
  });

  test("[보안] is withdrawn once all it came from is malicious, and stays so", () => {
    const from = ["engine@1.0.0", "engine@1.1.0"];
    const held = list({ [URL_]: line({ state: "listed", from }) });
    expect(settle(held, { malicious: ["engine@1.0.0"] }).list).toBe(held);
    const { list: next } = settle(held, { malicious: from });
    expect(next.files[URL_]?.state).toBe("withdrawn");
    expect(settle(next, { again: "engine" }).list).toBe(next);
    expect(settle(next, { malicious: from }).list).toBe(next);
  });

  test("[보안] is not taken from a package nobody asked to install", () => {
    const stray = seen("engine", { from: "stranger@1.0.0" });
    stray.installs = [{ from: "stranger@1.0.0", ok: true }];
    expect(settle(NO_LIST, { seen: [stray] }).list).toBe(NO_LIST);
  });
});

describe("[보안] a line of another shape", () => {
  const good = seen("engine").files[0];
  test.each([
    { url: "http://cdn.example.com/engine.zip" },
    { url: "https://cdn.example.com:8443/engine.zip" },
    { url: "https://user@cdn.example.com/engine.zip" },
    { url: "https://cdn.example.com/engine.zip#part" },
    { url: "https://cdn.example.com/a/../engine.zip" },
    { url: "https://10.0.0.1/engine.zip" },
    { url: "https://localhost/engine.zip" },
    { url: "https://registry.npmjs.org/engine/-/engine-1.0.0.tgz" },
    { url: `https://cdn.example.com/${"a".repeat(2_048)}` },
    { sha256: hashOf("engine").toUpperCase() },
    { bytes: 0 },
    { bytes: "6" },
    { from: "engine" },
    { from: "../engine@1.0.0" },
    { maker: "trust me" },
  ])("is left out: %p", (wrong) => {
    const given = {
      ...seen("engine"),
      files: [good, { ...good, ...wrong }],
    };
    expect(readSeen(given)).toEqual({ seen: [seen("engine")], refused: 1 });
  });

  test("is left out when it is no runner's word at all", () => {
    for (const wrong of [null, [], {}, { ...seen("a"), platform: "darwin" }]) {
      expect(readSeen(wrong)).toEqual({ seen: [], refused: 1 });
    }
  });

  test("makes the published list unreadable, not shorter", () => {
    const held = { ...list({ [URL_]: line() }), tried: {} };
    expect(unpackFetchedFiles(packFetchedFiles(held))).toEqual(held);
    const broken = list({ [URL_]: line({ sha256: "x" }) });
    expect(() => unpackFetchedFiles(packFetchedFiles(broken))).toThrow(
      "not a line of the list",
    );
  });
});

describe("what is installed next", () => {
  const ask = (versions: string[], held: FetchedFileList, name = "engine") =>
    askOf(name, versions, held, "linux-x64")?.versions ?? [];
  const tried = (one: Record<string, number>): FetchedFileList["tried"] =>
    Object.fromEntries(
      Object.entries(one).map(([from, count]) => [
        from,
        { "linux-x64": count },
      ]),
    );

  test("is a package that runs something of its own on install", () => {
    const about = { name: "engine", version: "1.0.0" };
    expect(runsOnInstall({ ...about, scripts: { postinstall: "x" } })).toBe(
      true,
    );
    expect(runsOnInstall({ ...about, gypfile: true })).toBe(true);
    expect(runsOnInstall({ ...about, scripts: { prepare: "x" } })).toBe(false);
  });

  test("is its latest version and the releases of the last year", () => {
    const time = {
      "1.0.0": ago(400 * DAY),
      "1.1.0": ago(300 * DAY),
      "2.0.0": ago(2 * DAY),
      "2.1.0-beta.1": ago(DAY),
      "1.1.1": ago(DAY),
    };
    const versions = Object.fromEntries(
      Object.keys(time).map((version) => [version, {}]),
    );
    const of = (latest: string) =>
      versionsToTry({ "dist-tags": { latest }, versions, time }, NOW);
    expect(of("2.0.0")).toEqual(["2.0.0", "1.1.1", "1.1.0"]);
    expect(of("1.0.0")).toEqual(["1.0.0", "1.1.1", "2.0.0", "1.1.0"]);
  });

  test("is what has not gone well yet, and not what keeps failing", () => {
    const held = {
      ...list({ [URL_]: line() }),
      tried: tried({ "engine@4.0.0": 0, "engine@3.0.0": 2, "engine@2.0.0": 3 }),
    };
    expect(ask(["4.0.0", "3.0.0", "2.0.0", "1.0.0"], held)).toEqual([
      "3.0.0",
      "1.0.0",
    ]);
    expect(askOf("engine", ["4.0.0"], held, "linux-arm64")?.versions).toEqual([
      "4.0.0",
    ]);
  });

  test("is nothing older of a package that downloads nothing", () => {
    const held = { ...list(), tried: tried({ "engine@2.0.0": 0 }) };
    expect(ask(["2.0.0", "1.0.0"], held)).toEqual([]);
    expect(ask(["3.0.0", "2.0.0", "1.0.0"], held)).toEqual(["3.0.0", "1.0.0"]);
  });

  test("has the command of a tool that downloads by one, from its one line", () => {
    expect(Object.keys(COMMANDS)).toEqual(["playwright", "electron"]);
    for (const [name, command] of Object.entries(COMMANDS)) {
      expect(askOf(name, ["1.0.0"], NO_LIST, "linux-x64")).toEqual({
        name,
        command,
        downloads: true,
        versions: ["1.0.0"],
      });
    }
  });
});

describe("the registry's 'later'", () => {
  test("holds every question back, and all are asked again", async () => {
    const at: number[] = [];
    let refusals = 1;
    const server = Bun.serve({
      port: 0,
      fetch() {
        at.push(performance.now());
        return refusals-- > 0
          ? new Response(null, { status: 429, headers: { "retry-after": "1" } })
          : new Response("yes");
      },
    });
    cleanups.push(() => server.stop(true));
    const first = asked(server.url.href);
    while (at.length === 0) await Bun.sleep(5);
    await Bun.sleep(50);
    const second = asked(server.url.href);
    expect(await (await first).text()).toBe("yes");
    expect(await (await second).text()).toBe("yes");
    expect(at).toHaveLength(3);
    expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThan(900);
  });

  test("is given up after ten, as a server that fails is", async () => {
    const fetched = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(null, { status: 503 })) as unknown as typeof fetch,
    );
    cleanups.push(() => fetched.mockRestore());
    await expect(asked("https://x.example", { pauseMs: 0.01 })).rejects.toThrow(
      "503 for https://x.example",
    );
    expect(fetched).toHaveBeenCalledTimes(10);
  });
});

describe("what goes through the proxy", () => {
  /** A maker's server that redirects, compresses when it may, and fails. */
  function maker() {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/first") return Response.redirect("/signed?x=1", 302);
        if (pathname === "/busy") return new Response(null, { status: 429 });
        if (pathname === "/endless") {
          return new Response(
            new ReadableStream({ pull: (to) => to.enqueue("engine") }),
          );
        }
        if (pathname === "/missing") return new Response(null, { status: 404 });
        if (request.headers.has("range")) {
          return new Response("eng", { status: 206 });
        }
        if (request.headers.get("accept-encoding") !== "identity") {
          return new Response(Bun.gzipSync("engine"), {
            headers: { "content-encoding": "gzip" },
          });
        }
        return new Response("engine");
      },
    });
    cleanups.push(() => server.stop(true));
    const notes: Note[] = [];
    return {
      notes,
      at: server.url.href,
      ask: async (path: string, init?: RequestInit) => {
        const url = new URL(path, server.url).href;
        const response = await answer(new Request(url, init), url, (note) =>
          notes.push(note),
        );
        return { url, status: response.status, text: await response.text() };
      },
    };
  }

  test("is noted by the address asked for, whole and as it is", async () => {
    const { ask, notes } = maker();
    const { url, status, text } = await ask("/first", {
      headers: { "accept-encoding": "gzip, br", range: "bytes=0-2" },
    });
    expect([status, text]).toEqual([200, "engine"]);
    expect(notes).toEqual([
      {
        url,
        sha256: hashOf("engine"),
        sha512: hashOf("engine", "sha512"),
        bytes: 6,
        text: "engine",
      },
    ]);
  });

  test("is noted as unanswered when the maker said 'later', not when there is none", async () => {
    const { ask, notes } = maker();
    expect((await ask("/missing")).status).toBe(404);
    expect(notes).toEqual([]);
    const { url } = await ask("/busy");
    expect(notes).toEqual([{ url, unanswered: "429" }]);
  });

  test("is noted as unanswered when the tool goes away before its end", async () => {
    const { at, notes } = maker();
    const url = `${at}endless`;
    const response = await answer(new Request(url), url, (note) =>
      notes.push(note),
    );
    const reader = response.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(notes).toEqual([{ url, unanswered: "the tool went away" }]);
  });

  test("is the same a week later, asked for without the proxy", async () => {
    const { at } = maker();
    expect(await sha256At(`${at}first`)).toBe(hashOf("engine"));
    expect(await sha256At(`${at}missing`)).toBeNull();
  });

  test("[보안] is only a read", async () => {
    const { ask, notes } = maker();
    expect((await ask("/first", { method: "POST", body: "x" })).status).toBe(
      403,
    );
    expect(notes).toEqual([]);
  });

  let ca = "";
  beforeAll(async () => {
    ca = await mkdtemp(join(tmpdir(), "fetched-files-ca-"));
    await $`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=fetched-files-ca -addext basicConstraints=critical,CA:TRUE -keyout ${ca}/ca.key -out ${ca}/ca.crt`.quiet();
  });
  afterAll(() => rm(ca, { recursive: true, force: true }));

  test("comes over TLS the client checks", async () => {
    const real = globalThis.fetch;
    const upstream = spyOn(globalThis, "fetch").mockImplementation((async (
      url: string,
      init: RequestInit,
    ) =>
      url === URL_
        ? new Response("engine")
        : real(url, init)) as unknown as typeof fetch);
    cleanups.push(() => upstream.mockRestore());
    const notes: Note[] = [];
    const server = listen(ca, 0, (note) => notes.push(note));
    cleanups.push(() => server.close());
    await new Promise((done) => server.once("listening", done));
    const { port } = server.address() as AddressInfo;
    const got =
      await $`curl -sS --max-time 20 --proxy http://127.0.0.1:${port} --cacert ${ca}/ca.crt ${URL_}`.text();
    expect(got).toBe("engine");
    expect(notes).toMatchObject([{ url: URL_, sha256: hashOf("engine") }]);
    const plain =
      await $`curl -s -o /dev/null -w ${"%{http_code}"} --proxy http://127.0.0.1:${port} http://cdn.example.com/`.text();
    expect(plain).toBe("403");
  });

  test("loses no connection, however many a tool opens", async () => {
    const body = Buffer.alloc(3_000_000, 7);
    const upstream = spyOn(globalThis, "fetch").mockImplementation(
      (async () => {
        await Bun.sleep(Math.random() * 300);
        return new Response(body);
      }) as unknown as typeof fetch,
    );
    cleanups.push(() => upstream.mockRestore());
    const notes: Note[] = [];
    const server = listen(ca, 0, (note) => notes.push(note));
    cleanups.push(() => server.close());
    await new Promise((done) => server.once("listening", done));
    const { port } = server.address() as AddressInfo;
    const tool = `
      const https = require("node:https");
      const one = (i) => new Promise((done) => {
        const asked = https.get("https://h" + i + ".example.com/" + i, (got) => {
          let bytes = 0;
          got.on("data", (piece) => { bytes += piece.length; });
          got.on("end", () => done(bytes));
          got.on("error", (error) => done("body " + error.message));
        });
        asked.on("error", (error) => done(i + " " + error.code + " " + error.message));
      });
      const queue = Array.from({ length: 300 }, (_, i) => i).values();
      const said = {};
      Promise.all(Array.from({ length: 6 }, async () => {
        for (const i of queue) { const got = await one(i); said[got] = (said[got] ?? 0) + 1; }
      })).then(() => console.log(JSON.stringify(said)));`;
    const said = await $`node -e ${tool}`
      .env({
        PATH: String(process.env.PATH),
        HTTPS_PROXY: `http://127.0.0.1:${port}`,
        NODE_USE_ENV_PROXY: "1",
        NODE_EXTRA_CA_CERTS: `${ca}/ca.crt`,
      })
      .json();
    expect(said).toEqual({ "3000000": 300 });
    expect(notes).toHaveLength(300);
  }, 40_000);
});

describe("the maker's words on a file", () => {
  const sha256 = hashOf("engine");
  const sha512 = hashOf("engine", "sha512");
  const other = hashOf("another");
  const said = (words: string, beside: Record<string, string> = {}) =>
    saidOf(
      { url: `${URL_}?platform=linux`, sha256, sha512 },
      words,
      new Map(Object.entries(beside)),
    );

  test.each([
    `"engine.zip": "${sha256}"`,
    `sha = "${sha512}"`,
    `"integrity": "sha512-${Buffer.from(sha512, "hex").toString("base64")}"`,
  ])("are its hash: %s", (words) => {
    expect(said(words)).toBe("same");
  });

  test.each([
    `"engine.zip": "${other}"`,
    `${other}  ./engine.zip`,
    `SHA256 (engine.zip) = ${other}`,
  ])("are another hash: %s", (words) => {
    expect(said(words)).toBe("other");
  });

  test("may come in a file beside it", () => {
    const at = `${URL_}?platform=linux.sha256`;
    expect(said("", { [at]: `${sha256}\n` })).toBe("same");
    expect(said("", { [at]: `${other}\n` })).toBe("other");
  });

  test("are not those on another file", () => {
    expect(said(`"old-engine.zip": "${other}", "engine.zip.sig": "x"`)).toBe(
      undefined,
    );
  });
});

describe("the workflow", () => {
  const { jobs } = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../workflows/fetched-files.yml"),
      "utf8",
    ),
  ) as {
    jobs: Record<
      string,
      { if?: string; permissions?: Record<string, string>; steps: unknown[] }
    >;
  };

  test("[보안] runs the installs with no secret and no permission", () => {
    expect(jobs.install?.permissions).toEqual({});
    expect(JSON.stringify(jobs.install)).not.toMatch(/secrets\.|token/i);
  });

  test("[보안] writes in one job, from main alone, that runs no install", () => {
    const writing = Object.entries(jobs).filter(
      ([, { permissions }]) => permissions?.contents === "write",
    );
    expect(writing.map(([name]) => name)).toEqual(["publish"]);
    expect(jobs.publish?.if).toContain(
      "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'",
    );
    expect(JSON.stringify(jobs.publish)).not.toContain("fetched-files-install");
  });
});
