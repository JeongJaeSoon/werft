import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  type AdvisoryLine,
  type PackageEcosystem,
  packageVersionKey,
  readAdvisoryList,
  writeAdvisoryList,
} from "@werft-ai/system/package-advisories";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import {
  type FakePackageFile,
  startFakePackageRegistry,
} from "@werft-ai/testkit/fakes/package-registry";
import { startCredentialProxy } from "../credential.ts";
import { createProxyLogger } from "../logger.ts";
import { parseDefaultBranchVersions } from "./default-branch.ts";
import { ReleaseTimes } from "./package-age.ts";
import type { PackageHold } from "./package-hold-report.ts";
import type { PackageInstall } from "./package-install-report.ts";
import { createPackageReads } from "./package-reads.ts";

const TOKEN = randomBytes(24).toString("hex");
const DAY = 86_400_000;
const PYPI_JSON = "application/vnd.pypi.simple.v1+json";
const [MONTH, TWO_DAYS] = [30, 2].map(
  (days) => new Date(Date.now() - days * DAY),
);

const malicious = (
  ecosystem: PackageEcosystem,
  name: string,
  ...versions: string[]
): AdvisoryLine => ({
  ecosystem,
  name,
  id: `MAL-${name}`,
  kind: "malicious",
  versions: versions.map((version) => packageVersionKey(ecosystem, version)),
});
const fix = (
  ecosystem: PackageEcosystem,
  name: string,
  version: string,
): AdvisoryLine => ({ ecosystem, name, id: "GHSA-1", kind: "fix", version });

const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** The route in front of registries served from `files`, by `/<registry>/…`. */
function route(
  files: Record<string, FakePackageFile>,
  options: {
    advisories?: AdvisoryLine[];
    days?: number;
    defaultBranch?: unknown[] | null;
  } = {},
) {
  const registry = startFakePackageRegistry(files);
  const authorizer = startFakeEgressAuthorizer(({ body }) => {
    const asked = JSON.parse(body) as { registry: string };
    return Response.json({
      session_id: "sess",
      attempt_id: "att",
      upstream: {
        url: `http://registry.test:${registry.port}/${asked.registry}`,
        headers: [],
      },
      ...(options.days === undefined
        ? {}
        : { min_release_age_days: options.days }),
    });
  });
  const held: PackageHold[] = [];
  const installed: PackageInstall[] = [];
  let branchAsked = 0;
  const list = readAdvisoryList(
    writeAdvisoryList(options.advisories ?? [], {
      generated_at: "2026-12-01T00:00:00Z",
      sources: {},
    }),
  );
  const proxy = startCredentialProxy({
    authorizer: { url: authorizer.url, token: randomBytes(24).toString("hex") },
    hostname: "127.0.0.1",
    port: 0,
    logger: createProxyLogger("error", () => {}),
    policy: {
      allow: [],
      allowPrivate: [{ host: "registry.test", port: registry.port }],
    },
    resolve: async (host) => (host === "registry.test" ? ["127.0.0.1"] : []),
    packageAdvisories: () => list,
    defaultBranchVersions: async () => {
      branchAsked += 1;
      return parseDefaultBranchVersions({ versions: options.defaultBranch });
    },
    reportPackageHold: (hold) => held.push(hold),
    reportPackageInstall: (install) => installed.push(install),
  });
  stops.push(() => proxy.stop(), authorizer.stop, registry.stop);
  const origin = `http://127.0.0.1:${proxy.port}/packages`;
  return {
    origin,
    held,
    installed,
    branchAsked: () => branchAsked,
    seen: () => registry.requests.map(({ path }) => path),
    async get(path: string, headers: Record<string, string> = {}) {
      const response = await fetch(`${origin}${path}`, {
        headers: { authorization: `Bearer ${TOKEN}`, ...headers },
      });
      return { status: response.status, text: await response.text() };
    },
  };
}

