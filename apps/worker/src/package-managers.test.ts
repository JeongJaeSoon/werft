import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakePackageRegistry } from "@werft-ai/testkit/fakes/package-registry";
import { CredentialRelay } from "./credential-relay.ts";
import {
  installedUv,
  PACKAGE_DIRECTORIES,
  PACKAGE_MANAGER_FILES,
  packageManagerFiles,
  packageManagerVariables,
  placePackageDirectories,
  releasePackageDirectories,
  temporaryDirectory,
  uvConfiguration,
  writePackageManagerConfig,
} from "./package-managers.ts";
import { sweepWorkerScratch } from "./workspace.ts";

const RELAY = "http://127.0.0.1:41000";
const HOME = "/home/worker";

describe("packageManagerFiles", () => {
  const files = packageManagerFiles(RELAY);

  test("npm reads the relay as its registry, and asks it for no version of its own", () => {
    expect(files.npm).toBe(
      "registry=http://127.0.0.1:41000/packages/npm/\nupdate-notifier=false\n",
    );
  });

  test("Bundler mirrors rubygems.org to the relay", () => {
    expect(files.bundler).toContain(
      'BUNDLE_MIRROR__HTTPS://RUBYGEMS__ORG/: "http://127.0.0.1:41000/packages/rubygems"',
    );
  });

  test("Go has one proxy and no direct, and its checksum database goes through the relay", () => {
    const env = Object.fromEntries(
      files.go
        .trim()
        .split("\n")
        .map((line) => [
          line.slice(0, line.indexOf("=")),
          line.slice(line.indexOf("=") + 1),
        ]),
    );
    expect(env).toEqual({
      GOPROXY: "http://127.0.0.1:41000/packages/go",
      GOSUMDB: "sum.golang.org http://127.0.0.1:41000/packages/gosum",
      GOFLAGS: "-mod=readonly -modcacherw",
    });
  });

  test("the session's own modules skip the proxy and the checksum database", () => {
    const go = packageManagerFiles(RELAY, undefined, [
      "github.com/o/a",
      "github.com/o/b",
    ]).go.split("\n");
    expect(go).toContain("GOPRIVATE=github.com/o/a,github.com/o/b");
    expect(go).toContain("GOPROXY=http://127.0.0.1:41000/packages/go");
  });

  test("pip reads PyPI's index through the relay, and installs for the user without being asked to", () => {
    expect(files.pip).toBe(
      "[global]\nindex-url = http://127.0.0.1:41000/packages/pypi/simple/\nbreak-system-packages = true\n",
    );
  });

  test("Yarn 2 and later read npm through the relay, which is no TLS address", () => {
    expect(Bun.YAML.parse(files.yarn)).toEqual({
      npmRegistryServer: "http://127.0.0.1:41000/packages/npm",
      unsafeHttpWhitelist: ["127.0.0.1"],
    });
  });

  test("cargo replaces crates.io by the relay's sparse index", () => {
    expect(Bun.TOML.parse(files.cargo)).toEqual({
      source: {
        "crates-io": { "replace-with": "werft" },
        werft: {
          registry: "sparse+http://127.0.0.1:41000/packages/crates/",
        },
      },
    });
  });

  test("Maven mirrors Central alone, and Gradle sends each of Central's names to the relay", () => {
    expect(files.maven).toContain("<mirrorOf>central</mirrorOf>");
    expect(files.maven).toContain(
      "<url>http://127.0.0.1:41000/packages/maven/</url>",
    );
    expect(files.gradle).toContain(
      'def route = "http://127.0.0.1:41000/packages/maven/"',
    );
    // Groovy reads each doubled backslash as one.
    const central = new RegExp(
      (/ central = ~'(.+)'/.exec(files.gradle)?.[1] ?? "").replaceAll(
        "\\\\",
        "\\",
      ),
    );
    for (const host of [
      "repo.maven.apache.org",
      "repo.apache.maven.org",
      "repo1.maven.org",
      "maven-central.storage.googleapis.com",
      "maven-central.storage-download.googleapis.com",
      "maven-central-asia.storage.googleapis.com",
      "maven-central-asia.storage-download.googleapis.com",
      "maven-central-eu.storage.googleapis.com",
      "maven-central-eu.storage-download.googleapis.com",
    ]) {
      expect([host, central.test(`https://${host}/maven2/`)]).toEqual([
        host,
        true,
      ]);
    }
    expect(central.test("https://maven.example.com/maven2/")).toBe(false);
    expect(central.test("https://repo1xmaven.org/maven2/")).toBe(false);
  });

  test("Java programs are told the session's home, a repository's own Maven options kept", () => {
    const shell = Bun.spawnSync(
      ["sh", "-c", `${files.mavenrc}printf %s "$MAVEN_OPTS"`],
      { env: { HOME, MAVEN_OPTS: "-Xmx1g" } },
    );
    expect(shell.stdout.toString()).toBe("-Xmx1g -Duser.home=/home/worker");
    expect(packageManagerVariables(HOME, RELAY)).toEqual({
      GRADLE_USER_HOME: "/home/worker/.gradle",
      MVNW_REPOURL: "http://127.0.0.1:41000/packages/maven",
    });
  });

  test("GitHub owners send their scopes and Gemfile sources to the GitHub routes", () => {
    const github = packageManagerFiles(RELAY, {
      npm: ["acme", "acme-labs"],
      rubygems: ["acme"],
    });
    expect(github.npm).toBe(
      [
        "registry=http://127.0.0.1:41000/packages/npm/",
        "update-notifier=false",
        "replace-registry-host=always",
        "@acme:registry=http://127.0.0.1:41000/packages/github-npm/",
        "@acme-labs:registry=http://127.0.0.1:41000/packages/github-npm/",
        "",
      ].join("\n"),
    );
    expect(github.bundler).toContain(
      'BUNDLE_MIRROR__HTTPS://RUBYGEMS__PKG__GITHUB__COM/ACME/: "http://127.0.0.1:41000/packages/github-rubygems/acme"',
    );
  });
});

