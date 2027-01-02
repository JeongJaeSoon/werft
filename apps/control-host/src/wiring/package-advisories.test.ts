import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import {
  fetchedFiles,
  readPackageAdvisoryListAt,
  toolVersions,
} from "@werft-ai/db/package-security";
import * as schema from "@werft-ai/db/schema";
import {
  packAdvisoryList,
  writeAdvisoryList,
} from "@werft-ai/system/package-advisories";
import { packToolVersions, unpackToolVersions } from "@werft-ai/system/tools";
import { startFakeEndlessFile } from "@werft-ai/testkit/fakes/endless-file";
import { startFakeSilentServer } from "@werft-ai/testkit/fakes/silent-server";
import { halfAListOfVersions } from "@werft-ai/testkit/fakes/tool-versions";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { recordingLogger } from "../testing/listener-refusal.ts";
import {
  fetchedFilesUrlOf,
  packageAdvisoriesUrlFromEnv,
  startFetchedFiles,
  startPackageAdvisories,
  startToolVersions,
  toolVersionsUrlOf,
} from "./package-advisories.ts";

let client: PGlite;
let db: Database;
let folder: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  folder = await mkdtemp(join(tmpdir(), "package-advisories-"));
});
afterEach(async () => {
  await client.close();
  await rm(folder, { recursive: true, force: true });
});

const DAY = (day: number) => `2026-12-0${day}T00:00:00.000Z`;

/** A list made then with that many made-up packages in it. */
const listOf = (at: number | string, packages: number) =>
  packAdvisoryList(
    writeAdvisoryList(
      Array.from({ length: packages }, (_, i) => ({
        kind: "malicious" as const,
        ecosystem: "npm" as const,
        name: `werft-test-${i}`,
        id: `MAL-2026-${i}`,
        versions: ["*"],
      })),
      { generated_at: typeof at === "string" ? at : DAY(at), sources: {} },
    ),
  );

/** One pass over what the image holds and what is published. */
async function pass(options: {
  bundled?: Uint8Array;
  published?: () => Uint8Array;
  /** Where it is really fetched from, without `published`. */
  url?: string;
}) {
  const { published, url = "https://lists.example.invalid/list.gz" } = options;
  const { logger, records } = recordingLogger();
  const bundled = join(folder, crypto.randomUUID());
  if (options.bundled !== undefined) await Bun.write(bundled, options.bundled);
  let fetched = 0;
  const polling = startPackageAdvisories({
    db,
    logger,
    url,
    bundled,
    ...(published && {
      fetchList: async () => {
        fetched += 1;
        return published();
      },
    }),
    lookMs: 60_000,
  });
  const warnings = () => records.filter(({ level }) => level === "warn").length;
  // Stopping would cut a real fetch short.
  while (!published && warnings() === 0) await Bun.sleep(5);
  await polling.stop();
  return {
    fetched,
    at: (await readPackageAdvisoryListAt(db))?.toISOString() ?? null,
    warnings: warnings(),
  };
}

const due = () =>
  db.execute(
    sql`UPDATE package_advisory_list SET tried_at = now() - interval '1 day'`,
  );
const unreachable = () => {
  throw new Error("unreachable");
};

test("the image's list is in use at once, with nothing outside to be reached", async () => {
  const bundled = listOf(1, 20);
  expect(await pass({ bundled, published: unreachable })).toMatchObject({
    fetched: 1,
    at: DAY(1),
  });
});

test("the published list takes the place of the one in use, and is looked for once in six hours", async () => {
  const bundled = listOf(1, 20);
  const published = () => listOf(2, 21);
  expect(await pass({ bundled, published })).toMatchObject({
    fetched: 1,
    at: DAY(2),
  });
  expect(await pass({ bundled, published: () => listOf(3, 22) })).toMatchObject(
    { fetched: 0, at: DAY(2) },
  );
  await due();
  expect(await pass({ bundled, published: () => listOf(3, 22) })).toMatchObject(
    { fetched: 1, at: DAY(3) },
  );
});

