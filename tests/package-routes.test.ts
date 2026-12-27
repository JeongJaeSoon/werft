import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { NO_PROXY_VALUE } from "@werft-ai/contracts/execution";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import {
  type FakePackageFile,
  startFakePackageRegistry,
} from "@werft-ai/testkit/fakes/package-registry";
import {
  type CredentialProxyServer,
  startCredentialProxy,
} from "../apps/egress-proxy/src/credential.ts";
import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";
import { CredentialRelay } from "../apps/worker/src/credential-relay.ts";
import {
  packageManagerVariables,
  writePackageManagerConfig,
} from "../apps/worker/src/package-managers.ts";

/**
 * Real package managers on the configuration the worker writes, through its
 * relay and the real egress proxy, to registries served here. Each installs
 * a package whose files its registry names by a public address.
 */

const TOKEN = `wek_${randomBytes(32).toString("base64url")}`;
const REGISTRY = "registry.test";
// CI's runner has every tool asked for by this; a machine without one skips it.
const missing = (tool: string) =>
  Bun.which(tool) === null && process.env.CI === undefined;

let dir: string;
let home: string;
let origin: string;
let registry: ReturnType<typeof startFakePackageRegistry>;
let authorizer: ReturnType<typeof startFakeEgressAuthorizer>;
let proxy: CredentialProxyServer;
let relay: CredentialRelay;
const files: Record<string, FakePackageFile> = {};

async function run(
  command: string[],
  cwd: string,
  more: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  // As the engine's tools run: a forward proxy that is not the way to the
  // relay, and loopback left off it.
  const forward = "http://127.0.0.1:9";
  const child = Bun.spawn(command, {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      LANG: "en_US.UTF-8",
      HTTP_PROXY: forward,
      HTTPS_PROXY: forward,
      NO_PROXY: NO_PROXY_VALUE,
      http_proxy: forward,
      https_proxy: forward,
      no_proxy: NO_PROXY_VALUE,
      ...more,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, output: stdout + stderr };
}

async function folder(name: string): Promise<string> {
  const path = join(dir, name);
  await mkdir(path, { recursive: true });
  return path;
}

async function bytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await Bun.file(path).arrayBuffer());
}

const sha256 = (body: Uint8Array) =>
  createHash("sha256").update(body).digest("hex");

/** Python writes the archives, so no test needs a `zip` command. */
async function zip(name: string, entries: Record<string, string>) {
  const path = join(dir, name);
  const made = await run(
    [
      "python3",
      "-c",
      "import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],'w') as z:\n for n,c in json.loads(sys.argv[2]).items(): z.writestr(n,c)",
      path,
      JSON.stringify(entries),
    ],
    dir,
  );
  expect(made).toEqual({ code: 0, output: "" });
  return bytes(path);
}

async function npmPackage(name: string, tarball: string): Promise<void> {
  const root = await folder(`npm-${name.replaceAll("/", "-")}`);
  await mkdir(join(root, "package"));
  await writeFile(
    join(root, "package", "package.json"),
    JSON.stringify({ name, version: "1.0.0" }),
  );
  expect((await run(["tar", "czf", "p.tgz", "package"], root)).code).toBe(0);
  const body = await bytes(join(root, "p.tgz"));
  const scoped = name.startsWith("@");
  files[`/${scoped ? "github-npm" : "npm"}/${name}`] = {
    type: "application/json",
    body: JSON.stringify({
      name,
      "dist-tags": { latest: "1.0.0" },
      versions: {
        "1.0.0": {
          name,
          version: "1.0.0",
          dist: {
            tarball,
            integrity: `sha512-${createHash("sha512").update(body).digest("base64")}`,
          },
        },
      },
    }),
  };
  // The proxy hands GitHub's `/download/` paths on the npm route to GitHub.
  files[`/npm${new URL(tarball).pathname}`] = { body };
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "package-routes-"));
  home = await folder("home");
  registry = startFakePackageRegistry(files);
  authorizer = startFakeEgressAuthorizer(({ body }) => {
    const asked = JSON.parse(body) as Record<string, string>;
    return asked.token === TOKEN && asked.purpose === "packages"
      ? Response.json({
          session_id: "sess-packages",
          attempt_id: "att-packages",
          upstream: {
            url: `http://${REGISTRY}:${registry.port}/${asked.registry}`,
            headers: [],
          },
        })
      : new Response("no", { status: 401 });
  });
  proxy = startCredentialProxy({
    authorizer: { url: authorizer.url, token: randomBytes(24).toString("hex") },
    hostname: "127.0.0.1",
    logger: createProxyLogger("error", () => {}),
    policy: {
      allow: [],
      allowPrivate: [{ host: REGISTRY, port: registry.port }],
    },
    port: 0,
    resolve: async (host) => (host === REGISTRY ? ["127.0.0.1"] : []),
  });
  relay = new CredentialRelay(`http://127.0.0.1:${proxy.port}`);
  origin = relay.packagesOriginFor(TOKEN);
  await writePackageManagerConfig(home, origin, {
    npm: ["acme"],
    rubygems: ["acme"],
  });
});

