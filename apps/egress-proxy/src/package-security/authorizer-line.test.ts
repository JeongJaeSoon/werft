import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  packAdvisoryList,
  writeAdvisoryList,
} from "@werft-ai/system/package-advisories";
import {
  type FakeAuthorizerRequest,
  startFakeEgressAuthorizer,
} from "@werft-ai/testkit/fakes/egress-authorizer";
import { createProxyLogger } from "../logger.ts";
import { startAdvisorySource } from "./advisory-source.ts";
import { createPackageAllowanceReader } from "./allowances.ts";
import { createDefaultBranchReader } from "./default-branch.ts";
import {
  createPackageHoldReporter,
  type PackageHold,
} from "./package-hold-report.ts";
import {
  createPackageInstallReporter,
  PACKAGE_INSTALLS_PER_REPORT,
} from "./package-install-report.ts";

const KEY = randomBytes(24).toString("hex");
const stops: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** What the proxy asks and tells the server of packages, at a fake one. */
function server(
  answer: (request: FakeAuthorizerRequest) => Response | Promise<Response>,
) {
  const logged: string[] = [];
  const seen: FakeAuthorizerRequest[] = [];
  const fake = startFakeEgressAuthorizer((request) => {
    seen.push(request);
    return answer(request);
  });
  stops.push(fake.stop);
  const logger = createProxyLogger("info", (line) =>
    logged.push(JSON.parse(line).message),
  );
  return {
    options: { authorizerUrl: fake.url, token: KEY, logger },
    seen,
    logged,
    async until(done: () => boolean) {
      for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(10);
      expect(done()).toBe(true);
    },
  };
}

