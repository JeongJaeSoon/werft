import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  TOOLS,
  type ToolName,
  type ToolVersionList,
  toolRegistryOf,
} from "../../packages/system/src/tools.ts";
import {
  type Asset,
  MAKERS,
  merged,
  type Release,
  sha256In,
  versionsIn,
} from "./tool-versions.ts";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const OLD = "2026-12-01T00:00:00Z";
const hashOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const asset = (name: string, updated_at = OLD): Asset => ({ name, updated_at });
const release = (
  tag_name: string,
  assets: Asset[],
  more: Partial<Release> = {},
): Release => ({
  tag_name,
  draft: false,
  prerelease: false,
  published_at: OLD,
  assets,
  ...more,
});
const just = (version: string, updated_at?: string) => [
  asset(`just-${version}-x86_64-unknown-linux-musl.tar.gz`, updated_at),
  asset(`just-${version}-aarch64-unknown-linux-musl.tar.gz`, updated_at),
];
const versions = (tool: keyof typeof MAKERS, releases: Release[]) =>
  versionsIn(MAKERS[tool], releases, NOW);

/** A release of each maker as its page shows it: the tag and its two files. */
const AS_PUBLISHED: Record<
  keyof typeof MAKERS,
  [tag: string, version: string, x64: string, arm64: string, sums?: string]
> = {
  python: [
    "20251014",
    "3.12.12",
    "cpython-3.12.12+20251014-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
    "cpython-3.12.12+20251014-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz",
    "SHA256SUMS",
  ],
  ruby: [
    "3.4.7-6",
    "3.4.7",
    "ruby-3.4.7.x86_64_linux.tar.gz",
    "ruby-3.4.7.arm64_linux.tar.gz",
  ],
  bun: [
    "bun-v1.3.1",
    "1.3.1",
    "bun-linux-x64.zip",
    "bun-linux-aarch64.zip",
    "SHASUMS256.txt",
  ],
  deno: [
    "v2.5.4",
    "2.5.4",
    "deno-x86_64-unknown-linux-gnu.zip",
    "deno-aarch64-unknown-linux-gnu.zip",
    "deno-x86_64-unknown-linux-gnu.zip.sha256sum",
  ],
  uv: [
    "0.9.3",
    "0.9.3",
    "uv-x86_64-unknown-linux-gnu.tar.gz",
    "uv-aarch64-unknown-linux-gnu.tar.gz",
    "uv-x86_64-unknown-linux-gnu.tar.gz.sha256",
  ],
  ripgrep: [
    "16.0.0",
    "16.0.0",
    "ripgrep-16.0.0-x86_64-unknown-linux-musl.tar.gz",
    "ripgrep-16.0.0-aarch64-unknown-linux-musl.tar.gz",
    "ripgrep-16.0.0-x86_64-unknown-linux-musl.tar.gz.sha256",
  ],
  fd: [
    "v10.5.2",
    "10.5.2",
    "fd-v10.5.2-x86_64-unknown-linux-musl.tar.gz",
    "fd-v10.5.2-aarch64-unknown-linux-musl.tar.gz",
  ],
  yq: [
    "v4.48.1",
    "4.48.1",
    "yq_linux_amd64",
    "yq_linux_arm64",
    "checksums-bsd",
  ],
  actionlint: [
    "v1.7.8",
    "1.7.8",
    "actionlint_1.7.8_linux_amd64.tar.gz",
    "actionlint_1.7.8_linux_arm64.tar.gz",
    "actionlint_1.7.8_checksums.txt",
  ],
  shfmt: [
    "v3.12.0",
    "3.12.0",
    "shfmt_v3.12.0_linux_amd64",
    "shfmt_v3.12.0_linux_arm64",
  ],
  hadolint: [
    "v2.14.0",
    "2.14.0",
    "hadolint-linux-x86_64",
    "hadolint-linux-arm64",
    "checksums.sha256",
  ],
  buf: [
    "v1.59.0",
    "1.59.0",
    "buf-Linux-x86_64",
    "buf-Linux-aarch64",
    "sha256.txt",
  ],
  just: [
    "1.43.0",
    "1.43.0",
    "just-1.43.0-x86_64-unknown-linux-musl.tar.gz",
    "just-1.43.0-aarch64-unknown-linux-musl.tar.gz",
    "SHA256SUMS",
  ],
  task: [
    "v3.45.4",
    "3.45.4",
    "task_linux_amd64.tar.gz",
    "task_linux_arm64.tar.gz",
    "task_checksums.txt",
  ],
  "golangci-lint": [
    "v2.5.0",
    "2.5.0",
    "golangci-lint-2.5.0-linux-amd64.tar.gz",
    "golangci-lint-2.5.0-linux-arm64.tar.gz",
    "golangci-lint-2.5.0-checksums.txt",
  ],
  lefthook: [
    "v2.0.0",
    "2.0.0",
    "lefthook_2.0.0_Linux_x86_64",
    "lefthook_2.0.0_Linux_arm64",
    "lefthook_checksums.txt",
  ],
  gitleaks: [
    "v8.28.0",
    "8.28.0",
    "gitleaks_8.28.0_linux_x64.tar.gz",
    "gitleaks_8.28.0_linux_arm64.tar.gz",
    "gitleaks_8.28.0_checksums.txt",
  ],
  hugo: [
    "v0.152.0",
    "0.152.0",
    "hugo_0.152.0_linux-amd64.tar.gz",
    "hugo_0.152.0_linux-arm64.tar.gz",
    "hugo_0.152.0_checksums.txt",
  ],
};