afterAll(async () => {
  // No tool is left the token in what it wrote: configuration, caches and
  // lockfiles, the checkouts' included.
  const holding: string[] = [];
  for await (const path of new Bun.Glob("**/*").scan({ cwd: dir, dot: true })) {
    if ((await readFile(join(dir, path))).includes(TOKEN)) holding.push(path);
  }
  relay.stop();
  proxy.stop();
  authorizer.stop();
  registry.stop();
  await rm(dir, { recursive: true, force: true });
  expect(holding).toEqual([]);
});

describe("npm registries through the worker's relay", () => {
  beforeAll(async () => {
    await npmPackage(
      "relay-public",
      "https://registry.npmjs.org/relay-public/-/relay-public-1.0.0.tgz",
    );
    await npmPackage(
      "@acme/relay-private",
      "https://npm.pkg.github.com/download/@acme/relay-private/1.0.0/abc",
    );
  });

  test.skipIf(missing("npm"))(
    "npm installs a public package and a GitHub Packages one, and its lockfile names no relay address",
    async () => {
      const app = await folder("npm-app");
      await writeFile(join(app, "package.json"), '{"name":"app"}');
      const { code, output } = await run(
        [
          "npm",
          "install",
          "--no-audit",
          "--no-fund",
          "--no-update-notifier",
          "relay-public",
          "@acme/relay-private",
        ],
        app,
      );
      expect({ code, output }).toMatchObject({ code: 0 });
      for (const name of ["relay-public", "@acme/relay-private"]) {
        expect(
          JSON.parse(
            await readFile(
              join(app, "node_modules", name, "package.json"),
              "utf8",
            ),
          ),
        ).toEqual({ name, version: "1.0.0" });
      }
      expect(
        await readFile(join(app, "package-lock.json"), "utf8"),
      ).not.toMatch(/127\.0\.0\.1/);
    },
    60_000,
  );

  test.each([["npm"], ["bun"]])(
    "%s installs what a yarn.lock names at Yarn's own address",
    async (tool) => {
      if (missing(tool)) return;
      const app = await folder(`${tool}-from-yarn`);
      await writeFile(
        join(app, "package.json"),
        '{"name":"app","dependencies":{"relay-public":"^1.0.0"}}',
      );
      await writeFile(
        join(app, "yarn.lock"),
        '# yarn lockfile v1\n\n\nrelay-public@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/relay-public/-/relay-public-1.0.0.tgz"\n',
      );
      const { code, output } = await run([tool, "install"], app);
      expect({ code, output }).toMatchObject({ code: 0 });
      expect(
        await Bun.file(
          join(app, "node_modules/relay-public/package.json"),
        ).json(),
      ).toEqual({ name: "relay-public", version: "1.0.0" });
    },
    60_000,
  );

  test("Bun installs a public package, and its lockfile names no relay address", async () => {
    const app = await folder("bun-app");
    await writeFile(join(app, "package.json"), '{"name":"app"}');
    const { code, output } = await run(
      [process.execPath, "add", "relay-public"],
      app,
    );
    expect({ code, output }).toMatchObject({ code: 0 });
    expect(await readFile(join(app, "bun.lock"), "utf8")).not.toMatch(
      /127\.0\.0\.1/,
    );
  }, 60_000);
});

test.skipIf(missing("python3"))(
  "pip follows the index's file links through the worker's relay",
  async () => {
    const wheel = "relay_wheel-1.0-py3-none-any.whl";
    const body = await zip(wheel, {
      "relay_wheel.py": "",
      "relay_wheel-1.0.dist-info/METADATA":
        "Metadata-Version: 2.1\nName: relay-wheel\nVersion: 1.0\n",
      "relay_wheel-1.0.dist-info/WHEEL":
        "Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
      "relay_wheel-1.0.dist-info/RECORD": "",
    });
    files["/pypi/simple/relay-wheel/"] = {
      type: "application/vnd.pypi.simple.v1+json",
      body: JSON.stringify({
        meta: { "api-version": "1.1" },
        name: "relay-wheel",
        versions: ["1.0"],
        files: [
          {
            filename: wheel,
            url: `https://files.pythonhosted.org/packages/aa/${wheel}`,
            hashes: { sha256: sha256(body) },
            "upload-time": "2026-01-01T00:00:00Z",
          },
        ],
      }),
    };
    files[`/pypi-files/packages/aa/${wheel}`] = { body };
    const into = await folder("pip-app");
    const { code, output } = await run(
      ["python3", "-m", "pip", "download", "--no-deps", "relay-wheel==1.0"],
      into,
    );
    expect({ code, output }).toMatchObject({ code: 0 });
    expect(await Bun.file(join(into, wheel)).exists()).toBe(true);
  },
  60_000,
);

