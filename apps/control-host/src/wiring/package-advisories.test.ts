import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { readPackageAdvisoryListAt } from "@werft-ai/db/package-security";
import {
  packAdvisoryList,
  writeAdvisoryList,
} from "@werft-ai/system/package-advisories";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { recordingLogger } from "../testing/listener-refusal.ts";
import {
  packageAdvisoriesUrlFromEnv,
  startPackageAdvisories,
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
  await polling.stop();
  return {
    fetched,
    at: (await readPackageAdvisoryListAt(db))?.toISOString() ?? null,
    warnings: records.filter(({ level }) => level === "warn").length,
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
  let sent = 0;
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(
        new ReadableStream({
          pull(stream) {
            sent += 1;
            stream.enqueue(new Uint8Array(1024 * 1024));
          },
        }),
      ),
  });
  try {
    expect(
      await pass({ bundled: listOf(2, 20), url: server.url.href }),
    ).toEqual({ fetched: 0, at: DAY(2), warnings: 1 });
    expect(sent).toBeLessThan(200);
  } finally {
    await server.stop(true);
  }
}, 20_000);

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
