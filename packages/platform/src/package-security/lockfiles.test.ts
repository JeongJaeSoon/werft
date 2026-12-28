import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  isLockfile,
  mergeLockedVersions,
  versionsInLockfile,
} from "./lockfiles.ts";

const digest = (algorithm: string, of: string) =>
  createHash(algorithm).update(of).digest();
const sri = (of: string) => `sha512-${digest("sha512", of).toString("base64")}`;
const sha512 = (of: string) => `sha512:${digest("sha512", of).toString("hex")}`;
const hex = (of: string, algorithm = "sha256") =>
  digest(algorithm, of).toString("hex");

/** Each version as `name@version` and its hashes. */
const read = (path: string, text: string) =>
  versionsInLockfile(path, text).map(({ name, version, hashes }) => [
    `${name}@${version}`,
    ...hashes,
  ]);

describe("a lockfile holds the versions that came from the public registry", () => {
  test("package-lock.json, by the address each file came from, an alias under its own name", () => {
    const npm = "https://registry.npmjs.org";
    expect(
      read(
        "package-lock.json",
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": { name: "app", version: "1.0.0", dependencies: { ms: "^2" } },
            "node_modules/ms": {
              version: "2.1.3",
              resolved: `${npm}/ms/-/ms-2.1.3.tgz`,
              integrity: sri("ms"),
            },
            "node_modules/alias": {
              name: "@acme/tool",
              version: "1.0.0-rc.1",
              resolved: `${npm}/@acme/tool/-/tool-1.0.0-rc.1.tgz`,
            },
            "node_modules/own": {
              version: "1.0.0",
              resolved: "https://npm.example.com/own/-/own-1.0.0.tgz",
              integrity: sri("own"),
            },
            "node_modules/linked": { resolved: "packages/linked", link: true },
            "node_modules/unsaid": { version: "1.0.0", integrity: sri("no") },
          },
        }),
      ),
    ).toEqual([["ms@2.1.3", sha512("ms")], ["@acme/tool@1.0.0-rc.1"]]);
    const inner = {
      version: "2.0.0",
      resolved: `${npm}/ms/-/ms-2.0.0.tgz`,
    };
    expect(
      read(
        "app/package-lock.json",
        JSON.stringify({
          lockfileVersion: 1,
          dependencies: {
            debug: {
              version: "4.3.4",
              resolved: `${npm}/debug/-/debug-4.3.4.tgz`,
              dependencies: { ms: inner },
            },
          },
        }),
      ),
    ).toEqual([["debug@4.3.4"], ["ms@2.0.0"]]);
  });

  test("pnpm-lock.yaml, only with a hash to tell the registry's file by", () => {
    expect(
      read(
        "pnpm-lock.yaml",
        `lockfileVersion: '9.0'
packages:
  ms@2.1.3:
    resolution: {integrity: ${sri("ms")}}
  '@acme/tool@1.0.0':
    resolution: {integrity: ${sri("tool")}}
  /old@3.0.0(peer@1.0.0):
    resolution: {integrity: ${sri("old")}}
  elsewhere@1.0.0:
    resolution: {integrity: ${sri("x")}, tarball: https://npm.example.com/x.tgz}
  local@file:../local:
    resolution: {directory: ../local, type: directory}
`,
      ),
    ).toEqual([
      ["ms@2.1.3", sha512("ms")],
      ["@acme/tool@1.0.0", sha512("tool")],
      ["old@3.0.0", sha512("old")],
    ]);
  });

  test("bun.lock, only from the default registry and with a hash", () => {
    expect(
      read(
        "bun.lock",
        `{
  "lockfileVersion": 1,
  "packages": {
    "ms": ["ms@2.1.3", "", {}, "${sri("ms")}"],
    "own": ["own@1.0.0", "https://npm.example.com/", {}, "${sri("own")}"],
    "app": ["app@workspace:apps/app"],
    "unhashed": ["unhashed@1.0.0", "", {}, ""],
  },
}`,
      ),
    ).toEqual([["ms@2.1.3", sha512("ms")]]);
  });

  test("yarn.lock of either yarn", () => {
    const sha1 = hex("ms", "sha1");
    expect(
      read(
        "yarn.lock",
        `# yarn lockfile v1


"@acme/tool@^1.0.0":
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/@acme/tool/-/tool-1.0.0.tgz"

ms@^2.1.1, ms@^2.1.3:
  version "2.1.3"
  resolved "https://registry.yarnpkg.com/ms/-/ms-2.1.3.tgz#${sha1}"
  integrity ${sri("ms")}

own@1.0.0:
  version "1.0.0"
  resolved "https://npm.example.com/own/-/own-1.0.0.tgz"
`,
      ),
    ).toEqual([
      ["@acme/tool@1.0.0"],
      ["ms@2.1.3", sha512("ms"), `sha1:${sha1}`],
    ]);
    expect(
      read(
        "yarn.lock",
        `__metadata:
  version: 8

"ms@npm:^2.1.3":
  version: 2.1.3
  resolution: "ms@npm:2.1.3"
  checksum: 10c0/abc

"@acme/tool@npm:1.0.0":
  resolution: "@acme/tool@npm:1.0.0"

"own@npm:1.0.0":
  resolution: "own@npm:1.0.0::__archiveUrl=https%3A%2F%2Fnpm.example.com"

"app@workspace:.":
  resolution: "app@workspace:."
`,
      ),
    ).toEqual([["ms@2.1.3"], ["@acme/tool@1.0.0"]]);
  });

  test("Gemfile.lock, with its checksums, and nothing of another source", () => {
    expect(
      read(
        "Gemfile.lock",
        `GIT
  remote: https://github.com/acme/tool.git
  specs:
    tool (1.0.0)

GEM
  remote: https://rubygems.org/
  specs:
    nokogiri (1.15.0-x86_64-linux)
      racc (~> 1.4)
    rake (13.0.6)

GEM
  remote: https://gems.example.com/
  specs:
    own (1.0.0)

CHECKSUMS
  rake (13.0.6) sha256=${hex("rake")}
`,
      ),
    ).toEqual([
      ["nokogiri@1.15.0-x86_64-linux"],
      ["rake@13.0.6", `sha256:${hex("rake")}`],
    ]);
    expect(
      read(
        "Gemfile.lock",
        `GEM
  remote: https://rubygems.org/
  remote: https://gems.example.com/
  specs:
    either (1.0.0)
`,
      ),
    ).toEqual([]);
  });

  test("go.sum, by the hash of a version's files and not of its go.mod alone", () => {
    const h1 = (of: string) => `h1:${digest("sha256", of).toString("base64")}`;
    expect(
      read(
        "go.sum",
        `github.com/acme/old v2.0.0+incompatible ${h1("old")}
github.com/acme/tool v1.2.2/go.mod ${h1("read only")}
github.com/acme/tool v1.2.3 ${h1("tool")}
github.com/acme/tool v1.2.3/go.mod ${h1("tool go.mod")}
`,
      ),
    ).toEqual([
      ["github.com/acme/old@v2.0.0+incompatible", `h1:${hex("old")}`],
      ["github.com/acme/tool@v1.2.3", `h1:${hex("tool")}`],
    ]);
  });

  test("requirements.txt, only what it pins, and nothing when it names another index", () => {
    const pinned = `# comment
requests[socks]==2.31.0 ; python_version > "3.8"
urllib3==2.0.7 \\
    --hash=sha256:${hex("a")} \\
    --hash=sha256:${hex("b")}
flask>=2
django==4.*
`;
    const found = [
      ["requests@2.31.0"],
      ["urllib3@2.0.7", `sha256:${hex("a")}`, `sha256:${hex("b")}`],
    ];
    expect(read("requirements-dev.txt", pinned)).toEqual(found);
    const index = (at: string) =>
      read("requirements.txt", `--index-url ${at}\n${pinned}`);
    expect(index("https://pypi.org/simple")).toEqual(found);
    expect(index("https://pypi.example.com/simple")).toEqual([]);
    const own = "https://pypi.example.com/simple";
    for (const line of [
      `-i ${own}`,
      `-i${own}`,
      `--index-url=https://pypi.org/simple --extra-index-url=${own}`,
      `--index-url https://pypi.org/simple --find-links ${own}`,
    ]) {
      expect([line, read("requirements.txt", `${line}\n${pinned}`)]).toEqual([
        line,
        [],
      ]);
    }
  });

  test("Cargo.lock and uv.lock, only from crates.io and PyPI", () => {
    const crate = (name: string, source: string) =>
      `[[package]]\nname = "${name}"\nversion = "1.0.0"\n${source}\n`;
    expect(
      read(
        "Cargo.lock",
        [
          "version = 3\n",
          crate("app", ""),
          crate(
            "serde",
            `source = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${hex("serde")}"`,
          ),
          crate("rand", 'source = "sparse+https://index.crates.io/"'),
          crate("own", 'source = "sparse+https://crates.example.com/"'),
        ].join("\n"),
      ),
    ).toEqual([["serde@1.0.0", `sha256:${hex("serde")}`], ["rand@1.0.0"]]);
    expect(
      read(
        "uv.lock",
        [
          "version = 1\n",
          crate("app", 'source = { virtual = "." }'),
          crate(
            "idna",
            `source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://files.pythonhosted.org/x", hash = "sha256:${hex("s")}" }
wheels = [{ url = "https://files.pythonhosted.org/y", hash = "sha256:${hex("w")}" }]`,
          ),
          crate(
            "own",
            'source = { registry = "https://pypi.example.com/simple" }',
          ),
        ].join("\n"),
      ),
    ).toEqual([["idna@1.0.0", `sha256:${hex("s")}`, `sha256:${hex("w")}`]]);
  });
});

test("a lockfile is known by its name, anywhere but in others' packages", () => {
  expect(
    [
      "bun.lock",
      "apps/web/package-lock.json",
      "requirements/base.txt",
      "requirements.in",
      "node_modules/ms/package-lock.json",
      "go.mod",
      "vendor/tool/go.sum",
      "constructor",
    ].filter(isLockfile),
  ).toEqual(["bun.lock", "apps/web/package-lock.json"]);
});

test("a version two lockfiles hold has the hashes of both, one without any adding none", () => {
  const of = (version: string, ...hashes: string[]) => ({
    ecosystem: "PyPI" as const,
    name: "Foo_Bar",
    version,
    hashes,
  });
  const merged = mergeLockedVersions([
    of("1.0", "sha256:aa"),
    { ...of("1.0.0", "sha256:bb", "sha256:aa"), name: "foo-bar" },
    of("2.0", "sha256:cc"),
    of("2.0"),
    of("3.0"),
  ]);
  expect(merged.map(({ version, hashes }) => [version, hashes])).toEqual([
    ["1.0", ["sha256:aa", "sha256:bb"]],
    ["2.0", ["sha256:cc"]],
    ["3.0", []],
  ]);
});