test.skipIf(missing("go"))(
  "Go downloads a module through the worker's relay",
  async () => {
    const at = "/go/example.test/relay/@v/v1.0.0";
    const mod = "module example.test/relay\n";
    files[`${at}.info`] = { body: '{"Version":"v1.0.0"}' };
    files[`${at}.mod`] = { body: mod };
    files[`${at}.zip`] = {
      body: await zip("go.zip", {
        "example.test/relay@v1.0.0/go.mod": mod,
        "example.test/relay@v1.0.0/relay.go": "package relay\n",
      }),
    };
    const app = await folder("go-app");
    await writeFile(join(app, "go.mod"), "module example.test/app\n");
    const { code, output } = await run(
      ["go", "mod", "download", "example.test/relay@v1.0.0"],
      app,
      {
        // No one can sign this module for sum.golang.org's key.
        GONOSUMDB: "example.test",
        GOENV: join(home, ".config/go/env"),
        GOMODCACHE: join(dir, "go-modules"),
        GOTOOLCHAIN: "local",
      },
    );
    expect({ code, output }).toMatchObject({ code: 0 });
    expect(
      await readFile(
        join(dir, "go-modules/example.test/relay@v1.0.0/relay.go"),
        "utf8",
      ),
    ).toBe("package relay\n");
    // Read-only, as Go leaves it unasked, a plain `rm` could not clear it.
    await rm(join(dir, "go-modules"), { recursive: true });
  },
  60_000,
);

test.skipIf(missing("cargo"))(
  "cargo fetches a crate through the worker's relay, and its lockfile names crates.io",
  async () => {
    const root = await folder("crate");
    const crate = join(root, "relay-crate-1.0.0");
    await mkdir(join(crate, "src"), { recursive: true });
    await writeFile(
      join(crate, "Cargo.toml"),
      '[package]\nname = "relay-crate"\nversion = "1.0.0"\n',
    );
    await writeFile(join(crate, "src/lib.rs"), "");
    const packed = await run(
      ["tar", "czf", "c.crate", "relay-crate-1.0.0"],
      root,
    );
    expect(packed.code).toBe(0);
    const body = await bytes(join(root, "c.crate"));
    files["/crates/re/la/relay-crate"] = {
      type: "text/plain",
      body: `${JSON.stringify({
        name: "relay-crate",
        vers: "1.0.0",
        deps: [],
        cksum: sha256(body),
        features: {},
        yanked: false,
        pubtime: "2026-01-01T00:00:00Z",
      })}\n`,
    };
    files["/crates-files/crates/relay-crate/1.0.0/download"] = { body };
    const app = await folder("cargo-app");
    await mkdir(join(app, "src"));
    await writeFile(join(app, "src/lib.rs"), "");
    await writeFile(
      join(app, "Cargo.toml"),
      '[package]\nname = "app"\nversion = "0.0.0"\n[dependencies]\nrelay-crate = "1"\n',
    );
    const { code, output } = await run(["cargo", "fetch"], app, {
      // Where the machine's rustup keeps its toolchain, HOME being the test's.
      RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), ".rustup"),
    });
    expect({ code, output }).toMatchObject({ code: 0 });
    const lock = await readFile(join(app, "Cargo.lock"), "utf8");
    expect(lock).toContain("rust-lang/crates.io-index");
    expect(lock).not.toMatch(/127\.0\.0\.1/);
  },
  60_000,
);

const POM = (artifact: string, packaging: string) =>
  `<project><modelVersion>4.0.0</modelVersion><groupId>example</groupId><artifactId>${artifact}</artifactId><version>1.0.0</version><packaging>${packaging}</packaging></project>`;

test.skipIf(missing("mvn"))(
  "Maven reads Maven Central through the worker's relay",
  async () => {
    files["/maven/example/relay-parent/1.0.0/relay-parent-1.0.0.pom"] = {
      type: "text/xml",
      body: POM("relay-parent", "pom"),
    };
    const app = await folder("maven-app");
    await writeFile(
      join(app, "pom.xml"),
      "<project><modelVersion>4.0.0</modelVersion><parent><groupId>example</groupId><artifactId>relay-parent</artifactId><version>1.0.0</version><relativePath/></parent><artifactId>app</artifactId><packaging>pom</packaging></project>",
    );
    const { code, output } = await run(["mvn", "-B", "validate"], app, {
      ...packageManagerVariables(home, origin),
      JAVA_HOME: process.env.JAVA_HOME ?? "",
    });
    expect({ code, output }).toMatchObject({ code: 0 });
    // Under the session's HOME, not the one the password file names.
    expect(
      await Bun.file(
        join(
          home,
          ".m2/repository/example/relay-parent/1.0.0/relay-parent-1.0.0.pom",
        ),
      ).exists(),
    ).toBe(true);
  },
  60_000,
);