const packument = (
  name: string,
  versions: Record<string, { at?: Date | undefined; integrity?: string }>,
): FakePackageFile => ({
  type: "application/json",
  body: JSON.stringify({
    name,
    "dist-tags": { latest: Object.keys(versions).at(-1) },
    versions: Object.fromEntries(
      Object.entries(versions).map(([version, { integrity }]) => [
        version,
        {
          name,
          version,
          dist: {
            integrity,
            tarball: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
          },
        },
      ]),
    ),
    time: Object.fromEntries(
      Object.entries(versions).map(([version, { at }]) => [
        version,
        at?.toISOString(),
      ]),
    ),
  }),
});
const FILE = { body: "file" };

const pypiFile = (name: string, at?: Date, sha256?: string) => ({
  filename: name,
  url: `https://files.pythonhosted.org/packages/ab/${name}`,
  hashes: sha256 === undefined ? {} : { sha256 },
  "upload-time": at?.toISOString(),
});
const crateLine = (name: string, vers: string, at?: Date, cksum = "") =>
  `${JSON.stringify({ name, vers, cksum, pubtime: at?.toISOString() })}\n`;

// demo 1.0.0 is good and 1.1.0 is not; every version of evil is.
const REGISTRIES: Record<
  string,
  {
    ecosystem: PackageEcosystem;
    name: string;
    evil: string;
    files: Record<string, FakePackageFile>;
    listing: { path: string; evil: string; headers?: Record<string, string> };
    good: string;
    bad: string;
    evilFile: string;
  }
> = {
  npm: {
    ecosystem: "npm",
    name: "demo",
    evil: "evil",
    files: {
      "/npm/demo": packument("demo", { "1.0.0": {}, "1.1.0": {} }),
      "/npm/demo/-/demo-1.0.0.tgz": FILE,
    },
    listing: { path: "/npm/demo", evil: "/npm/evil" },
    good: "/npm/demo/-/demo-1.0.0.tgz",
    bad: "/npm/demo/-/demo-1.1.0.tgz",
    evilFile: "/npm/evil/-/evil-9.0.0.tgz",
  },
  pypi: {
    ecosystem: "PyPI",
    name: "demo",
    evil: "evil",
    files: {
      "/pypi/simple/demo/": {
        type: PYPI_JSON,
        body: JSON.stringify({
          files: [pypiFile("demo-1.0.0.tar.gz"), pypiFile("demo-1.1.tar.gz")],
        }),
      },
      "/pypi-files/packages/ab/demo-1.0.0.tar.gz": FILE,
    },
    listing: { path: "/pypi/simple/demo/", evil: "/pypi/simple/Evil/" },
    good: "/pypi-files/packages/ab/demo-1.0.0.tar.gz",
    bad: "/pypi-files/packages/ab/demo-1.1.tar.gz",
    evilFile: "/pypi-files/packages/ab/evil-9.0-py3-none-any.whl",
  },
  go: {
    ecosystem: "Go",
    name: "example.com/Demo",
    evil: "example.com/evil",
    files: {
      "/go/example.com/!demo/@v/list": { body: "v1.0.0\nv1.1.0\n" },
      "/go/example.com/!demo/@v/v1.0.0.zip": FILE,
    },
    listing: {
      path: "/go/example.com/!demo/@v/list",
      evil: "/go/example.com/evil/@latest",
    },
    good: "/go/example.com/!demo/@v/v1.0.0.zip",
    bad: "/go/example.com/!demo/@v/v1.1.0.info",
    evilFile: "/go/example.com/evil/@v/v9.0.0.zip",
  },
  rubygems: {
    ecosystem: "RubyGems",
    name: "demo",
    evil: "evil",
    files: {
      "/rubygems/info/demo": {
        body: "---\n1.0.0 |checksum:aa\n1.1.0-java |checksum:bb\n",
      },
      "/rubygems/gems/demo-1.0.0.gem": FILE,
    },
    listing: { path: "/rubygems/info/demo", evil: "/rubygems/info/evil" },
    good: "/rubygems/gems/demo-1.0.0.gem",
    bad: "/rubygems/gems/demo-1.1.0-java.gem",
    evilFile: "/rubygems/gems/evil-9.0.0.gem",
  },
  crates: {
    ecosystem: "crates.io",
    name: "demo",
    evil: "evil",
    files: {
      "/crates/de/mo/demo": {
        body: crateLine("demo", "1.0.0") + crateLine("demo", "1.1.0"),
      },
      "/crates-files/crates/demo/1.0.0/download": FILE,
    },
    listing: { path: "/crates/de/mo/demo", evil: "/crates/ev/il/evil" },
    good: "/crates-files/crates/demo/1.0.0/download",
    bad: "/crates-files/crates/demo/1.1.0/download",
    evilFile: "/crates-files/crates/evil/9.0.0/download",
  },
  maven: {
    ecosystem: "Maven",
    name: "org.example:demo",
    evil: "org.example:evil",
    files: {
      "/maven/org/example/demo/1.0.0/demo-1.0.0.jar": FILE,
    },
    listing: {
      path: "",
      evil: "/maven/org/example/evil/maven-metadata.xml",
    },
    good: "/maven/org/example/demo/1.0.0/demo-1.0.0.jar",
    bad: "/maven/org/example/demo/1.1.0/demo-1.1.0.pom",
    evilFile: "/maven/org/example/evil/9.0.0/evil-9.0.0.jar",
  },
};