describe("the files and directories under HOME", () => {
  let base: string;
  let home: string;
  let workspace: string;
  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "package-managers-")));
    home = join(base, "home");
    workspace = join(base, "workspace");
    await mkdir(home);
    await mkdir(join(workspace, ".git", "objects"), { recursive: true });
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  test("what is downloaded, built and installed goes to the workspace volume, inside .git, where no capture takes it", async () => {
    await placePackageDirectories(home, workspace);
    for (const name of PACKAGE_DIRECTORIES) {
      await writeFile(join(home, name, "download"), name);
      expect(await realpath(join(home, name))).toStartWith(
        join(workspace, ".git", "werft-packages-"),
      );
    }
    expect(await realpath(temporaryDirectory(home))).toStartWith(
      join(workspace, ".git", "werft-packages-"),
    );

    // The next worker on the volume removes it all before it places its own,
    // Go's read-only modules included.
    const module = join(home, "go", "pkg", "module@v1");
    await mkdir(module, { recursive: true });
    await writeFile(join(module, "m.go"), "package m\n", { mode: 0o444 });
    await chmod(module, 0o555);
    await sweepWorkerScratch(workspace);
    expect(await readdir(join(workspace, ".git"))).toEqual(["objects"]);
    await placePackageDirectories(home, workspace);
    expect(await readdir(join(home, ".npm"))).toEqual([]);
  });

  test("released, what is left on the volume goes with a plain rm, as an earlier version's worker removes it", async () => {
    await placePackageDirectories(home, workspace);
    const cache = join(home, "go", "pkg", "mod");
    const module = join(cache, "module@v1");
    await mkdir(join(module, "inner"), { recursive: true });
    await writeFile(join(module, "inner", "m.go"), "", { mode: 0o444 });
    const outside = join(base, "outside");
    await mkdir(outside);
    await chmod(outside, 0o555);
    await symlink(outside, join(cache, "link"));
    for (const path of [join(module, "inner"), module, cache]) {
      await chmod(path, 0o555);
    }

    await releasePackageDirectories(workspace);
    for (const name of await readdir(join(workspace, ".git"))) {
      await rm(join(workspace, ".git", name), { recursive: true });
    }
    expect(await readdir(join(workspace, ".git"))).toEqual([]);
    expect((await stat(outside)).mode & 0o777).toBe(0o555);

    await rm(join(workspace, ".git"), { recursive: true });
    await releasePackageDirectories(workspace);
  });

  test("a workspace without .git, and a directory already in HOME, stay as they are, and the session still has a TMPDIR", async () => {
    await rm(join(workspace, ".git"), { recursive: true });
    await placePackageDirectories(home, workspace);
    expect(await readdir(workspace)).toEqual([]);
    const temporary = temporaryDirectory(home);
    expect(await realpath(temporary)).toBe(temporary);

    await mkdir(join(workspace, ".git"));
    await placePackageDirectories(home, workspace);
    expect(await realpath(temporary)).toBe(temporary);
    expect(await realpath(join(home, ".npm"))).not.toBe(join(home, ".npm"));
  });

  test("links that cannot be made still leave the session a TMPDIR", async () => {
    // A file where a link's folder should be.
    await writeFile(join(home, ".cargo"), "");
    await expect(placePackageDirectories(home, workspace)).rejects.toThrow();
    expect((await stat(temporaryDirectory(home))).isDirectory()).toBe(true);
  });

  test("replaces each file under HOME, an earlier address gone, readable by the worker alone", async () => {
    await writePackageManagerConfig(home, "http://127.0.0.1:40999");
    await writePackageManagerConfig(home, RELAY);
    const { mavenrc, ...addressed } = PACKAGE_MANAGER_FILES;
    expect((await stat(join(home, mavenrc))).mode & 0o777).toBe(0o600);
    for (const relative of Object.values(addressed)) {
      const path = join(home, relative);
      const written = await readFile(path, "utf8");
      expect(written).toContain(RELAY);
      expect(written).not.toContain("40999");
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  });
});