test.each([
  ["cannot be had", unreachable],
  ["is no list", () => new TextEncoder().encode("<html>")],
  ["lost more than half of the one in use", () => listOf(3, 9)],
  ["is older than the one in use, put back in its place", () => listOf(1, 20)],
  [
    "is dated in the future",
    () => listOf(new Date(Date.now() + 2 * 3_600_000).toISOString(), 20),
  ],
])(
  "a list that %s leaves the one in use, with one warning however often it goes on",
  async (_, published) => {
    const bundled = listOf(2, 20);
    const first = await pass({ bundled, published });
    expect(first).toEqual({ fetched: 1, at: DAY(2), warnings: 1 });
    await due();
    const second = await pass({ bundled, published });
    expect(second).toEqual({ fetched: 1, at: DAY(2), warnings: 0 });
  },
);

test("a published file past the size a list can have is read no further", async () => {
  const file = startFakeEndlessFile();
  try {
    expect(await pass({ bundled: listOf(2, 20), url: file.url })).toEqual({
      fetched: 0,
      at: DAY(2),
      warnings: 1,
    });
    expect(file.sentMiB()).toBeLessThan(200);
  } finally {
    file.stop();
  }
}, 20_000);

test("stopping cuts a fetch short with no warning, leaves the list in use, and the next start makes it again", async () => {
  await pass({ bundled: listOf(2, 20), published: () => listOf(2, 20) });
  await due();
  const silent = startFakeSilentServer();
  try {
    const { logger, records } = recordingLogger();
    const polling = startPackageAdvisories({
      db,
      logger,
      url: silent.url,
      bundled: join(folder, "none"),
    });
    await silent.asked;
    await polling.stop();
    expect(records).toEqual([]);
  } finally {
    silent.stop();
  }
  expect((await readPackageAdvisoryListAt(db))?.toISOString()).toBe(DAY(2));
  expect(await pass({ published: () => listOf(3, 20) })).toEqual({
    fetched: 1,
    at: DAY(3),
    warnings: 0,
  });
}, 10_000);

test("the list in use published again is no failure", async () => {
  const list = listOf(2, 20);
  expect(await pass({ bundled: list, published: () => list })).toEqual({
    fetched: 1,
    at: DAY(2),
    warnings: 0,
  });
});

test("a newer image's list is taken though it is far shorter", async () => {
  await pass({ bundled: listOf(1, 20), published: unreachable });
  expect(
    await pass({ bundled: listOf(2, 3), published: unreachable }),
  ).toMatchObject({ at: DAY(2) });
});

test("an image that came with no list takes the published one", async () => {
  expect(await pass({ published: () => listOf(1, 1) })).toMatchObject({
    at: DAY(1),
    warnings: 0,
  });
});