describe("the versions in a maker's releases", () => {
  test("every listed tool is one of them, or Node.js", () => {
    expect([...Object.keys(MAKERS), "node"].sort()).toEqual(
      (Object.keys(TOOLS) as ToolName[])
        .filter((name) => toolRegistryOf(name) !== null)
        .sort(),
    );
  });

  test.each(Object.entries(AS_PUBLISHED))(
    "%s",
    (name, [tag, version, x64, arm64, sums]) => {
      const tool = name as keyof typeof MAKERS;
      // Beside the two: what a looser pattern would take in their place.
      const near = [x64, arm64].flatMap((file) => [
        asset(`${file}.sig`),
        asset(`debug-${file}`),
      ]);
      const assets = [...near, asset(x64), asset(arm64)];
      const [found, ...others] = versions(tool, [release(tag, assets)]);
      expect(others).toHaveLength(0);
      expect(found).toMatchObject({
        version,
        tag,
        files: { "linux-x64": { name: x64 }, "linux-arm64": { name: arm64 } },
      });
      const { vouched } = MAKERS[tool];
      if (sums === undefined) expect(vouched).toBeString();
      else if (typeof vouched === "string") throw new Error("it has checksums");
      else expect(vouched(x64, tag)).toContain(sums);
    },
  );

  test("a draft, a pre-release and a tag of another kind are none", () => {
    expect(
      versions("just", [
        release("1.0.0", just("1.0.0"), { draft: true }),
        release("1.1.0", just("1.1.0"), { prerelease: true }),
        release("1.2.0-rc1", just("1.2.0-rc1")),
        release("latest", just("1.3.0")),
      ]),
    ).toHaveLength(0);
  });

  test("a version is as new as the last file put into its release", () => {
    const later = "2026-12-15T00:00:00Z";
    expect(
      versions("just", [release("1.0.0", just("1.0.0", later))]),
    ).toMatchObject([{ at: later }]);
    expect(versions("just", [release("1.0.0", just("1.0.0"))])).toMatchObject([
      { at: OLD },
    ]);
  });

  test("a release still without a platform's file waits a day", () => {
    const [x64] = just("1.0.0") as [Asset, Asset];
    const at = (published_at: string) =>
      versions("just", [release("1.0.0", [x64], { published_at })]);
    expect(at("2026-12-19T12:00:00Z")).toHaveLength(0);
    expect(at("2026-12-18T12:00:00Z")).toHaveLength(1);
  });

  test("a version built again stays the first build", () => {
    const files = (tag: string, published_at: string) =>
      release(
        tag,
        [
          asset("ruby-3.4.7.x86_64_linux.tar.gz"),
          asset("ruby-3.4.7.arm64_linux.tar.gz"),
        ],
        { published_at },
      );
    expect(
      versions("ruby", [
        files("3.4.7-2", "2026-12-02T00:00:00Z"),
        files("3.4.7", OLD),
      ]),
    ).toMatchObject([{ version: "3.4.7", tag: "3.4.7" }]);
  });
});

