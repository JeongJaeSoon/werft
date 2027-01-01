import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TOOLS,
  type ToolName,
  type ToolVersionList,
  toolRegistryOf,
} from "../../packages/system/src/tools.ts";
import { halfAListOfVersions } from "../../packages/testkit/src/fakes/tool-versions.ts";
import {
  type Asset,
  githubVersions,
  MAKERS,
  merged,
  nodeVersions,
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

/** The origins and `gh`, as made answers; `undefined` is a 404. */
async function made(scene: {
  answers: Record<
    string,
    { body?: string; json?: unknown; headers?: Record<string, string> }
  >;
  /** A shell script in gh's place, which its arguments are kept of. */
  gh?: string | undefined;
}) {
  const folder = await mkdtemp(join(tmpdir(), "tool-versions-test-"));
  const path = process.env.PATH;
  const kept = join(folder, "arguments");
  await Bun.write(
    join(folder, "gh"),
    `#!/bin/sh\necho "$@" >> '${kept}'\n${scene.gh ?? "exit 0"}\n`,
  );
  await chmod(join(folder, "gh"), 0o755);
  process.env.PATH = `${folder}:${path}`;
  const fetching = spyOn(globalThis, "fetch").mockImplementation((async (
    url: string,
  ) => {
    const answer = scene.answers[url];
    return answer === undefined
      ? new Response(null, { status: 404 })
      : answer.json !== undefined
        ? Response.json(answer.json)
        : new Response(answer.body ?? "", { headers: answer.headers ?? {} });
  }) as unknown as typeof fetch);
  cleanups.push(async () => {
    fetching.mockRestore();
    process.env.PATH = path;
    await rm(folder, { recursive: true, force: true });
  });
  return async () =>
    (await Bun.file(kept).exists())
      ? (await Bun.file(kept).text()).trim().split("\n")
      : [];
}
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("[보안] a GitHub tool's version is listed with the hash", () => {
  const files = {
    fd: [
      "fd-v9.9.9-x86_64-unknown-linux-musl.tar.gz",
      "fd-v9.9.9-aarch64-unknown-linux-musl.tar.gz",
    ],
    just: just("9.9.9").map(({ name }) => name),
    shfmt: ["shfmt_v9.9.9_linux_amd64", "shfmt_v9.9.9_linux_arm64"],
  };
  const repositories = {
    fd: "sharkdp/fd",
    just: "casey/just",
    shfmt: "mvdan/sh",
  };
  /** What the list says of 9.9.9, whose two files hold their own names. */
  async function listed(
    tool: keyof typeof files,
    scene: {
      sums?: string;
      gh?: string;
      digest?: (file: string) => string;
    },
  ) {
    const repository = repositories[tool];
    const tag = tool === "just" ? "9.9.9" : "v9.9.9";
    const at = `https://github.com/${repository}/releases/download/${tag}`;
    const { sums, gh, digest = hashOf } = scene;
    const assets = files[tool].map((name) => ({
      ...asset(name),
      digest: `sha256:${digest(name)}`,
    }));
    const api = `https://api.github.com/repos/${repository}`;
    const asked = await made({
      gh,
      answers: {
        [`${api}/releases?per_page=10&page=1`]: {
          json: [
            release(tag, [
              ...assets,
              ...(sums === undefined ? [] : [asset("SHA256SUMS")]),
            ]),
          ],
        },
        ...(sums === undefined ? {} : { [`${at}/SHA256SUMS`]: { body: sums } }),
        ...Object.fromEntries(
          files[tool].flatMap((name) => [
            [`${at}/${name}`, { body: name }],
            [`${api}/attestations/sha256:${digest(name)}`, { json: {} }],
          ]),
        ),
      },
    });
    const versions = await githubVersions(tool, {}, { attested: 10 });
    return { asked: await asked(), files: versions["9.9.9"]?.files };
  }
  const both = (tool: keyof typeof files) => {
    const [x64 = "", arm64 = ""] = files[tool];
    return {
      "linux-x64": { file: x64, sha256: hashOf(x64) },
      "linux-arm64": { file: arm64, sha256: hashOf(arm64) },
    };
  };

  test.each([
    ["fd", "attestation verify"],
    ["shfmt", "release verify-asset v9.9.9"],
  ] as const)("its own repository signed: %s", async (tool, verify) => {
    const { asked, files: got } = await listed(tool, {});
    expect(got).toEqual(both(tool));
    expect(asked).toHaveLength(2);
    for (const line of asked) {
      expect(line).toStartWith(verify);
      expect(line).toEndWith(` --repo ${repositories[tool]}`);
    }
  });

  test("and with none when the signature is not one", async () => {
    const gh = 'echo "no attestations found" >&2; exit 1';
    expect((await listed("fd", { gh })).files).toEqual({});
  });

  test("its maker's checksum file gives, and with none when that has none", async () => {
    const [x64 = "", arm64 = ""] = files.just;
    const sums = `${hashOf(x64)}  ${x64}\n`;
    const whole = `${sums}${hashOf(arm64)}  ${arm64}\n`;
    expect((await listed("just", { sums: whole })).files).toEqual(both("just"));
    for (const cleanup of cleanups.splice(0)) await cleanup();
    expect((await listed("just", { sums })).files).toEqual({
      "linux-x64": both("just")["linux-x64"],
    });
    for (const cleanup of cleanups.splice(0)) await cleanup();
    expect((await listed("just", {})).files).toEqual({});
  });

  test("and is not when GitHub's own hash of the file is another", async () => {
    const sums = files.just
      .map((name) => `${hashOf(name)}  ${name}\n`)
      .join("");
    const digest = (name: string) => hashOf(`another ${name}`);
    await expect(listed("just", { sums, digest })).rejects.toThrow(
      "is not what its maker's checksum says",
    );
  });
});

describe("a Node.js version is as new as", () => {
  const origin = "https://nodejs.org/dist";
  const names = ["linux-x64", "linux-arm64"].map(
    (platform) => `node-v99.0.0-${platform}.tar.gz`,
  );
  /** When the list says 99.0.0, dated 1 December, came out. */
  async function at(...put: (string | undefined)[]) {
    await made({
      answers: {
        [`${origin}/index.json`]: {
          json: [
            {
              version: "v99.0.0",
              date: "2026-12-01",
              files: ["linux-x64", "linux-arm64"],
            },
          ],
        },
        [`${origin}/v99.0.0/SHASUMS256.txt`]: {
          body: names.map((name) => `${hashOf(name)}  ${name}\n`).join(""),
        },
        ...Object.fromEntries(
          names.map((name, index) => {
            const when = put[index];
            return [
              `${origin}/v99.0.0/${name}`,
              { headers: when === undefined ? {} : { "last-modified": when } },
            ];
          }),
        ),
      },
    });
    return (await nodeVersions({}))["99.0.0"]?.at;
  }
  const early = "Tue, 01 Dec 2026 10:00:00 GMT";

  test("the end of its day, with its files there before", async () => {
    expect(await at(early, early)).toBe("2026-12-01T23:59:59.000Z");
  });
  test.each([0, 1])("the last of its files, put there later", async (late) => {
    const put = [early, early];
    put[late] = "Wed, 09 Dec 2026 19:12:00 GMT";
    expect(await at(...put)).toBe("2026-12-09T19:12:00.000Z");
  });
  test("nobody knows while a file does not say, and it is not listed", async () => {
    expect(await at(early, undefined)).toBeUndefined();
  });
});

describe("the list published last", () => {
  const head = createHash("sha1").update("the list").digest("hex");
  const scripts = import.meta.dir;
  const missing = 'echo "gh: Not Found (HTTP 404)" >&2; exit 1';
  const there = `echo ${head}`;
  type Ran = { code: number; out: string; file: string | null; asked: string };

  async function run(
    command: string[],
    scene: {
      gh: string;
      curl?: string | undefined;
      env?: Record<string, string>;
    },
  ): Promise<Ran> {
    const folder = await mkdtemp(join(tmpdir(), "tool-versions-run-"));
    cleanups.push(() => rm(folder, { recursive: true, force: true }));
    const asked = join(folder, "asked");
    const fakes = { gh: scene.gh, curl: scene.curl ?? "exit 22" };
    for (const [name, script] of Object.entries(fakes)) {
      const at = join(folder, "bin", name);
      await Bun.write(
        at,
        `#!/bin/sh\necho "${name} $*" >> '${asked}'\n${script}\n`,
      );
      await chmod(at, 0o755);
    }
    const child = Bun.spawn(command, {
      cwd: folder,
      env: {
        PATH: `${join(folder, "bin")}:${process.env.PATH}`,
        GITHUB_REPOSITORY: "acme/werft",
        ...scene.env,
      },
      stdout: "pipe",
      stderr: "ignore",
    });
    const out = (await new Response(child.stdout).text()).trim();
    const text = async (path: string) =>
      (await Bun.file(path).exists()) ? Bun.file(path).text() : null;
    return {
      code: await child.exited,
      out,
      file: await text(join(folder, "last.gz")),
      asked: (await text(asked)) ?? "",
    };
  }
  const published = (gh: string, curl?: string) =>
    run([join(scripts, "tool-versions-published.sh"), "last.gz"], { gh, curl });
  // The seventh of curl's words is where to put it.
  const gives = 'echo list > "$7"';

  test("is the one of the branch's commit", async () => {
    const ran = await published(there, gives);
    expect(ran).toMatchObject({ code: 0, out: head, file: "list\n" });
    expect(ran.asked).toContain(
      `https://raw.githubusercontent.com/acme/werft/${head}/tool-versions-v1.gz`,
    );
  });

  test("is none only without the branch", async () => {
    expect(await published(missing)).toMatchObject({
      code: 0,
      out: "",
      file: null,
    });
  });

  test.each([
    ["the file is not found at the branch's commit", there],
    ["the branch could not be asked after", 'echo "HTTP 502" >&2; exit 1'],
  ])("is a failure when %s", async (_, gh) => {
    const ran = await published(gh, "exit 22");
    expect(ran.code).not.toBe(0);
    expect(ran.out).toBe("");
  });

  const { jobs } = Bun.YAML.parse(
    readFileSync(join(scripts, "../workflows/tool-versions.yml"), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        if?: string;
        permissions?: Record<string, string>;
        steps: { name?: string; run?: string }[];
      }
    >;
  };

  test("[보안] is replaced from main alone, by the one job that may write", () => {
    expect(jobs.publish?.if).toBe(
      "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'",
    );
    const writing = Object.entries(jobs).filter(
      ([, { permissions }]) => permissions?.contents === "write",
    );
    expect(writing.map(([name]) => name)).toEqual(["publish"]);
  });

  test.each([
    ["is another than the new one was made over", there, hashOf("other")],
    ["is there, and the new one was made over none", there, ""],
    ["is gone, and the new one was made over one", missing, head],
  ])("[보안] is not replaced when it %s", async (_, gh, over) => {
    const step = jobs.publish?.steps.find(({ run }) => run !== undefined)?.run;
    if (step === undefined) throw new Error("nothing publishes the list");
    const ran = await run(["bash", "-e", "-c", step], {
      gh,
      env: {
        BRANCH: "tool-version-data",
        FILE: "tool-versions-v1.gz",
        GH_REPO: "acme/werft",
        MESSAGE: "the list",
        OVER: over,
      },
    });
    expect(ran.code).toBe(1);
    expect(ran.out).toContain("made over");
    expect(ran.asked.trim().split("\n")).toHaveLength(1);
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

  test("is not made when the two are more than a list can hold", () => {
    const half = (major: number): ToolVersionList => ({
      generated_at: OLD,
      tools: { just: halfAListOfVersions(major) },
    });
    const held = half(50);
    expect(() => merged(held, half(51))).toThrow("too large to be read again");
    expect(merged(held, list({ "1.0.0": "a" })).tools.just).toHaveProperty([
      "1.0.0",
    ]);
  }, 60_000);

  test("keeps the versions of a tool whose releases could not be read", () => {
    const held = list({ "1.0.0": "a" });
    expect(merged(held, { generated_at: OLD, tools: {} }).tools).toEqual(
      held.tools,
    );
  });
});
