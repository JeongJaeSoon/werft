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
  PACKAGE_DIRECTORIES,
  PACKAGE_MANAGER_FILES,
  packageManagerFiles,
  placePackageDirectories,
  releasePackageDirectories,
  writePackageManagerConfig,
} from "./package-managers.ts";
import { sweepWorkerScratch } from "./workspace.ts";

const RELAY = "http://127.0.0.1:41000";
const HOME = "/home/worker";

describe("packageManagerFiles", () => {
  const files = packageManagerFiles(HOME, RELAY);

  test("npm reads the relay as its registry", () => {
    expect(files.npm).toBe("registry=http://127.0.0.1:41000/packages/npm/\n");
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
      GOTMPDIR: "/home/worker/go/tmp",
    });
  });

  test("the session's own modules skip the proxy and the checksum database", () => {
    const go = packageManagerFiles(HOME, RELAY, undefined, [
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

  test("GitHub owners send their scopes and Gemfile sources to the GitHub routes", () => {
    const github = packageManagerFiles(HOME, RELAY, {
      npm: ["acme", "acme-labs"],
      rubygems: ["acme"],
    });
    expect(github.npm).toBe(
      [
        "registry=http://127.0.0.1:41000/packages/npm/",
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
  const goBuilds = async () =>
    /^GOTMPDIR=(.*)$/m.exec(
      await readFile(join(home, PACKAGE_MANAGER_FILES.go), "utf8"),
    )?.[1] ?? "";

  test("what is downloaded and installed goes to the workspace volume, inside .git, where no capture takes it", async () => {
    await writePackageManagerConfig(home, RELAY);
    await placePackageDirectories(home, workspace);
    for (const name of PACKAGE_DIRECTORIES) {
      await writeFile(join(home, name, "download"), name);
      expect(await realpath(join(home, name))).toStartWith(
        join(workspace, ".git", "werft-packages-"),
      );
    }
    expect((await stat(await goBuilds())).isDirectory()).toBe(true);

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

  test("a workspace without .git, and a directory already in HOME, stay as they are, and Go still has where to build", async () => {
    await rm(join(workspace, ".git"), { recursive: true });
    await writePackageManagerConfig(home, RELAY);
    await placePackageDirectories(home, workspace);
    expect(await readdir(workspace)).toEqual([]);
    expect(await realpath(await goBuilds())).toBe(join(home, "go", "tmp"));

    await mkdir(join(workspace, ".git"));
    await placePackageDirectories(home, workspace);
    expect(await realpath(await goBuilds())).toBe(join(home, "go", "tmp"));
    expect(await realpath(join(home, ".npm"))).not.toBe(join(home, ".npm"));
  });

  test("replaces each file under HOME, an earlier address gone, readable by the worker alone", async () => {
    await writePackageManagerConfig(home, "http://127.0.0.1:40999");
    await writePackageManagerConfig(home, RELAY);
    for (const relative of Object.values(PACKAGE_MANAGER_FILES)) {
      const path = join(home, relative);
      const written = await readFile(path, "utf8");
      expect(written).toContain(RELAY);
      expect(written).not.toContain("40999");
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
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