describe("the tool version list", () => {
  const line = (version: string, of = version) => ({
    at: DAY(1),
    tag: version,
    files: {
      "linux-x64": {
        file: `just-${version}.tar.gz`,
        sha256: createHash("sha256").update(of).digest("hex"),
      },
    },
  });
  const tools = (at: number, just: Record<string, ReturnType<typeof line>>) =>
    packToolVersions({ generated_at: DAY(at), tools: { just } });
  const all = ["1.0.0", "0.9.0", "0.8.0", "0.7.0"];
  const every = Object.fromEntries(all.map((one) => [one, line(one)]));
  const held = tools(2, every);

  /** The list in use once `published` was looked at. */
  async function after(published: () => Uint8Array, image = held) {
    const { logger, records } = recordingLogger();
    const bundled = join(folder, "tools.gz");
    await Bun.write(bundled, image);
    await db.execute(sql`UPDATE tool_version_list SET tried_at = NULL`);
    const polling = startToolVersions({
      db,
      logger,
      url: "https://lists.example.invalid/tools.gz",
      bundled,
      fetchList: async () => published(),
    });
    await polling.stop();
    return {
      at: (await toolVersions.readAt(db))?.toISOString(),
      warnings: records.filter(({ level }) => level === "warn").length,
    };
  }

  test("is the published one once it is newer, apart from the advisory list", async () => {
    const next = { "1.0.0": line("1.0.0"), "1.1.0": line("1.1.0") };
    expect(await after(() => tools(3, next))).toEqual({
      at: DAY(3),
      warnings: 0,
    });
    expect(await readPackageAdvisoryListAt(db)).toBeNull();
  });

  test.each([
    ["cannot be had", unreachable],
    [
      "[보안] gives a version it holds another hash",
      () => tools(3, { ...every, "1.0.0": line("1.0.0", "other") }),
    ],
  ])(
    "stays the image's when the published one %s, with one warning",
    async (_, published) => {
      expect(await after(published)).toEqual({ at: DAY(2), warnings: 1 });
    },
  );

  const versionsHeld = async () => {
    const list = await toolVersions.read(db);
    if (list === null || list === "unchanged") throw new Error("no list");
    return unpackToolVersions(list.content)?.tools.just;
  };
  const other = line("1.0.0", "other");
  const { "1.0.0": one, ...rest } = every;

  test("[보안] holds a version on through lists that are without it, and takes no other in its place", async () => {
    expect(await after(() => tools(3, rest))).toMatchObject({ at: DAY(3) });
    expect(await versionsHeld()).toEqual(every);
    // An image that never had it remembers nothing of it: the database does.
    const without = tools(1, rest);
    expect(
      await after(() => tools(4, { ...rest, "1.0.0": other }), without),
    ).toEqual({ at: DAY(3), warnings: 1 });
    expect((await versionsHeld())?.["1.0.0"]).toEqual(one);
  });

  test("goes on to newer ones however many versions each is without", async () => {
    for (const [at, version] of [
      [3, "1.1.0"],
      [4, "1.2.0"],
      [5, "1.3.0"],
    ] as const) {
      expect(
        await after(() => tools(at, { [version]: line(version) })),
      ).toEqual({ at: DAY(at), warnings: 0 });
    }
    expect(Object.keys((await versionsHeld()) ?? {}).sort()).toEqual(
      [...all, "1.1.0", "1.2.0", "1.3.0"].sort(),
    );
  });

  test("[보안] is not a new image's that says something else than the one in use, with one warning", async () => {
    const published = () => tools(3, every);
    await after(published);
    const image = tools(4, { ...rest, "1.0.0": other });
    // One of the image's, and one of the published list that it disagrees with.
    expect(await after(published, image)).toEqual({ at: DAY(3), warnings: 2 });
    expect(await versionsHeld()).toEqual(every);
  });

  test("[보안] is held against the image's too, whatever is in use", async () => {
    await after(() => tools(3, rest), tools(1, rest));
    // Older than the one in use, so not stored; what it says counts.
    expect(
      await after(
        () => tools(4, { ...rest, "1.0.0": other }),
        tools(2, { ...rest, "1.0.0": line("1.0.0") }),
      ),
    ).toEqual({ at: DAY(3), warnings: 1 });
  });

  test("[보안] stays when it and the new one are more than a list can hold, and still takes no other in its place", async () => {
    const half = (at: number, major: number) =>
      packToolVersions({
        generated_at: DAY(at),
        tools: { just: { ...every, ...halfAListOfVersions(major) } },
      });
    const [first, second] = [half(3, 50), half(4, 51)];
    expect(unpackToolVersions(second)).not.toBeNull();
    expect(await after(() => first, tools(1, rest))).toEqual({
      at: DAY(3),
      warnings: 0,
    });
    expect(await after(() => second, tools(1, rest))).toEqual({
      at: DAY(3),
      warnings: 1,
    });
    // Still failing, so without another warning.
    await after(() => tools(5, { ...rest, "1.0.0": other }), tools(1, rest));
    expect((await versionsHeld())?.["1.0.0"]).toEqual(one);
    // And goes on to one that there is room for.
    const more = { ...every, "1.1.0": line("1.1.0") };
    expect(await after(() => tools(6, more))).toMatchObject({ at: DAY(6) });
  }, 60_000);

  test("[보안] one in use that cannot be read gives way to none, neither the image's nor a published one, and each is told", async () => {
    await after(() => tools(3, every));
    const unreadable = new TextEncoder().encode("no list");
    await db.execute(
      sql`UPDATE tool_version_list SET content = ${unreadable}, sha256 = ${"0".repeat(64)}`,
    );
    expect(
      await after(
        () => tools(5, { ...rest, "1.0.0": other }),
        tools(4, { ...rest, "1.0.0": other }),
      ),
    ).toEqual({ at: DAY(3), warnings: 2 });
    const list = await toolVersions.read(db);
    if (list === null || list === "unchanged") throw new Error("no list");
    expect(new Uint8Array(list.content)).toEqual(unreadable);
  });

  test("is looked for beside the advisory list, wherever an installation has that one", () => {
    expect(toolVersionsUrlOf(packageAdvisoriesUrlFromEnv({}))).toBe(
      "https://raw.githubusercontent.com/JeongJaeSoon/werft/tool-version-data/tool-versions-v1.gz",
    );
    expect(toolVersionsUrlOf("https://mirror.example.com/a/list.gz")).toBe(
      "https://mirror.example.com/a/tool-versions-v1.gz",
    );
  });
});