describe("the advisory list in use", () => {
  const list = (day: string, ...names: string[]) =>
    packAdvisoryList(
      writeAdvisoryList(
        names.map((name) => ({
          ecosystem: "npm",
          name,
          id: "MAL-1",
          kind: "malicious",
          versions: ["*"],
        })),
        { generated_at: `2026-12-${day}T00:00:00Z`, sources: {} },
      ),
    );
  async function bundle(bytes: Uint8Array | null): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "advisories-"));
    stops.push(() => rm(dir, { recursive: true }));
    const path = join(dir, "list.gz");
    if (bytes !== null) await Bun.write(path, bytes);
    return path;
  }
  const start = async (
    options: Parameters<typeof startAdvisorySource>[0],
  ): Promise<(name: string) => boolean> => {
    const source = await startAdvisorySource({
      askMs: 10,
      unansweredMs: 10,
      ...options,
    });
    stops.push(source.stop);
    return (name) => source.current()?.names("npm", name) === true;
  };

  test("is the image's from the start, and stays when the server tells none", async () => {
    const { options, seen, until, logged } = server(
      () => new Response("no", { status: 500 }),
    );
    const bundled = await bundle(list("10", "bundled"));
    const names = await start({ ...options, bundled });
    expect(names("bundled")).toBe(true);
    await until(() => seen.length > 3);
    expect(names("bundled")).toBe(true);
    // Said once, not at every try.
    expect(logged).toEqual([
      "Package advisory list not told; the one in use stays",
    ]);
  });

  test("becomes the server's newer one, never an older one or something else", async () => {
    let now: Response | null = new Response(list("09", "older"));
    const { options, seen, until } = server(
      () => now?.clone() ?? new Response(null, { status: 204 }),
    );
    const bundled = await bundle(list("10", "bundled"));
    const names = await start({ ...options, bundled });
    const asked = () => {
      const from = seen.length;
      return until(() => seen.length > from + 1);
    };
    await asked();
    expect([names("bundled"), names("older")]).toEqual([true, false]);
    now = new Response("not a list");
    await asked();
    expect(names("bundled")).toBe(true);
    now = new Response(list("11", "newer"), { headers: { etag: '"n"' } });
    await until(() => names("newer"));
    expect(names("bundled")).toBe(false);
    now = null;
    await asked();
    expect(names("newer")).toBe(true);
    expect(seen.at(-1)?.headers.get("if-none-match")).toBe('"n"');
    expect(seen.at(-1)?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  test("is none, with a warning, for an image that came with none", async () => {
    const { options, logged } = server(
      () => new Response(null, { status: 204 }),
    );
    const names = await start({ ...options, bundled: await bundle(null) });
    expect(names("bundled")).toBe(false);
    expect(logged).toEqual(["No package advisory list came with this image"]);
  });
});

describe("the default branch's versions", () => {
  test("are asked once an attempt, and again a minute after no answer", async () => {
    let status = 500;
    const { options, seen } = server(() =>
      Response.json({ versions: [["npm", "a", "1.0.0", []]] }, { status }),
    );
    let now = 0;
    const read = createDefaultBranchReader({ ...options, now: () => now });
    const has = async (attempt: string) =>
      (await read("tok", attempt))?.hashesOf("npm", "a", "1.0.0") != null;
    expect(await has("att-1")).toBe(false);
    expect(await has("att-1")).toBe(false);
    expect(seen).toHaveLength(1);
    status = 200;
    now = 60_001;
    expect(await has("att-1")).toBe(true);
    now = 600_000;
    expect(await has("att-1")).toBe(true);
    expect(seen).toHaveLength(2);
    expect(await has("att-2")).toBe(true);
    expect(seen.map(({ path, body }) => [path, body])).toEqual(
      Array(3).fill(["/default-branch-versions", '{"token":"tok"}']),
    );
  });

  test("are none when the answer is not what was asked", async () => {
    for (const body of [
      {},
      { versions: [["npm", "a", "1.0.0"]] },
      { versions: [["apt", "a", "1.0.0", []]] },
      { versions: [["npm", "a", "1.0.0", [1]]] },
    ]) {
      const { options } = server(() => Response.json(body));
      expect(await createDefaultBranchReader(options)("tok", "a")).toBeNull();
    }
  });
});

describe("the versions an admin let in", () => {
  const letIn = {
    registry: "npm",
    package: "a",
    version: "1.0.0",
    reason: "known_malware" as const,
  };

  test("are asked anew for a download, and once for the listings of a moment", async () => {
    let allowances = [letIn];
    const { options, seen } = server(() => Response.json({ allowances }));
    let now = 0;
    const read = createPackageAllowanceReader({ ...options, now: () => now });
    expect(await read("tok", "listing")).toEqual([letIn]);
    allowances = [];
    expect(await read("tok", "listing")).toEqual([letIn]);
    expect(await read("tok", "download")).toEqual([]);
    expect(await read("tok", "listing")).toEqual([]);
    allowances = [letIn];
    now = 5_000;
    expect(await read("tok", "listing")).toEqual([letIn]);
    expect(seen.map(({ path, body }) => [path, body])).toEqual(
      Array(3).fill(["/package-allowances", '{"token":"tok"}']),
    );
  });

  test("are none when the server does not say, or says something else", async () => {
    for (const answer of [
      () => new Response("no", { status: 500 }),
      () => Response.json({}),
      () => Response.json({ allowances: [{ registry: "npm" }] }),
    ]) {
      const { options, logged } = server(answer);
      const read = createPackageAllowanceReader(options);
      expect(await read("tok", "download")).toEqual([]);
      expect(logged).toEqual(["Package allowances not told"]);
    }
  });
});

describe("the installs told", () => {
  const install = (version: string, attemptId = "att-1") => ({
    token: `tok-${attemptId}`,
    attemptId,
    registry: "npm",
    package: "a",
    version,
  });
  const told = (seen: FakeAuthorizerRequest[]) =>
    seen.map(({ body }) => JSON.parse(body));

  test("are gathered by session, each version once", async () => {
    const { options, seen, until } = server(
      () => new Response(null, { status: 204 }),
    );
    const report = createPackageInstallReporter({ ...options, gatheredMs: 5 });
    report(install("1.0.0"));
    report({ ...install("1.1.0"), early: "fix" });
    report(install("1.0.0"));
    report(install("1.0.0", "att-2"));
    await until(() => seen.length === 2);
    expect(told(seen)).toEqual([
      {
        token: "tok-att-1",
        packages: [
          { registry: "npm", package: "a", version: "1.0.0" },
          { registry: "npm", package: "a", version: "1.1.0", early: "fix" },
        ],
      },
      {
        token: "tok-att-2",
        packages: [{ registry: "npm", package: "a", version: "1.0.0" }],
      },
    ]);
  });

  test("are told again after a failure, and dropped when refused", async () => {
    const answers = [500, 400, 204];
    const { options, seen, until } = server(
      ({ n }) => new Response(null, { status: answers[n - 1] ?? 204 }),
    );
    const report = createPackageInstallReporter({
      ...options,
      gatheredMs: 1,
      retryMs: 1,
    });
    report(install("1.0.0"));
    await until(() => seen.length === 2);
    report(install("2.0.0"));
    await until(() => seen.length === 3);
    expect(told(seen).map(({ packages }) => packages[0].version)).toEqual([
      "1.0.0",
      "1.0.0",
      "2.0.0",
    ]);
  });

  test("go in reports of a size the server takes", async () => {
    const { options, seen, until } = server(
      () => new Response(null, { status: 204 }),
    );
    const report = createPackageInstallReporter({ ...options, gatheredMs: 1 });
    for (let i = 0; i <= PACKAGE_INSTALLS_PER_REPORT; i++) {
      report(install(`1.0.${i}`));
    }
    await until(() => seen.length === 2);
    expect(told(seen).map(({ packages }) => packages.length)).toEqual([
      PACKAGE_INSTALLS_PER_REPORT,
      1,
    ]);
  });
});

test("a malicious package's hold is told with its advisory", async () => {
  const { options, seen, until } = server(
    () => new Response(null, { status: 204 }),
  );
  const hold: PackageHold = {
    token: "tok",
    attemptId: "att-1",
    registry: "npm",
    package: "a",
    version: "*",
    advisoryId: "MAL-1",
  };
  createPackageHoldReporter(options)(hold);
  await until(() => seen.length === 1);
  expect(JSON.parse(seen[0]?.body ?? "")).toEqual({
    token: "tok",
    registry: "npm",
    package: "a",
    version: "*",
    reason: "known_malware",
    advisory_id: "MAL-1",
  });
});