describe("a version known to be malicious, with no wait set", () => {
  for (const [registry, about] of Object.entries(REGISTRIES)) {
    const { ecosystem, name, evil, files, listing, good, bad, evilFile } =
      about;
    const served = () =>
      route(files, {
        advisories: [
          malicious(ecosystem, name, "1.1.0"),
          malicious(ecosystem, evil, "*"),
        ],
      });

    if (listing.path !== "") {
      test(`${registry}: is left out of the listing`, async () => {
        const { get } = served();
        const listed = await get(listing.path);
        expect(listed.status).toBe(200);
        expect(listed.text).toContain("1.0.0");
        expect(listed.text).not.toContain("1.1");
      });
    }

    test(`${registry}: is refused before the registry is asked, and the rest installs`, async () => {
      const { get, held, installed, seen } = served();
      const refused = await get(bad);
      expect(refused.status).toBe(403);
      expect(refused.text).toMatch(
        /@v?1\.1(\.0)?(-java)? is known to be malicious \(MAL-.+\) and is not installed here\. Use another version, or another package/,
      );
      expect(seen()).toEqual([]);
      expect(held).toEqual([
        {
          token: TOKEN,
          attemptId: "att",
          registry,
          package: name,
          version: expect.stringContaining("1.1"),
          advisoryId: `MAL-${name}`,
        },
      ]);
      expect(await get(good)).toEqual({ status: 200, text: "file" });
      expect(installed).toEqual([
        {
          token: TOKEN,
          attemptId: "att",
          registry,
          package: name,
          version: expect.stringMatching(/^v?1\.0\.0$/),
          early: undefined,
        },
      ]);
    });

    test(`${registry}: every version of a package that is malicious whole is refused, listing and file`, async () => {
      const { get, held, seen } = served();
      const [listed, file] = [await get(listing.evil), await get(evilFile)];
      expect([listed.status, file.status]).toEqual([403, 403]);
      expect(listed.text).toContain(
        `Every version of ${evil} is known to be malicious (MAL-${evil}) and is not installed here. Use another package`,
      );
      expect(file.text).toContain("so use another package");
      expect(held.map(({ version }) => version)).toEqual([
        "*",
        expect.stringMatching(/^v?9\.0/),
      ]);
      expect(seen()).toEqual([]);
    });
  }

  test("npm: a tag or version document that names it is refused", async () => {
    const { get } = route(
      {
        "/npm/demo/latest": {
          body: JSON.stringify({ name: "demo", version: "1.1.0" }),
        },
      },
      { advisories: [malicious("npm", "demo", "1.1.0")] },
    );
    expect(await get("/npm/demo/latest")).toMatchObject({
      status: 403,
      text: expect.stringContaining("demo@1.1.0 is known to be malicious"),
    });
  });

  test("Go: a branch's .info that names it is refused", async () => {
    const { get } = route(
      {
        "/go/example.com/m/@v/main.info": {
          body: JSON.stringify({
            Version: "v1.1.0",
            Time: MONTH?.toISOString(),
          }),
        },
      },
      { advisories: [malicious("Go", "example.com/m", "1.1.0")] },
    );
    expect(await get("/go/example.com/m/@v/main.info")).toMatchObject({
      status: 403,
      text: expect.stringContaining("v1.1.0 is known to be malicious"),
    });
  });

  test("PyPI: its links leave the HTML index too", async () => {
    const link = (file: string) =>
      `<a href="https://files.pythonhosted.org/packages/ab/${file}">${file}</a>`;
    const { get } = route(
      {
        "/pypi/simple/demo/": {
          type: "text/html",
          body: link("demo-1.0.tar.gz") + link("demo-1.1.0.tar.gz"),
        },
      },
      { advisories: [malicious("PyPI", "demo", "1.1")] },
    );
    const { text } = await get("/pypi/simple/demo/");
    expect(text).toContain("demo-1.0.tar.gz");
    expect(text).not.toContain("1.1.0");
  });

  test("a package of the same name on a private registry is not it", async () => {
    const { get, held, installed } = route(
      { "/github-npm/evil/-/evil-1.0.0.tgz": FILE },
      { advisories: [malicious("npm", "evil", "*")] },
    );
    expect(await get("/github-npm/evil/-/evil-1.0.0.tgz")).toEqual({
      status: 200,
      text: "file",
    });
    expect([...held, ...installed]).toEqual([]);
  });

  test("a listing the list names nothing of is relayed as the registry sent it", async () => {
    const { get } = route({
      "/npm/other": { body: "not even a document" },
    });
    expect(await get("/npm/other")).toEqual({
      status: 200,
      text: "not even a document",
    });
  });
});