describe("uv's configuration", () => {
  let home: string;
  const file = () => join(home, ".config/uv/uv.toml");
  const there = () => Bun.file(file()).exists();
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "uv-configuration-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("sends PyPI's index and files to the relay, for no uv yet and for one that reads it", async () => {
    for (const installed of [null, "0.13.13", "0.14.0", "1.0.0"]) {
      await rm(file(), { force: true });
      await uvConfiguration(home, installed).write(RELAY);
      expect(Bun.TOML.parse(await readFile(file(), "utf8"))).toEqual({
        "preview-features": ["proxy-index"],
        "proxy-index": [
          {
            name: "werft",
            url: `${RELAY}/packages/pypi/simple/`,
            "artifact-base-url": `${RELAY}/packages/pypi-files/packages/`,
            "proxy-for": "https://pypi.org/simple",
          },
        ],
      });
    }
  });

  test("is gone while the uv in the session is one that would stop at it", async () => {
    const uv = uvConfiguration(home, "0.13.12");
    await uv.write(RELAY);
    expect(await there()).toBe(false);
    await uv.downloaded("uv-0.13.13-py3-none-manylinux_2_17_x86_64.whl");
    expect(await there()).toBe(true);
    // Written again as a repository is attached: what came in still counts.
    await uv.write(RELAY);
    expect(await there()).toBe(true);
    await uv.downloaded("uv-0.9.30.tar.gz");
    expect(await there()).toBe(false);
    await uv.write(RELAY);
    expect(await there()).toBe(false);
  });

  test("no other file changes it", async () => {
    const uv = uvConfiguration(home, null);
    await uv.write(RELAY);
    for (const name of [
      "uv-0.9.30-py3-none-any.whl.metadata",
      "uv_build-0.9.30-py3-none-any.whl",
      "uvicorn-0.9.30-py3-none-any.whl",
      "uv-extra-0.9.30.tar.gz",
    ]) {
      await uv.downloaded(name);
      expect([name, await there()]).toEqual([name, true]);
    }
  });

  test("the image's uv is the one its PATH finds", async () => {
    const bin = join(home, "bin");
    expect(await installedUv(bin)).toBeNull();
    expect(await installedUv(undefined)).toBeNull();
    await mkdir(bin);
    await writeFile(
      join(bin, "uv"),
      "#!/bin/sh\necho 'uv 0.8.1 (abc 2026)'\n",
      {
        mode: 0o755,
      },
    );
    expect(await installedUv(bin)).toBe("0.8.1");
  });
});

