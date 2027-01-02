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
import { chmod, mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import {
  again,
  asked,
  askOf,
  bytesAt,
  COMMANDS,
  dueIn,
  type FetchedFile,
  type FetchedFileList,
  FULL_CHARS,
  NO_LIST,
  OF_A_PACKAGE,
  type Plan,
  packFetchedFiles,
  pick,
  readSeen,
  runsOnInstall,
  type Seen,
  settled,
  unpackFetchedFiles,
  versionsToTry,
  WAIT_MS,
} from "./fetched-files.ts";
import {
  lookedFor,
  packagesIn,
  saidOf,
  WORDS,
} from "./fetched-files-install.ts";
import {
  answer,
  atMostNotes,
  listen,
  type Note,
} from "./fetched-files-proxy.ts";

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

const ENGINE = "engine@1.0.0";
const READER = "reader@1.0.0";

const line = (more: Partial<FetchedFile> = {}): FetchedFile => ({
  sha256: hashOf("engine"),
  bytes: 6,
  at: ago(WAIT_MS),
  state: "waiting",
  since: ago(WAIT_MS),
  from: [{ install: 0 }],
  ...more,
});
/** A list whose installs are each the packages named. */
const list = (
  files: FetchedFileList["files"] = {},
  installs: string[][] = [[ENGINE]],
): FetchedFileList => {
  const packages = [...new Set(installs.flat())];
  return {
    ...NO_LIST,
    files,
    packages,
    installs: installs.map((all) => all.map((one) => packages.indexOf(one))),
  };
};
const plan = (again: Plan["again"] = []): Plan => {
  const asks = ["engine", "reader"].map((name) => ({
    name,
    downloads: true,
    versions: ["1.1.0", "1.0.0"],
  }));
  return { installs: { "linux-x64": asks, "linux-arm64": asks }, again };
};
const seen = (
  content: string,
  {
    with: others = [],
    ok = true,
    ...more
  }: Partial<Seen["files"][number]> & { with?: string[]; ok?: boolean } = {},
): Seen => {
  const from = more.from ?? ENGINE;
  return {
    platform: "linux-x64",
    installs: [{ from, ok, with: others }],
    files: [
      {
        url: URL_,
        sha256: hashOf(content),
        bytes: content.length,
        from,
        ...more,
      },
    ],
  };
};
const settle = (
  held: FetchedFileList,
  found: {
    seen?: Seen[];
    /** What comes from the address a week later; null for nothing. */
    again?: string | null;
    malicious?: string[];
    now?: number;
  },
) => {
  const { again: came } = found;
  const got =
    typeof came === "string"
      ? { sha256: hashOf(came), bytes: came.length }
      : null;
  return settled(held, {
    plan: plan(came === undefined ? [] : [{ url: URL_, got }]),
    seen: found.seen ?? [],
    advisories: {
      malicious: (_, name, version) =>
        found.malicious?.includes(`${name}@${version}`)
          ? { id: "MAL-1", everyVersion: false }
          : null,
    },
    now: found.now ?? NOW,
  });
};

describe("a file an install downloaded", () => {
  test("waits with its hash, its size and the packages it came with", () => {
    const { list: next, failed } = settle(NO_LIST, {
      seen: [seen("engine", { with: ["zip@2.0.0", "JSONStream@1.3.5"] })],
    });
    expect(next).toMatchObject({
      files: { [URL_]: line({ at: ago(0), since: ago(0) }) },
      packages: [ENGINE, "JSONStream@1.3.5", "zip@2.0.0"],
      installs: [[0, 1, 2]],
      tried: { [ENGINE]: { "linux-x64": 0 } },
    });
    expect(failed).toEqual([]);
  });

  test("names an install of the same packages once", () => {
    const first = settle(NO_LIST, { seen: [seen("engine")] }).list;
    const arm = { ...seen("engine"), platform: "linux-arm64" as const };
    expect(settle(first, { seen: [arm] }).list.installs).toEqual([[0]]);
    const { list: next } = settle(first, {
      seen: [
        { ...arm, installs: [{ from: ENGINE, ok: true, with: [READER] }] },
      ],
    });
    expect(next.installs).toEqual([[0], [0, 1]]);
    expect(next.files[URL_]?.from).toEqual([{ install: 0 }, { install: 1 }]);
  });

  test("is listed when the same bytes come again a week later", () => {
    const { list: next } = settle(list({ [URL_]: line() }), {
      again: "engine",
    });
    expect(next.files[URL_]).toEqual(line({ state: "listed", since: ago(0) }));
  });

  test("[보안] is listed with the size counted then, and another is told", () => {
    const { list: next, failed } = settle(
      list({ [URL_]: line({ bytes: 1 }) }),
      {
        again: "engine",
      },
    );
    expect(next.files[URL_]).toMatchObject({ state: "listed", bytes: 6 });
    expect(failed).toEqual([`${URL_} is 6 bytes, not 1`]);
  });

  test("is not listed before the week is over", () => {
    const held = list({ [URL_]: line({ at: ago(WAIT_MS - 1) }) });
    expect(settle(held, { again: "engine" }).list).toBe(held);
  });

  test("is not listed when it cannot be had a week later, and that is counted", () => {
    const once = settle(list({ [URL_]: line() }), { again: null }).list;
    expect(once.files[URL_]).toEqual(line({ missed: 1 }));
    expect(settle(once, { again: null }).list.files[URL_]?.missed).toBe(2);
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

  test("[보안] is not taken from a package nobody asked to install", () => {
    const stray = seen("engine", { from: "stranger@1.0.0" });
    expect(settle(NO_LIST, { seen: [stray] }).list).toBe(NO_LIST);
  });
});

describe("the maker's checksum", () => {
  const disputed = list(
    {
      [URL_]: line({
        state: "disputed",
        from: [
          { install: 0, maker: "same" },
          { install: 1, maker: "other" },
        ],
      }),
    },
    [[ENGINE], [READER]],
  );

  test("of these bytes is written down, and lists nothing", () => {
    const { list: next } = settle(NO_LIST, {
      seen: [seen("engine", { maker: "same" })],
    });
    expect(next.files[URL_]).toMatchObject({
      state: "waiting",
      from: [{ install: 0, maker: "same" }],
    });
  });

  test("of other bytes ends a file that one package downloads", () => {
    const { list: next, failed } = settle(list({ [URL_]: line() }), {
      seen: [seen("engine", { maker: "other" })],
      again: "engine",
    });
    expect(next.files[URL_]?.state).toBe("disowned");
    expect(failed).toHaveLength(1);
    expect(settle(next, { again: "engine" }).list).toBe(next);
  });

  test("[보안] of other bytes holds a file that others download, and does not end it", () => {
    const first = settle(
      list({ [URL_]: line({ from: [{ install: 0, maker: "same" }] }) }),
      {
        seen: [seen("engine", { from: READER, maker: "other" })],
        again: "engine",
      },
    );
    expect(first.list.files[URL_]?.state).toBe("disputed");
    expect(first.failed).toHaveLength(1);
    // The other package's checksum is no reason to list it.
    const later = settle(first.list, {
      seen: [seen("engine", { maker: "same" })],
      again: "engine",
    });
    expect(later.list.files[URL_]?.state).toBe("disputed");
    // Nor is another word of the one that said so.
    const unsaid = settle(later.list, {
      seen: [seen("engine", { from: READER, maker: "same" })],
      again: "engine",
    });
    expect(unsaid.list.files[URL_]).toEqual(
      later.list.files[URL_] as FetchedFile,
    );
  });

  test("[보안] holds a file it would have ended, once another package downloads it", () => {
    const held = list({
      [URL_]: line({
        state: "disowned",
        from: [{ install: 0, maker: "other" }],
      }),
    });
    const { list: next } = settle(held, {
      seen: [seen("engine", { from: READER })],
    });
    expect(next.files[URL_]?.state).toBe("disputed");
  });

  test("[보안] counts no more once its package is malicious", () => {
    expect(
      settle(disputed, { malicious: [READER], again: "engine" }).list.files[
        URL_
      ]?.state,
    ).toBe("listed");
    // What is left is one package's word against the file.
    expect(
      settle(disputed, { malicious: [ENGINE], again: "engine" }).list.files[
        URL_
      ]?.state,
    ).toBe("disowned");
  });

  test("[보안] does not take a file from the list, and is told", () => {
    const { list: next, failed } = settle(
      list({ [URL_]: line({ state: "listed" }) }),
      { seen: [seen("engine", { from: READER, maker: "other" })] },
    );
    expect(next.files[URL_]?.state).toBe("listed");
    expect(failed).toHaveLength(1);
  });

  test("[보안] that differs leaves other bytes their say", () => {
    const { list: next } = settle(disputed, { seen: [seen("other")] });
    expect(next.files[URL_]?.state).toBe("changed");
  });
});

describe("[보안] a malicious package", () => {
  const WORM = "worm@1.0.0";

  test("withdraws the files of its own installs, for as long as it is one", () => {
    const held = list(
      {
        [URL_]: line({
          state: "listed",
          from: [{ install: 0 }, { install: 1 }],
        }),
      },
      [[ENGINE], ["engine@1.1.0"]],
    );
    expect(settle(held, { malicious: [ENGINE] }).list).toBe(held);
    const malicious = [ENGINE, "engine@1.1.0"];
    const { list: next } = settle(held, { malicious });
    expect(next.files[URL_]).toEqual({
      ...(held.files[URL_] as FetchedFile),
      state: "withdrawn",
      since: ago(0),
    });
    // The next day it is the same line, with the day it was withdrawn.
    const later = { malicious, again: "engine", now: NOW + DAY };
    expect(settle(next, later).list).toBe(next);
  });

  test("withdraws the files of every install it came with, and those are tried again", () => {
    const held = {
      ...list({ [URL_]: line({ state: "listed" }) }, [[ENGINE, WORM]]),
      tried: { [ENGINE]: { "linux-x64": 0 } },
    };
    const { list: next } = settle(held, { malicious: [WORM] });
    expect(next.files[URL_]?.state).toBe("withdrawn");
    expect(next.tried).toEqual({});
  });

  test("leaves a file that an install without it downloaded too", () => {
    const held = list(
      {
        [URL_]: line({
          state: "listed",
          from: [{ install: 0 }, { install: 1 }],
        }),
      },
      [[ENGINE, WORM], [ENGINE]],
    );
    expect(settle(held, { malicious: [WORM] }).list).toBe(held);
  });

  test("is no reason against a file, which waits a week from the first install without it", () => {
    const held = list({ [URL_]: line({ state: "withdrawn" }) }, [
      [ENGINE, WORM],
    ]);
    const { list: next } = settle(held, {
      malicious: [WORM],
      seen: [seen("engine")],
      again: "engine",
    });
    expect(next.files[URL_]).toMatchObject({ state: "waiting", at: ago(0) });
  });

  test("has no say over the files of others, and its install counts as failed", () => {
    const held = list({ [URL_]: line() });
    const { list: next, failed } = settle(held, {
      malicious: [WORM],
      seen: [seen("other", { from: READER, with: [WORM] })],
    });
    expect(next.files).toEqual(held.files);
    expect(next.tried).toEqual({ [READER]: { "linux-x64": 1 } });
    expect(failed).toEqual([]);
  });
});

describe("[보안] the room in the list", () => {
  const address = (n: number, length = 100) =>
    `https://cdn.example.com/${n}/`.padEnd(length, "a");
  /** An install that downloads many files. */
  const many = (count: number, from = ENGINE, length = 100): Seen => ({
    ...seen("engine", { from }),
    files: Array.from({ length: count }, (_, n) => ({
      url: address(n, length),
      sha256: hashOf("engine"),
      bytes: 6,
      from,
    })),
  });
  const own = seen("engine", { from: READER });

  test.each([
    ["files", many(OF_A_PACKAGE.files + 10)],
    ["characters", many(2_000, ENGINE, 2_000)],
  ])("is not one package's alone: %s", (_, flood) => {
    const { list: next, failed } = settle(NO_LIST, { seen: [flood, own] });
    const count = Object.keys(next.files).length - 1;
    expect(count).toBeGreaterThan(900);
    expect(count).toBeLessThanOrEqual(OF_A_PACKAGE.files);
    expect(next.files[URL_]?.state).toBe("waiting");
    expect(failed).toEqual([
      "engine downloads more than the list takes of one package",
    ]);
    expect(next.tried).toEqual({
      [ENGINE]: { "linux-x64": 1 },
      [READER]: { "linux-x64": 0 },
    });
    // The same the next day: what was taken counts.
    const rest = { ...flood, files: [...flood.files].reverse() };
    const after = settle(next, { seen: [rest] }).list;
    expect(Object.keys(after.files)).toHaveLength(count + 1);
  });

  test("does not decide what is said against a line", () => {
    const flood = many(OF_A_PACKAGE.files + 10, READER);
    const held = settle(list({ [URL_]: line() }), { seen: [flood] }).list;
    // The package has no room left, and its install had a file refused first.
    const against = (content: string, more: Partial<Seen["files"][number]>) => {
      const one = seen(content, { from: READER, with: ["zip@2.0.0"], ...more });
      const fresh = { ...one.files[0], url: address(-1) };
      return { ...one, files: [fresh as Seen["files"][number], ...one.files] };
    };
    const differs = against("engine", { maker: "other" });

    const told = settle(held, { seen: [differs], again: "engine" });
    expect(told.list.files[URL_]).toEqual(
      line({ state: "disputed", since: ago(0), doubted: true }),
    );
    expect(told.failed).toContain(
      `${URL_} is not what its maker's checksum says`,
    );
    const read = unpackFetchedFiles(packFetchedFiles(told.list));
    expect(settle(read, { again: "engine" }).list).toBe(read);

    const changed = settle(held, { seen: [against("other", {})] });
    expect(changed.list.files[URL_]?.state).toBe("changed");
    expect(changed.failed).toContain(
      `${URL_} is not what it was written down as`,
    );

    // Words that are not against it are left out, and so are a malicious one's.
    const agreed = against("engine", { maker: "same" });
    for (const found of [
      { seen: [agreed] },
      { seen: [differs], malicious: ["zip@2.0.0"] },
    ]) {
      const { list: next } = settle(held, { ...found, again: "engine" });
      expect(next.files[URL_]).toEqual(
        line({ state: "listed", since: ago(0) }),
      );
    }

    const listed = structuredClone(held);
    listed.files[URL_] = line({ state: "listed" });
    const kept = settle(listed, { seen: [differs] });
    expect(kept.list.files[URL_]?.state).toBe("listed");
    expect(kept.failed).toContain(
      `${URL_} is not what a checksum in ${READER} says`,
    );
  });

  test("is not one package's for the packages that come with it", () => {
    const others = Array.from({ length: 100_000 }, (_, n) => `part-${n}@1.0.0`);
    const { list: next, failed } = settle(NO_LIST, {
      seen: [seen("engine", { with: others }), own],
    });
    expect(next.packages).toEqual([READER]);
    expect(failed).toHaveLength(1);
  });

  test("that is full takes nothing new, and what it holds still changes", () => {
    const length = 2_000;
    const one = JSON.stringify({ [address(0, length)]: line() }).length - 1;
    const files = Object.fromEntries(
      Array.from({ length: Math.floor(FULL_CHARS / one) }, (_, n) => [
        address(n, length),
        line(),
      ]),
    );
    const held = list({ ...files, [URL_]: line() });
    const waiting = settle(held, { seen: [own], again: "engine" });
    expect(waiting.failed).toEqual(["the list is full"]);
    expect(waiting.list.files[URL_]).toEqual(
      line({ state: "listed", since: ago(0) }),
    );
    expect(waiting.list.tried).toEqual({});
    const doubted = settle(held, {
      seen: [seen("engine", { from: READER, maker: "other" })],
      again: "engine",
    });
    expect(doubted.list.files[URL_]?.state).toBe("disputed");
    const gone = settle(held, { malicious: [ENGINE] }).list;
    expect(
      Object.values(gone.files).every(({ state }) => state === "withdrawn"),
    ).toBe(true);
    expect(
      Object.keys(unpackFetchedFiles(packFetchedFiles(gone)).files),
    ).toEqual(Object.keys(held.files));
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
    { from: `engine@1.0.0-${"a".repeat(300)}` },
    { maker: "trust me" },
  ])("is left out: %p", (wrong) => {
    const given = {
      ...seen("engine"),
      files: [good, { ...good, ...wrong }],
    };
    expect(readSeen(given)).toEqual({ seen: [seen("engine")], refused: 1 });
  });

  test.each([
    { with: undefined },
    { with: ["zip"] },
    { with: ["zip@1.0.0", "zip@latest"] },
    { ok: "yes" },
  ])("is left out as an install, and so are its files: %p", (wrong) => {
    const [install] = seen("engine").installs;
    const given = { ...seen("engine"), installs: [{ ...install, ...wrong }] };
    const { seen: read, refused } = readSeen(given);
    expect(refused).toBe(1);
    expect(settle(NO_LIST, { seen: read }).list).toBe(NO_LIST);
  });

  test("is left out when it is no runner's word at all", () => {
    for (const wrong of [null, [], {}, { ...seen("a"), platform: "darwin" }]) {
      expect(readSeen(wrong)).toEqual({ seen: [], refused: 1 });
    }
  });

  test("makes the published list unreadable, not shorter", () => {
    const held = list(
      { [URL_]: line({ missed: 1, from: [{ install: 1, maker: "same" }] }) },
      [[ENGINE], [ENGINE, READER]],
    );
    expect(unpackFetchedFiles(packFetchedFiles(held))).toEqual(held);
    for (const broken of [
      list({ [URL_]: line({ sha256: "x" }) }),
      list({ [URL_]: line({ from: [{ install: 1 }] }) }),
      { ...held, installs: [[0], [0, 2]] },
      { ...held, packages: ["engine", "reader"] },
    ]) {
      expect(() => unpackFetchedFiles(packFetchedFiles(broken))).toThrow(
        /not a (line of the list|list of fetched files)/,
      );
    }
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
    const held = { ...NO_LIST, tried: tried({ "engine@2.0.0": 0 }) };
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

describe("a host's 'later'", () => {
  test("holds every question to it back, and all are asked again", async () => {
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

  /** A host that answers as it is told. */
  const host = (fetch: () => Response | Promise<Response>) => {
    const server = Bun.serve({ port: 0, idleTimeout: 0, fetch });
    cleanups.push(() => server.stop(true));
    return `${server.url.href}file`;
  };
  const later = (after: string) =>
    host(
      () =>
        new Response(null, { status: 429, headers: { "retry-after": after } }),
    );

  test("is not waited for when it is too late, and holds no other host back", async () => {
    for (const after of ["86400", "Infinity", "1e300"]) {
      const begun = Date.now();
      await expect(
        asked(later(after), { until: begun + 60_000 }),
      ).rejects.toThrow("no answer in time");
      expect(Date.now() - begun).toBeLessThan(2_000);
    }
    const other = host(() => new Response("yes"));
    expect(await bytesAt(other)).toEqual({ sha256: hashOf("yes"), bytes: 3 });
  });

  test("and silence, and an answer without end, leave time for the files of others", async () => {
    const endless = () =>
      new Response(
        new ReadableStream({
          async pull(to) {
            await Bun.sleep(20);
            to.enqueue("x");
          },
        }),
      );
    const bad = [
      later("86400"),
      host(() => new Promise<Response>(() => undefined)),
      host(endless),
      host(() => new Response(null, { status: 404 })),
      host(() => new Response(null, { status: 503 })),
    ];
    // More files of each than are downloaded at once.
    const due = bad.flatMap((url) =>
      Array.from({ length: 10 }, (_, n) => `${url}?${n}`),
    );
    const good = host(() => new Response("yes"));
    const begun = Date.now();
    const came = await again([...due, good], { withinMs: 4_000, oneMs: 200 });
    expect(Date.now() - begun).toBeLessThan(4_500);
    expect(came.filter(({ got }) => got !== null)).toEqual([
      { url: good, got: { sha256: hashOf("yes"), bytes: 3 } },
    ]);
  }, 15_000);

  test("of one host leaves room for another at the same time", async () => {
    const silent = host(() => new Promise<Response>(() => undefined));
    const good = host(() => new Response("yes"));
    const due = Array.from({ length: 20 }, (_, n) => `${silent}?${n}`);
    const came = await again([...due, good], {
      withinMs: 1_000,
      oneMs: 60_000,
    });
    expect(came.find(({ url }) => url === good)?.got?.bytes).toBe(3);
    // Nothing is waited for past the end.
    expect(came).toHaveLength(5);
  });

  test("puts a file behind those that were not missed", () => {
    const at = (n: number) => `${URL_}?${n}`;
    const held = list({
      [at(1)]: line({ missed: 2 }),
      [at(2)]: line({ missed: 1 }),
      [at(3)]: line(),
      [at(4)]: line({ at: ago(WAIT_MS + DAY) }),
      [at(5)]: line({ state: "listed" }),
      [at(6)]: line({ at: ago(DAY) }),
    });
    expect(dueIn(held, NOW)).toEqual([at(4), at(3), at(2), at(1)]);
  });

  test("from everyone still leaves a plan, and is told", async () => {
    const fetched = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(null, {
          status: 429,
          headers: { "retry-after": "86400" },
        })) as unknown as typeof fetch,
    );
    cleanups.push(() => fetched.mockRestore());
    const url = "https://later.example.com/engine.zip";
    const old = line({ at: new Date(Date.now() - WAIT_MS).toISOString() });
    const { plan: made, failed } = await pick(
      list({ [url]: old }),
      { malicious: () => null },
      false,
    );
    expect(made).toEqual({
      installs: { "linux-x64": [], "linux-arm64": [] },
      again: [{ url, got: null }],
    });
    expect(failed).toHaveLength(2);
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
    expect(await bytesAt(`${at}first`)).toEqual({
      sha256: hashOf("engine"),
      bytes: 6,
    });
    expect(await bytesAt(`${at}missing`)).toBeNull();
  });

  test("is noted up to a number, and then that there is more", () => {
    const notes: Note[] = [];
    const say = atMostNotes((note) => notes.push(note), 2);
    for (const url of ["a", "b", "c", "d"]) say({ url, unanswered: "503" });
    expect(notes).toEqual([
      { url: "a", unanswered: "503" },
      { url: "b", unanswered: "503" },
      { url: "", unanswered: "more than 2 downloads" },
    ]);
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
      new URL(url).hostname === "127.0.0.1"
        ? real(url, init)
        : new Response("engine")) as unknown as typeof fetch);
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
    // A path like a host's name is still a path.
    notes.length = 0;
    await $`curl -s -o /dev/null --proxy http://127.0.0.1:${port} --cacert ${ca}/ca.crt https://cdn.example.com//other.example.com/x`.nothrow();
    expect(notes[0]?.url).toBe("https://cdn.example.com//other.example.com/x");
    // The host's certificate is there by now: what is left is the wait.
    const answered =
      await $`curl -s -o /dev/null -w ${"%{time_appconnect}"} --proxy http://127.0.0.1:${port} --cacert ${ca}/ca.crt ${URL_}`.text();
    expect(Number(answered)).toBeGreaterThan(0.09);
    const plain =
      await $`curl -s -o /dev/null -w ${"%{http_code}"} --proxy http://127.0.0.1:${port} http://cdn.example.com/`.text();
    expect(plain).toBe("403");
    // The notes of one install have an end, and say so.
    await $`curl -s --proxy http://127.0.0.1:${port} --cacert ${ca}/ca.crt ${`${URL_}?[1-60]`}`.quiet();
    expect(notes.at(-1)).toEqual({
      url: "",
      unanswered: "more than 50 downloads",
    });
  });
});

describe("the installs of a runner", () => {
  const PLATFORM = process.arch === "arm64" ? "linux-arm64" : "linux-x64";

  test("are the packages a lock file has for the platform", () => {
    const lock = {
      packages: {
        "": { version: "1.0.0" },
        "node_modules/engine": { version: "1.0.0" },
        "node_modules/@scope/zip": { version: "2.0.0", os: ["!win32"] },
        "node_modules/engine/node_modules/zip": { version: "3.0.0" },
        "node_modules/other/node_modules/zip": { version: "3.0.0" },
        "node_modules/alias": { name: "JSONStream", version: "1.3.5" },
        "node_modules/mac": { version: "1.0.0", os: ["darwin"] },
        "node_modules/arm": { version: "1.0.0", os: ["linux"], cpu: ["arm64"] },
        "node_modules/musl": { version: "1.0.0", libc: ["musl"] },
      },
    };
    const all = [
      "engine@1.0.0",
      "@scope/zip@2.0.0",
      "zip@3.0.0",
      "JSONStream@1.3.5",
    ];
    expect(packagesIn(lock, "x64")).toEqual(all);
    expect(packagesIn(lock, "arm64")).toEqual([...all, "arm@1.0.0"]);
    expect(() =>
      packagesIn({ packages: { "node_modules/x": {} } }, "x64"),
    ).toThrow("not a package");
  });

  test("[보안] lose nothing by one that goes wrong, and run shut in", async () => {
    const folder = await mkdtemp(join(tmpdir(), "fetched-files-install-"));
    cleanups.push(() => rm(folder, { recursive: true, force: true }));
    const note = (url: string) =>
      JSON.stringify({
        url,
        sha256: hashOf("engine"),
        sha512: hashOf("engine", "sha512"),
        bytes: 6,
      });
    // Stands in for docker: no package is installed here.
    await Bun.write(
      join(folder, "docker"),
      `#!/bin/sh
printf '%s\\n' "$(echo "$*" | tr '\\n' ' ')" >>${folder}/calls
case "$*" in
  *" --name fetched-files-10 "*" --judge") exec sleep 60 ;;
  *" --judge") exec ${process.execPath} ${import.meta.dir}/fetched-files-install.ts --judge ;;
  "logs fetched-files-10-proxy") echo '${note(`${URL_}?slow`)}' ;;
  *" --name fetched-files-6 --network none "*) echo '"engine.zip": "${hashOf("another")}"' ;;
  "network create --internal fetched-files-1") echo "no more networks" >&2; exit 1 ;;
  *" lock broken@"*) echo "no lock" ;;
  *" lock "*) echo '{"packages":{"node_modules/zip":{"version":"2.0.0"}}}' ;;
  *" install loud@"*) head -c 50000000 /dev/zero | tr '\\0' x; exit 3 ;;
  "logs fetched-files-3-proxy") echo '{"url": cut short' ;;
  "logs fetched-files-5-proxy") echo '${note("https://cdn.example.com/%zz")}' ;;
  "logs fetched-files-6-proxy") echo '${note(URL_)}' ;;
  "logs fetched-files-7-proxy") echo '${note(`${URL_}?cut`)}'; echo '{"url":"","unanswered":"more"}' ;;
  "logs fetched-files-8-proxy") echo '${note(`${URL_}?unread`)}' ;;
  *" --name fetched-files-8 --network none "*) exit 1 ;;
  "logs fetched-files-9-proxy") echo '${note(`${URL_}?wordy`)}' ;;
  *" --name fetched-files-9 --network none "*) head -c 64000001 /dev/zero | tr '\\0' x ;;
esac
`,
    );
    // Keeps to a shorter time than it is told, and writes down what that was.
    await Bun.write(
      join(folder, "timeout"),
      `#!/bin/sh
within=$3
shift 3
case "$*" in
  *" --judge") echo "$within" >>${folder}/judged; exec perl -e 'alarm 5; exec @ARGV' "$@" ;;
esac
exec "$@"
`,
    );
    for (const name of ["docker", "timeout"]) {
      await chmod(join(folder, name), 0o755);
    }
    const names = [
      "no-network",
      "broken",
      "garbled",
      "loud",
      "percent",
      "good",
      "cut",
      "unread",
      "wordy",
      "slow",
    ];
    const asks = names.map((name) => ({
      name,
      downloads: false,
      versions: ["1.0.0"],
    }));
    await Bun.write(
      join(folder, "plan.json"),
      JSON.stringify({ installs: { [PLATFORM]: asks }, again: [] }),
    );
    const log =
      await $`bun ${join(import.meta.dir, "fetched-files-install.ts")} --plan ${folder}/plan.json --image image --out ${folder}/seen.json`
        .env({ PATH: `${folder}:${process.env.PATH}` })
        .text();
    expect(log.length).toBeLessThan(20_000);

    const { seen: [read] = [], refused } = readSeen(
      await Bun.file(join(folder, "seen.json")).json(),
    );
    expect(refused).toBe(0);
    expect(
      Object.fromEntries(
        read?.installs.map(({ from, ok }) => [from, ok]) ?? [],
      ),
    ).toEqual({
      "no-network@1.0.0": false,
      "broken@1.0.0": false,
      "garbled@1.0.0": false,
      "loud@1.0.0": false,
      "percent@1.0.0": true,
      "good@1.0.0": true,
      "cut@1.0.0": false,
      "unread@1.0.0": false,
      "wordy@1.0.0": false,
      "slow@1.0.0": false,
    });
    expect(read?.files.map(({ url }) => url).sort()).toEqual([
      "https://cdn.example.com/%zz",
      URL_,
      `${URL_}?cut`,
    ]);
    expect(
      read?.installs.find(({ from }) => from === "good@1.0.0")?.with,
    ).toEqual(["zip@2.0.0"]);
    expect(read?.files.find(({ url }) => url === URL_)?.maker).toBe("other");
    // Four were judged, each in a time of its own.
    expect(await Bun.file(join(folder, "judged")).text()).toBe(
      "60\n".repeat(4),
    );

    const calls = (await Bun.file(join(folder, "calls")).text()).split("\n");
    const networks = calls.filter((call) => call.startsWith("network create"));
    expect(networks).toHaveLength(names.length);
    for (const call of networks) expect(call).toContain(" --internal ");
    const runs = calls.filter((call) => call.startsWith("run "));
    expect(runs.length).toBeGreaterThan(names.length);
    for (const call of runs) {
      expect(call).toContain(
        " --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges ",
      );
      expect(call).toMatch(/ --network (fetched-files-\d+|none) /);
      expect(call).not.toContain("ca.key");
    }

    // What a package holds is read before its code runs, or from where that
    // code does not get to.
    const own = runs.filter((call) =>
      call.includes(" --name fetched-files-6 "),
    );
    expect(own).toHaveLength(4);
    const [came, ran, words] = own;
    expect(came).toMatch(
      / --volume fetched-files-6-packages:\/workspace .* --ignore-scripts --allow-git=none .* lock good@1\.0\.0/,
    );
    expect(ran).toMatch(
      / --volume fetched-files-6:\/workspace .* install good@1\.0\.0/,
    );
    expect(ran).not.toContain("-packages");
    // Both get the same packages: they differ in the scripts alone.
    const options = (call = "") =>
      (/ npm install "\$1" (.*?) (?:>&2 )?\|\| exit 1/.exec(call)?.[1] ?? "")
        .split(" ")
        .filter((one) => !/^--(?:ignore|foreground)-scripts/.test(one));
    expect(options(came)).toContain("--allow-git=none");
    expect(options(ran)).toEqual(options(came));
    expect(words).toContain(
      " --volume fetched-files-6-packages:/workspace:ro ",
    );
  }, 30_000);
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

  test.each([
    `{"engine.zip":{"sha256":"${other}"}}`,
    `{\n  "engine.zip": {\n    "sha512": "${hashOf("another", "sha512")}"\n  }\n}`,
    `[{"name":"engine.zip","integrity":"sha512-${Buffer.from(hashOf("another", "sha512"), "hex").toString("base64")}"}]`,
    `[{"sha256":"${other}","url":"https://cdn.example.com/1/engine.zip"}]`,
    `engine.zip:\n  ${other.toUpperCase()}`,
  ])("are another hash in a table: %s", (words) => {
    expect(said(words)).toBe("other");
  });

  const sri = `sha512-${Buffer.from(hashOf("another", "sha512"), "hex").toString("base64")}`;
  test.each([
    `{"engine.zip":{"size":3,"sha512":"${hashOf("another", "sha512")}"}}`,
    `[{"name":"engine.zip","size":3,"integrity":"${sri}"}]`,
    `[{"integrity":"${sri}","size":3,"name":"engine.zip"}]`,
    `{\n  "engine.zip": {\n    "size": 3,\n    "sha256": "${other}"\n  }\n}`,
    `x={'engine.zip':{size:3,os:process.platform,sha256:'${other}'}}`,
    `{"small.zip":{"size":3,"sha256":"${hashOf("small")}"},"engine.zip":{"size":3,"sha256":"${other}"}}`,
    `{"url":"https://cdn.example.com/1/engine.zip","size":3,"home":"https://example.com","sha256":"${other}"}`,
    `{"name":"engine.zip","size":3,"hashes":{"sha256":"${other}","sha512":"${hashOf("another", "sha512")}"}}`,
    `["engine.zip",3,"${other}"]`,
  ])("are another hash in its group: %s", (words) => {
    expect(said(words)).toBe("other");
  });

  test.each([
    // Outside of its group.
    `{"engine.zip":{"size":3},"sha256":"${other}"}`,
    `{"sha256":"${other}","files":{"engine.zip":{"size":3}}}`,
    `[{"name":"engine.zip","size":3},{"size":3,"sha256":"${other}"}]`,
    `{"name":"engine.zip","size":3,"before":{"size":2,"sha256":"${other}"}}`,
    // Of another file.
    `{"engine.zip":{"size":3},"small.zip":{"size":3,"sha256":"${other}"}}`,
    `{"small.zip":{"size":3,"sha256":"${other}"},"engine.zip":{"size":3}}`,
    `{"small.zip":"${other}","engine.zip":{"size":3}}`,
    `[{"name":"small.zip","sha256":"${other}"},{"name":"engine.zip","size":3}]`,
    `engine.zip\n${other}  small.zip`,
    // Of one of two, and one of two.
    `{"from":"engine.zip","size":3,"to":"small.zip","at":1,"sha256":"${other}"}`,
    `{"name":"engine.zip","size":3,"old":"${other}","new":"${hashOf("small")}"}`,
  ])("[보안] are not a hash that is not its own: %s", (words) => {
    expect(said(words)).toBe(undefined);
    // Nor does it keep a file beside it from being asked.
    expect(
      said(words, { [`${URL_}?platform=linux.sha256`]: `${sha256}\n` }),
    ).toBe("same");
  });

  test("are judged in time, whatever they look like", () => {
    const deep = 50_000;
    const hashes = Array.from({ length: 5_000 }, (_, n) => hashOf(`${n}`));
    const begun = performance.now();
    expect(said(`engine.zip -\n${other}${"\n".repeat(1_000_000)}-`)).toBe(
      undefined,
    );
    expect(
      said(
        `engine.zip\n${'{"sha":'.repeat(deep)}{${hashes}}${"}".repeat(deep)}`,
      ),
    ).toBe(undefined);
    expect(performance.now() - begun).toBeLessThan(3_000);
    // And as they would be when they are short.
    expect(said(`- sha256: ${other}\n\n\n  url: engine.zip`)).toBe("other");
    expect(
      said(`{"name":"engine.zip","at":1,"hash":{"sha":{"sha256":"${other}"}}}`),
    ).toBe("other");
  });

  test("are its hash in capital letters too", () => {
    expect(said(`"engine.zip": "${sha256.toUpperCase()}"`)).toBe("same");
  });

  describe("in the packages", () => {
    const files = ["engine-linux-x64.zip", "engine-small-linux-x64.zip"].map(
      (name) => ({
        url: `https://cdn.example.com/1/${name}`,
        name,
        sha256: hashOf(name),
        sha512: hashOf(name, "sha512"),
      }),
    );
    /** What a folder with these files in it says of the two. */
    const read = async (texts: Record<string, string>, shut?: string) => {
      const folder = await mkdtemp(join(tmpdir(), "fetched-files-words-"));
      cleanups.push(() => rm(folder, { recursive: true, force: true }));
      for (const [path, text] of Object.entries(texts)) {
        await Bun.write(join(folder, path), text);
      }
      if (shut !== undefined) await chmod(join(folder, shut), 0);
      const { exitCode, stdout } =
        await $`bash -c ${WORDS} words ${lookedFor(files)} ${folder}`
          .quiet()
          .nothrow();
      const words = stdout.toString();
      return {
        exitCode,
        // The files beside them say they are right.
        said: files.map((file) =>
          saidOf(
            file,
            words,
            new Map([[`${file.url}.sha256`, `${file.sha256}  ${file.name}`]]),
          ),
        ),
      };
    };
    const shapes = ["sha256", "sha512"].flatMap((kind) =>
      [0, 2].map((indent) => [kind, indent] as const),
    );

    test.each(shapes)(
      "[보안] are found for each file of a table: %s, indented by %d",
      async (kind, indent) => {
        const table = (of: (name: string) => string) =>
          `module.exports=${JSON.stringify(
            Object.fromEntries(files.map(({ name }) => [name, of(name)])),
            null,
            indent,
          )}`;
        expect(
          await read({
            "a folder/sums.js": table((name) => hashOf(`not ${name}`, kind)),
          }),
        ).toEqual({ exitCode: 0, said: ["other", "other"] });
        expect(
          await read({ "sums.js": table((name) => hashOf(name, kind)) }),
        ).toEqual({ exitCode: 0, said: ["same", "same"] });
      },
    );

    test("[보안] fail when a file cannot be read, not when nothing is found", async () => {
      expect(await read({ "index.js": "1" })).toEqual({
        exitCode: 0,
        said: ["same", "same"],
      });
      const sums = `${hashOf("x")}  engine-linux-x64.zip`;
      const { exitCode } = await read({ a: sums, b: "1" }, "b");
      expect(exitCode).not.toBe(0);
    });
  });

  test("may come in a file beside it", () => {
    const at = `${URL_}?platform=linux.sha256`;
    expect(said("", { [at]: `${sha256}\n` })).toBe("same");
    expect(said("", { [at]: `${other}\n` })).toBe("other");
  });

  test("[보안] in a file beside it count only when the packages say nothing", () => {
    const sums = { "https://cdn.example.com/SUMS": `${sha256}  engine.zip` };
    expect(said("", sums)).toBe("same");
    expect(said(`"engine.zip": "${other}"`, sums)).toBe("other");
    expect(
      said(`"engine.zip": "${other}"`, {
        [`${URL_}?platform=linux.sha256`]: sha256,
      }),
    ).toBe("other");
    const others = { "https://cdn.example.com/SUMS": `${other}  engine.zip` };
    expect(said(`"engine.zip": "${sha256}"`, others)).toBe("same");
  });

  test("are not those on another file", () => {
    expect(said(`"old-engine.zip": "${other}", "engine.zip.sig": "x"`)).toBe(
      undefined,
    );
  });
});

describe("the workflow", () => {
  const { jobs, "cache-mode": cache } = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../workflows/fetched-files.yml"),
      "utf8",
    ),
  ) as {
    "cache-mode"?: string;
    jobs: Record<
      string,
      {
        if?: string;
        permissions?: Record<string, string>;
        "cache-mode"?: string;
        steps: { uses?: string; with?: Record<string, unknown> }[];
      }
    >;
  };

  test("[보안] gives no job a cache", () => {
    expect(cache).toBe("none");
    for (const job of Object.values(jobs)) {
      expect(job).not.toHaveProperty("cache-mode");
    }
  });

  test("[보안] takes the plan by the number the job that made it gave", () => {
    const taken = Object.fromEntries(
      Object.entries(jobs).map(([name, { steps }]) => [
        name,
        steps
          .filter(({ uses }) => uses?.startsWith("actions/download-artifact@"))
          .map((step) => step.with),
      ]),
    );
    const byNumber = {
      "artifact-ids": expect.stringMatching(
        /^\$\{\{ needs\.pick\.outputs\.plan \}\}$/,
      ),
    };
    const seenFiles = {
      pattern: "seen-*",
      path: "seen",
      "merge-multiple": true,
    };
    expect(taken).toEqual({
      test: [],
      pick: [],
      install: [byNumber],
      preview: [byNumber, seenFiles],
      publish: [byNumber, seenFiles],
      report: [],
    });
  });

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