const integrityOf = (byte: string) =>
  `sha512-${Buffer.from(byte.repeat(64)).toString("base64")}`;
const hashOf = (byte: string) =>
  `sha512:${Buffer.from(byte.repeat(64)).toString("hex")}`;

describe("a young version", () => {
  const files = {
    "/npm/demo": packument("demo", {
      "1.0.0": { at: MONTH },
      "1.0.1": { at: TWO_DAYS, integrity: integrityOf("a") },
      "1.0.2": { at: TWO_DAYS, integrity: integrityOf("b") },
    }),
    "/npm/demo/-/demo-1.0.1.tgz": FILE,
    "/npm/demo/-/demo-1.0.2.tgz": FILE,
  };
  const versionsOf = (text: string) => Object.keys(JSON.parse(text).versions);

  test("that is exactly a serious vulnerability's fix is given and marked; the next one waits", async () => {
    const { get, installed } = route(files, {
      days: 7,
      advisories: [fix("npm", "demo", "1.0.1")],
    });
    expect(versionsOf((await get("/npm/demo")).text)).toEqual([
      "1.0.0",
      "1.0.1",
    ]);
    expect((await get("/npm/demo/-/demo-1.0.1.tgz")).status).toBe(200);
    expect(await get("/npm/demo/-/demo-1.0.2.tgz")).toMatchObject({
      status: 403,
      text: expect.stringContaining("demo@1.0.2 was published"),
    });
    expect(installed).toMatchObject([{ version: "1.0.1", early: "fix" }]);
  });

  test("in the default branch's lockfile is given and marked; the next one waits", async () => {
    const { get, installed } = route(files, {
      days: 7,
      defaultBranch: [["npm", "demo", "1.0.1", [hashOf("a")]]],
    });
    expect(versionsOf((await get("/npm/demo")).text)).toEqual([
      "1.0.0",
      "1.0.1",
    ]);
    expect((await get("/npm/demo/-/demo-1.0.1.tgz")).status).toBe(200);
    expect((await get("/npm/demo/-/demo-1.0.2.tgz")).status).toBe(403);
    expect(installed).toMatchObject([{ version: "1.0.1", early: "lockfile" }]);
  });

  test("whose hash is not the lockfile's waits", async () => {
    const { get } = route(files, {
      days: 7,
      defaultBranch: [["npm", "demo", "1.0.1", [hashOf("c")]]],
    });
    expect(versionsOf((await get("/npm/demo")).text)).toEqual(["1.0.0"]);
    expect((await get("/npm/demo/-/demo-1.0.1.tgz")).status).toBe(403);
  });

  test("waits when the server tells nothing of the default branch", async () => {
    const { get } = route(files, { days: 7, defaultBranch: null });
    expect((await get("/npm/demo/-/demo-1.0.1.tgz")).status).toBe(403);
  });

  test("that is malicious is refused though it is a fix and in the lockfile", async () => {
    const { get, installed } = route(files, {
      days: 7,
      advisories: [
        malicious("npm", "demo", "1.0.1"),
        fix("npm", "demo", "1.0.1"),
      ],
      defaultBranch: [["npm", "demo", "1.0.1", []]],
    });
    expect(versionsOf((await get("/npm/demo")).text)).toEqual(["1.0.0"]);
    expect((await get("/npm/demo/-/demo-1.0.1.tgz")).text).toContain(
      "is known to be malicious",
    );
    expect(installed).toEqual([]);
  });

  test("alone makes the server be asked for the default branch", async () => {
    const { get, branchAsked } = route(
      {
        "/npm/old": packument("old", { "1.0.0": { at: MONTH } }),
        ...files,
      },
      { days: 7 },
    );
    await get("/npm/old");
    expect(branchAsked()).toBe(0);
    await get("/npm/demo");
    expect(branchAsked()).toBeGreaterThan(0);
  });

  const no = { status: 403, reason: "not to be dialled" } as const;
  test.each([
    ["refusal", { refusal: () => no }],
    ["own", { own: () => no }],
    ["installation", { installation: () => no }],
  ])(
    "[보안] an index that may not be dialled by the time it is asked (%s) is not asked, and its file not given",
    async (_, late) => {
      let sent = 0;
      const upstream = new URL("https://pypi.test");
      const grant = { upstream, headers: [], logFields: {} } as never;
      const own = {
        upstream,
        at: { address: "192.0.2.1", host: "pypi.test", port: 443 },
        grant,
      };
      const reads = createPackageReads(
        {
          logger: createProxyLogger("error", () => {}),
          releaseTimes: new ReleaseTimes(),
          reply: (status, message) => new Response(message, { status }),
          send: async () => {
            sent += 1;
            return new Response(null, { status: 404 });
          },
        },
        {},
      );
      const exchange = reads.begin({
        registry: "pypi-files",
        path: "/packages/ab/demo-1.0.tar.gz",
        request: new Request("http://proxy.test/packages/pypi-files/"),
        days: 7,
        fields: {},
        session: {
          onRefused: () => {},
          onInstalled: () => {},
          defaultBranch: async () => null,
          registryAt: async () => ({ ...own, at: { ...own.at, ...late } }),
        },
      });
      if (exchange === null || exchange instanceof Response) {
        throw new Error("not judged");
      }
      const answer = await exchange.answer(
        new Response("file"),
        new Headers(),
        own,
        AbortSignal.timeout(5_000),
      );
      expect([answer?.status, sent]).toEqual([502, 0]);
    },
  );

  test("PyPI: a lockfile's hash lets through its own file alone", async () => {
    const [sha, other] = ["a".repeat(64), "b".repeat(64)];
    const { get } = route(
      {
        "/pypi/simple/demo/": {
          type: PYPI_JSON,
          body: JSON.stringify({
            files: [
              pypiFile("demo-1.0.tar.gz", TWO_DAYS, sha),
              pypiFile("demo-1.0-py3-none-any.whl", TWO_DAYS, other),
            ],
          }),
        },
        "/pypi-files/packages/ab/demo-1.0.tar.gz": FILE,
        "/pypi-files/packages/ab/demo-1.0-py3-none-any.whl": FILE,
      },
      {
        days: 7,
        defaultBranch: [["PyPI", "demo", "1.0", [`sha256:${sha}`]]],
      },
    );
    const { text } = await get("/pypi/simple/demo/");
    expect(
      JSON.parse(text).files.map((file: { filename: string }) => file.filename),
    ).toEqual(["demo-1.0.tar.gz"]);
    const at = "/pypi-files/packages/ab";
    expect((await get(`${at}/demo-1.0.tar.gz`)).status).toBe(200);
    expect((await get(`${at}/demo-1.0-py3-none-any.whl`)).status).toBe(403);
  });
});

