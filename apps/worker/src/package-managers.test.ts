import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakePackageRegistry } from "@werft-ai/testkit/fakes/package-registry";
import { CredentialRelay } from "./credential-relay.ts";
import {
  PACKAGE_MANAGER_FILES,
  packageManagerFiles,
  writePackageManagerConfig,
} from "./package-managers.ts";

const RELAY = "http://127.0.0.1:41000";

describe("packageManagerFiles", () => {
  const files = packageManagerFiles(RELAY);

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
      GOFLAGS: "-mod=readonly",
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

  test("pip reads PyPI's index through the relay", () => {
    expect(files.pip).toBe(
      "[global]\nindex-url = http://127.0.0.1:41000/packages/pypi/simple/\n",
    );
  });

  test("GitHub owners send their scopes and Gemfile sources to the GitHub routes", () => {
    const github = packageManagerFiles(RELAY, {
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

describe("writePackageManagerConfig", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "package-managers-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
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