test.skipIf(missing("gradle"))(
  "Gradle reads Maven Central through the worker's relay, by both its names",
  async () => {
    const at = "/maven/example/relay-jar/1.0.0/relay-jar-1.0.0";
    files[`${at}.pom`] = { type: "text/xml", body: POM("relay-jar", "jar") };
    files[`${at}.jar`] = { body: await zip("relay.jar", { "a.txt": "a" }) };
    for (const central of [
      "mavenCentral()",
      'maven { url = uri("https://repo1.maven.org/maven2") }',
    ]) {
      const app = await folder(`gradle-app-${central.length}`);
      await writeFile(join(app, "settings.gradle"), "");
      await writeFile(
        join(app, "build.gradle"),
        `repositories { ${central} }
configurations { relay }
dependencies { relay "example:relay-jar:1.0.0" }
tasks.register("take", Copy) { from configurations.relay; into "out" }
`,
      );
      const { code, output } = await run(
        ["gradle", "--no-daemon", "--refresh-dependencies", "take"],
        app,
        {
          ...packageManagerVariables(home, origin),
          JAVA_HOME: process.env.JAVA_HOME ?? "",
        },
      );
      expect({ code, output }).toMatchObject({ code: 0 });
      expect(
        await Bun.file(join(app, "out/relay-jar-1.0.0.jar")).exists(),
      ).toBe(true);
    }
  },
  120_000,
);

test("the checksum database Go is given answers through the worker's relay", async () => {
  files["/gosum/latest"] = { body: "go.sum database tree\n" };
  const sumdb = /^GOSUMDB=sum\.golang\.org (\S+)$/m.exec(
    await readFile(join(home, ".config/go/env"), "utf8"),
  )?.[1];
  expect(await (await fetch(`${sumdb}/latest`)).text()).toBe(
    "go.sum database tree\n",
  );
});

test.skipIf(missing("bundle"))(
  "Bundler installs a public gem and a GitHub Packages one through the worker's relay",
  async () => {
    for (const [name, base] of [
      ["relay_public", "/rubygems"],
      ["relay_private", "/github-rubygems/acme"],
    ] as const) {
      const root = await folder(`gem-${name}`);
      await writeFile(
        join(root, "g.gemspec"),
        `Gem::Specification.new { |s| s.name = "${name}"; s.version = "1.0.0"; s.summary = "x"; s.authors = ["x"] }`,
      );
      const built = await run(["gem", "build", "g.gemspec"], root);
      expect(built).toMatchObject({ code: 0 });
      const gem = await bytes(join(root, `${name}-1.0.0.gem`));
      const md5 = (text: string) =>
        createHash("md5").update(text).digest("hex");
      // Bundler checks an index file against its ETag, as rubygems.org sends it.
      const index = (body: string) => ({
        type: "text/plain",
        body,
        headers: { etag: `"${md5(body)}"` },
      });
      const info = `---\n1.0.0 |checksum:${createHash("sha256").update(gem).digest("hex")}\n`;
      files[`${base}/versions`] = index(
        `created_at: 2026-01-01T00:00:00Z\n---\n${name} 1.0.0 ${md5(info)}\n`,
      );
      files[`${base}/info/${name}`] = index(info);
      files[`${base}/gems/${name}-1.0.0.gem`] = { body: gem };
    }
    const app = await folder("bundle-app");
    await writeFile(
      join(app, "Gemfile"),
      'source "https://rubygems.org"\ngem "relay_public"\nsource("https://rubygems.pkg.github.com/acme") { gem "relay_private" }\n',
    );
    const { code, output } = await run(["bundle", "install"], app, {
      BUNDLE_PATH: join(app, "vendor"),
    });
    expect({ code, output }).toMatchObject({ code: 0 });
    const asked = registry.requests.map(({ path }) => path);
    expect(asked).toContain("/rubygems/gems/relay_public-1.0.0.gem");
    expect(asked).toContain(
      "/github-rubygems/acme/gems/relay_private-1.0.0.gem",
    );
    expect(await readFile(join(app, "Gemfile.lock"), "utf8")).not.toMatch(
      /127\.0\.0\.1/,
    );
  },
  60_000,
);