describe("the list of fetched files", () => {
  const files = (at: number, count: number) =>
    Bun.gzipSync(
      JSON.stringify({
        format: 1,
        generated_at: DAY(at),
        files: Object.fromEntries(
          Array.from({ length: count }, (_, n) => [
            `https://files.example/${n}`,
            { state: "listed", sha256: "a".repeat(64) },
          ]),
        ),
      }),
    );

  async function after(published: () => Uint8Array) {
    const { logger, records } = recordingLogger();
    const bundled = join(folder, "files.gz");
    await Bun.write(bundled, files(2, 10));
    const polling = startFetchedFiles({
      db,
      logger,
      url: "https://lists.example.invalid/files.gz",
      bundled,
      fetchList: async () => published(),
    });
    await polling.stop();
    return {
      at: (await fetchedFiles.readAt(db))?.toISOString(),
      warnings: records.filter(({ level }) => level === "warn").length,
    };
  }

  test.each([
    ["the newer one published", () => files(3, 5), 3, 0],
    ["the image's where none can be had", unreachable, 2, 1],
    ["the image's where less than half is left", () => files(3, 4), 2, 1],
    ["the image's where it is none", () => listOf(3, 5), 2, 1],
  ] as const)("is %s", async (_, published, at, warnings) => {
    expect(await after(published)).toEqual({ at: DAY(at), warnings });
  });

  test("is looked for beside the tool versions", () => {
    expect(fetchedFilesUrlOf(packageAdvisoriesUrlFromEnv({}))).toBe(
      "https://raw.githubusercontent.com/JeongJaeSoon/werft/tool-version-data/fetched-files-v1.gz",
    );
    expect(fetchedFilesUrlOf("https://mirror.example.com/a/list.gz")).toBe(
      "https://mirror.example.com/a/fetched-files-v1.gz",
    );
  });
});

test("the address is Werft's own unless another https one is set", () => {
  expect(packageAdvisoriesUrlFromEnv({})).toStartWith(
    "https://raw.githubusercontent.com/JeongJaeSoon/werft/",
  );
  const mirror = "https://mirror.example.com/list.gz";
  expect(packageAdvisoriesUrlFromEnv({ PACKAGE_ADVISORIES_URL: mirror })).toBe(
    mirror,
  );
  for (const other of ["off", "http://mirror.example.com/list.gz"]) {
    expect(() =>
      packageAdvisoriesUrlFromEnv({ PACKAGE_ADVISORIES_URL: other }),
    ).toThrow("PACKAGE_ADVISORIES_URL");
  }
});