describe("the hash a maker's checksum file gives", () => {
  const [hash, other] = [hashOf("a"), hashOf("b")];
  test.each([
    ["two spaces", `${other}  b.zip\n${hash}  a.zip\n`],
    ["an asterisk", `${hash} *a.zip\n`],
    ["the BSD form", `SHA256 (b.zip) = ${other}\nSHA256 (a.zip) = ${hash}\n`],
    ["the hash alone", `${hash}\n`],
    ["capitals", `${hash.toUpperCase()}  a.zip\n`],
  ])("%s", (_, text) => {
    expect(sha256In(text, "a.zip")).toBe(hash);
  });
  test("is not another file's, nor a shorter or a longer hash", () => {
    expect(sha256In(`${other}  a.zip.sig\n`, "a.zip")).toBeNull();
    // Other kinds of hash are as long, and may come first.
    expect(sha256In(`GOST94 (a.zip) = ${other}\n`, "a.zip")).toBeNull();
    expect(
      sha256In(
        `GOST94 (a.zip) = ${other}\nSHA256 (a.zip) = ${hash}\n`,
        "a.zip",
      ),
    ).toBe(hash);
    expect(sha256In(`${hash.slice(1)}  a.zip\n`, "a.zip")).toBeNull();
    expect(sha256In(`${hash}${hash}  a.zip\n`, "a.zip")).toBeNull();
    expect(sha256In("", "a.zip")).toBeNull();
  });
});

describe("a new list over the one published last", () => {
  const list = (
    lines: Record<string, string | null>,
    at = OLD,
  ): ToolVersionList => ({
    generated_at: at,
    tools: {
      just: Object.fromEntries(
        Object.entries(lines).map(([version, content]) => [
          version,
          {
            at,
            tag: version,
            files:
              content === null
                ? {}
                : {
                    "linux-x64": {
                      file: `just-${version}.tar.gz`,
                      sha256: hashOf(content),
                    },
                  },
          },
        ]),
      ),
    },
  });

  test("keeps every version it held as it was, and adds the new", () => {
    const held = list({ "1.0.0": "a", "1.1.0": null });
    const found = list({ "1.1.0": null, "1.2.0": "c" }, "2026-12-10T00:00:00Z");
    const next = merged(held, found);
    expect(Object.keys(next.tools.just ?? {}).sort()).toEqual([
      "1.0.0",
      "1.1.0",
      "1.2.0",
    ]);
    expect(next.tools.just).toMatchObject(held.tools.just ?? {});
    expect(next.generated_at).toBe(found.generated_at);
  });

  test("is the same file when nothing is new, in whatever order it was read", () => {
    const held = list({ "1.0.0": "a", "1.1.0": "b" });
    const found = list({ "1.1.0": "b", "1.0.0": "a" });
    expect(JSON.stringify(merged(held, found))).toBe(JSON.stringify(held));
    found.tools.ruby = {};
    expect(JSON.stringify(merged(held, found))).toBe(JSON.stringify(held));
  });

  test("is not made when a version's file has another hash", () => {
    expect(() =>
      merged(list({ "1.0.0": "a" }), list({ "1.0.0": "b" })),
    ).toThrow("just@1.0.0 (linux-x64) has another hash");
  });

  test("keeps the versions of a tool whose releases could not be read", () => {
    const held = list({ "1.0.0": "a" });
    expect(merged(held, { generated_at: OLD, tools: {} }).tools).toEqual(
      held.tools,
    );
  });
});