describe("crates.io", () => {
  const files = {
    "/crates/de/mo/demo": {
      body:
        crateLine("demo", "1.0.0", MONTH) +
        crateLine("demo", "1.1.0", TWO_DAYS) +
        crateLine("demo", "1.2.0"),
    },
    "/crates-files/crates/demo/1.0.0/download": FILE,
    "/crates-files/crates/demo/1.1.0/download": FILE,
    "/crates-files/crates/demo/1.2.0/download": FILE,
  };

  test("cargo is told to download through the route", async () => {
    const { get, origin, seen } = route({});
    const { text } = await get("/crates/config.json");
    expect(JSON.parse(text)).toEqual({ dl: `${origin}/crates-files/crates` });
    expect(seen()).toEqual([]);
  });

  test("a young version, and one with no time, leave the index and are refused, their times read there", async () => {
    const { get } = route(files, { days: 7 });
    expect((await get("/crates/de/mo/demo")).text).toBe(
      crateLine("demo", "1.0.0", MONTH),
    );
    const fresh = route(files, { days: 7 });
    const at = (version: string) =>
      fresh.get(`/crates-files/crates/demo/${version}/download`);
    expect((await at("1.0.0")).status).toBe(200);
    expect(await at("1.1.0")).toMatchObject({
      status: 403,
      text: expect.stringContaining("demo@1.1.0 was published"),
    });
    expect((await at("1.2.0")).status).toBe(502);
  });
});