describe("the relay's packages route", () => {
  const fixture = () => randomBytes(32).toString("base64url");
  let proxy: ReturnType<typeof startFakePackageRegistry>;
  let relay: CredentialRelay;
  beforeEach(() => {
    proxy = startFakePackageRegistry({
      "/packages/rubygems/info/rake": {
        body: "rake",
        headers: { digest: "sha-256=x", etag: '"v1"', "set-cookie": "a=b" },
      },
    });
    relay = new CredentialRelay(`http://127.0.0.1:${proxy.port}`);
  });
  afterEach(() => {
    relay.stop();
    proxy.stop();
  });

  test("reads with the packages token in place of the caller's, on loopback alone", async () => {
    const token = fixture();
    const origin = relay.packagesOriginFor(token);
    expect(new URL(origin).hostname).toBe("127.0.0.1");
    const answer = await fetch(`${origin}/packages/rubygems/info/rake`, {
      headers: { authorization: "Bearer caller", "user-agent": "Bun/1" },
    });
    expect(await answer.text()).toBe("rake");
    // What Bundler checks an index file by, and nothing of a session's.
    expect(answer.headers.get("digest")).toBe("sha-256=x");
    expect(answer.headers.get("set-cookie")).toBeNull();
    const again = await fetch(`${origin}/packages/rubygems/info/rake`, {
      headers: { "if-none-match": answer.headers.get("etag") ?? "" },
    });
    expect(again.status).toBe(304);
    const [first] = proxy.requests;
    expect(first?.headers.get("authorization") === `Bearer ${token}`).toBe(
      true,
    );
    // The proxy fits npm's document to Bun by it.
    expect(first?.headers.get("user-agent")).toBe("Bun/1");
  });

  test("names a PyPI file it passes on before its bytes, and nothing else", async () => {
    const pypi = startFakePackageRegistry({
      "/packages/pypi-files/packages/aa/uv-1.0.0.tar.gz": { body: "uv" },
      "/packages/npm/uv-1.0.0.tar.gz": { body: "other" },
    });
    const named: string[] = [];
    const told = new CredentialRelay(
      `http://127.0.0.1:${pypi.port}`,
      undefined,
      async (name) => void named.push(name),
    );
    try {
      const origin = told.packagesOriginFor(fixture());
      const file = `${origin}/packages/pypi-files/packages/aa/uv-1.0.0.tar.gz`;
      await fetch(file, { method: "HEAD" });
      await fetch(`${origin}/packages/npm/uv-1.0.0.tar.gz`);
      await fetch(`${origin}/packages/pypi-files/packages/aa/uv-2.0.0.tar.gz`);
      expect(named).toEqual([]);
      await fetch(file);
      expect(named).toEqual(["uv-1.0.0.tar.gz"]);
    } finally {
      told.stop();
      pypi.stop();
    }
  });

  test("takes no method but GET and HEAD, and no path outside the route", async () => {
    const origin = relay.packagesOriginFor(fixture());
    const asked = (method: string, path: string) =>
      fetch(`${origin}${path}`, { method }).then(({ status }) => status);
    for (const method of ["PUT", "POST", "DELETE", "PATCH"]) {
      expect(await asked(method, "/packages/npm/left-pad")).toBe(404);
    }
    expect(await asked("GET", "/packages-other")).toBe(404);
    expect(await asked("GET", "/packages/../provider")).toBe(404);
    expect(proxy.requests).toEqual([]);
    expect(await asked("HEAD", "/packages/rubygems/info/rake")).toBe(200);
  });

  test("each route sends its own token, and one without a token is refused here", async () => {
    const repository = fixture();
    const origin = relay.originFor(repository);
    expect((await fetch(`${origin}/packages/npm/left-pad`)).status).toBe(401);
    expect(proxy.requests).toEqual([]);
    relay.packagesOriginFor(fixture());
    await fetch(`${origin}/repository/app/.git/info/refs`);
    expect(
      proxy.requests[0]?.headers.get("authorization") ===
        `Bearer ${repository}`,
    ).toBe(true);
  });
});