describe("Maven Central", () => {
  const jar = (at?: Date): FakePackageFile => ({
    body: "jar",
    ...(at === undefined
      ? {}
      : { headers: { "last-modified": at.toUTCString() } }),
  });
  const at = (version: string, file = "jar") =>
    `/maven/org/example/demo/${version}/demo-${version}.${file}`;

  test("a file is judged by when it was stored, and refused when that is not told", async () => {
    const { get, held } = route(
      {
        [at("1.0")]: jar(MONTH),
        [at("1.1")]: jar(TWO_DAYS),
        [at("1.1", "pom")]: jar(TWO_DAYS),
        [at("1.2")]: jar(),
      },
      { days: 7 },
    );
    expect((await get(at("1.0"))).status).toBe(200);
    expect(await get(at("1.1"))).toMatchObject({
      status: 403,
      text: expect.stringContaining("org.example:demo@1.1 was published"),
    });
    expect((await get(at("1.1", "pom"))).status).toBe(403);
    expect((await get(at("1.2"))).status).toBe(502);
    expect(held).toHaveLength(2);
  });

  test("its metadata is relayed as it is", async () => {
    const path = "/maven/org/example/demo/maven-metadata.xml";
    const { get } = route({ [path]: { body: "<metadata/>" } }, { days: 7 });
    expect(await get(path)).toEqual({ status: 200, text: "<metadata/>" });
  });
});

test("pnpm's tarball addresses are on the route, wait or no wait", async () => {
  const { get, origin } = route({
    "/npm/demo": packument("demo", { "1.0.0": {} }),
  });
  const { text } = await get("/npm/demo", { "user-agent": "pnpm/10.18.0" });
  expect(JSON.parse(text).versions["1.0.0"].dist.tarball).toBe(
    `${origin}/npm/demo/-/demo-1.0.0.tgz`,
  );
});

test("what is no package file is not recorded as an install, nor a HEAD", async () => {
  const mod = "/go/example.com/m/@v/v1.0.0.mod";
  const zip = "/go/example.com/m/@v/v1.0.0.zip";
  const { get, installed, origin } = route({ [mod]: FILE, [zip]: FILE });
  await get(mod);
  await fetch(`${origin}${zip}`, {
    method: "HEAD",
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  expect(installed).toEqual([]);
  await get(zip);
  expect(installed).toHaveLength(1);
});
