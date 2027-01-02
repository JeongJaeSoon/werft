#!/usr/bin/env bun
/**
 * Makes the list of tool versions a session may install: every release of
 * the tools in packages/system/src/tools.ts that its maker vouches for, with
 * a checksum it publishes or a GitHub attestation this verifies.
 *
 *   bun .github/scripts/tool-versions.ts --out <file> [--previous <file>] [--attested <n>]
 *
 *   bun .github/scripts/tool-versions.ts --check <file>
 *
 * A version in `--previous` stays as it is there. One whose file now has
 * another hash fails the run, and nothing is written. Without `--attested`,
 * at most 200 files are downloaded to verify an attestation, the newest first;
 * the rest wait for the next run.
 *
 * A tool whose releases could not be read keeps what the previous list had:
 * the list is written, and the tool named in `failed` of GITHUB_OUTPUT.
 */
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  changedVersion,
  type ListedVersion,
  packToolVersions,
  TOOL_ORIGINS,
  TOOL_PLATFORMS,
  TOOL_VERSION,
  TOOLS,
  type ToolName,
  type ToolPlatform,
  type ToolVersionList,
  toolRegistryOf,
  unpackToolVersions,
  withinSize,
} from "../../packages/system/src/tools.ts";

const DAY_MS = 86_400_000;
const TIMEOUT_MS = 60_000;
/** A release still gets its files: one platform alone is not listed yet. */
const COMPLETE_WITHIN_MS = DAY_MS;

/**
 * How a maker names a release's files. `tag` and, when a release holds
 * several versions, the files themselves give the version as their group.
 */
export type Maker = {
  tag: RegExp;
  files: Record<ToolPlatform, RegExp>;
  /**
   * The assets that may hold the file's SHA-256, the first there is being
   * read; or that GitHub holds a signature of it, by the workflow that
   * `built` it or of a release whose files can no longer be `released` anew.
   */
  vouched: ((file: string, tag: string) => readonly string[]) | Signed;
};
type Signed = "built" | "released";

const V = "(\\d+(?:\\.\\d+){1,3})";
const tag = (before = "") => new RegExp(`^${before}${V}$`);
const files = (x64: string, arm64: string): Maker["files"] => ({
  "linux-x64": new RegExp(`^${x64}$`),
  "linux-arm64": new RegExp(`^${arm64}$`),
});
const N = "\\d+(?:\\.\\d+){1,3}";

type GitHubTool = {
  [Name in ToolName]: (typeof TOOLS)[Name]["from"] extends `github:${string}`
    ? Name
    : never;
}[ToolName];

export const MAKERS: Readonly<Record<GitHubTool, Maker>> = {
  python: {
    tag: /^\d{8}$/,
    files: files(
      `cpython-${V}\\+\\d{8}-x86_64-unknown-linux-gnu-install_only_stripped\\.tar\\.gz`,
      `cpython-${V}\\+\\d{8}-aarch64-unknown-linux-gnu-install_only_stripped\\.tar\\.gz`,
    ),
    vouched: () => ["SHA256SUMS"],
  },
  ruby: {
    // `3.4.7-6` is 3.4.7 built again: the first build is the one listed.
    tag: new RegExp(`^${V}(?:-\\d+)?$`),
    files: files(
      `ruby-${N}(?:-\\d+)?\\.x86_64_linux\\.tar\\.gz`,
      `ruby-${N}(?:-\\d+)?\\.arm64_linux\\.tar\\.gz`,
    ),
    vouched: "built",
  },
  bun: {
    tag: tag("bun-v"),
    files: files("bun-linux-x64\\.zip", "bun-linux-aarch64\\.zip"),
    vouched: () => ["SHASUMS256.txt"],
  },
  deno: {
    tag: tag("v"),
    files: files(
      "deno-x86_64-unknown-linux-gnu\\.zip",
      "deno-aarch64-unknown-linux-gnu\\.zip",
    ),
    vouched: (file) => [`${file}.sha256sum`],
  },
  uv: {
    tag: tag(),
    files: files(
      "uv-x86_64-unknown-linux-gnu\\.tar\\.gz",
      "uv-aarch64-unknown-linux-gnu\\.tar\\.gz",
    ),
    vouched: (file) => [`${file}.sha256`],
  },
  ripgrep: {
    tag: tag(),
    files: files(
      `ripgrep-${N}-x86_64-unknown-linux-musl\\.tar\\.gz`,
      `ripgrep-${N}-aarch64-unknown-linux-(?:musl|gnu)\\.tar\\.gz`,
    ),
    vouched: (file) => [`${file}.sha256`],
  },
  fd: {
    tag: tag("v"),
    files: files(
      `fd-v${N}-x86_64-unknown-linux-musl\\.tar\\.gz`,
      `fd-v${N}-aarch64-unknown-linux-musl\\.tar\\.gz`,
    ),
    vouched: "built",
  },
  yq: {
    tag: tag("v"),
    files: files("yq_linux_amd64", "yq_linux_arm64"),
    // `checksums` holds a dozen hashes a line without saying which is which.
    vouched: () => ["checksums-bsd"],
  },
  actionlint: {
    tag: tag("v"),
    files: files(
      `actionlint_${N}_linux_amd64\\.tar\\.gz`,
      `actionlint_${N}_linux_arm64\\.tar\\.gz`,
    ),
    vouched: (_, of) => [`actionlint_${of.slice(1)}_checksums.txt`],
  },
  shfmt: {
    tag: tag("v"),
    files: files(`shfmt_v${N}_linux_amd64`, `shfmt_v${N}_linux_arm64`),
    vouched: "released",
  },
  hadolint: {
    tag: tag("v"),
    files: files("hadolint-[Ll]inux-x86_64", "hadolint-[Ll]inux-arm64"),
    vouched: (file) => ["checksums.sha256", `${file}.sha256`],
  },
  buf: {
    tag: tag("v"),
    files: files("buf-Linux-x86_64", "buf-Linux-aarch64"),
    vouched: () => ["sha256.txt"],
  },
  just: {
    tag: tag(),
    files: files(
      `just-${N}-x86_64-unknown-linux-musl\\.tar\\.gz`,
      `just-${N}-aarch64-unknown-linux-musl\\.tar\\.gz`,
    ),
    vouched: () => ["SHA256SUMS"],
  },
  task: {
    tag: tag("v"),
    files: files("task_linux_amd64\\.tar\\.gz", "task_linux_arm64\\.tar\\.gz"),
    vouched: () => ["task_checksums.txt"],
  },
  "golangci-lint": {
    tag: tag("v"),
    files: files(
      `golangci-lint-${N}-linux-amd64\\.tar\\.gz`,
      `golangci-lint-${N}-linux-arm64\\.tar\\.gz`,
    ),
    vouched: (_, of) => [`golangci-lint-${of.slice(1)}-checksums.txt`],
  },
  lefthook: {
    tag: tag("v"),
    files: files(`lefthook_${N}_Linux_x86_64`, `lefthook_${N}_Linux_arm64`),
    vouched: () => ["lefthook_checksums.txt"],
  },
  gitleaks: {
    tag: tag("v"),
    files: files(
      `gitleaks_${N}_linux_x64\\.tar\\.gz`,
      `gitleaks_${N}_linux_arm64\\.tar\\.gz`,
    ),
    vouched: (_, of) => [`gitleaks_${of.slice(1)}_checksums.txt`],
  },
  hugo: {
    tag: tag("v"),
    files: files(
      `hugo_${N}_linux-amd64\\.tar\\.gz`,
      `hugo_${N}_linux-arm64\\.tar\\.gz`,
    ),
    vouched: (_, of) => [`hugo_${of.slice(1)}_checksums.txt`],
  },
};

export type Asset = {
  name: string;
  /** GitHub's own hash of what was uploaded; older assets have none. */
  digest?: string | null;
  updated_at: string;
};
export type Release = {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  assets: readonly Asset[];
};

type Found = {
  version: string;
  tag: string;
  at: string;
  files: Partial<Record<ToolPlatform, Asset>>;
  assets: readonly Asset[];
};

/** The versions a tool's releases hold, each of its first release. */
export function versionsIn(
  maker: Maker,
  releases: readonly Release[],
  now: number,
): Found[] {
  const versions = new Map<string, Found>();
  const inOrder = releases
    .filter((one) => !one.draft && !one.prerelease && one.published_at)
    .sort(
      (a, b) =>
        Date.parse(a.published_at ?? "") - Date.parse(b.published_at ?? ""),
    );
  for (const { tag_name, published_at, assets } of inOrder) {
    const named = maker.tag.exec(tag_name);
    if (named === null) continue;
    const here = new Map<string, Found>();
    for (const platform of TOOL_PLATFORMS) {
      for (const asset of assets) {
        const match = maker.files[platform].exec(asset.name);
        const version = match?.[1] ?? named[1];
        if (match === null || version === undefined) continue;
        const found = here.get(version) ?? {
          version,
          tag: tag_name,
          at: published_at ?? "",
          files: {},
          assets,
        };
        found.files[platform] = asset;
        // A file put there later is as new as it is, not as its release.
        if (Date.parse(asset.updated_at) > Date.parse(found.at)) {
          found.at = asset.updated_at;
        }
        here.set(version, found);
      }
    }
    for (const [version, found] of here) {
      const whole =
        Object.keys(found.files).length === TOOL_PLATFORMS.length ||
        now - Date.parse(published_at ?? "") > COMPLETE_WITHIN_MS;
      if (whole && TOOL_VERSION.test(version) && !versions.has(version)) {
        versions.set(version, found);
      }
    }
  }
  return [...versions.values()];
}

/** The SHA-256 a maker's checksum file gives a file; null without one. */
export function sha256In(text: string, file: string): string | null {
  for (const line of text.split("\n")) {
    const plain = /^([0-9a-f]{64})\s+\*?(?:\.\/)?(\S+)\s*$/i.exec(line);
    // This form says which hash it is: other kinds are as long.
    const named = /^SHA256\s+\((\S+)\) = ([0-9a-f]{64})\s*$/i.exec(line);
    if (plain?.[2] === file) return plain[1]?.toLowerCase() ?? null;
    if (named?.[1] === file) return named[2]?.toLowerCase() ?? null;
  }
  // A file of its own may hold the hash and nothing else.
  const alone = text.trim();
  return /^[0-9a-f]{64}$/i.test(alone) ? alone.toLowerCase() : null;
}

/**
 * `held`'s versions as they are and `found`'s beside them. Throws when one
 * of them has another hash now: what a version is does not change. Throws too
 * when they are more than one list can hold.
 */
export function merged(
  held: ToolVersionList,
  found: ToolVersionList,
): ToolVersionList {
  for (const name of Object.keys(found.tools) as ToolName[]) {
    for (const [version, { files }] of Object.entries(
      found.tools[name] ?? {},
    )) {
      const was = held.tools[name]?.[version]?.files;
      for (const platform of TOOL_PLATFORMS) {
        const [before, now] = [was?.[platform], files[platform]];
        if (before && now && before.sha256 !== now.sha256) {
          throw new Error(
            `${name}@${version} (${platform}) has another hash than it was listed with`,
          );
        }
      }
    }
  }
  const tools: ToolVersionList["tools"] = { ...held.tools };
  for (const name of Object.keys(found.tools) as ToolName[]) {
    const was = held.tools[name];
    const all = { ...was, ...found.tools[name], ...was };
    // In the order it was: a list with nothing new is the same file.
    if (Object.keys(all).length > 0) tools[name] = all;
  }
  const next = { generated_at: found.generated_at, tools };
  const changed = changedVersion(held, next);
  if (changed !== null) throw new Error(`${changed} is not as it was listed`);
  return withinSize(next);
}

export const sleep = (ms: number) =>
  new Promise((done) => setTimeout(done, ms));

async function get(
  url: string,
  api = false,
  method: "GET" | "HEAD" = "GET",
): Promise<Response> {
  const token = process.env.GH_TOKEN;
  for (let tried = 1; ; tried += 1) {
    try {
      const response = await fetch(url, {
        method,
        headers:
          api && token !== undefined
            ? { authorization: `Bearer ${token}` }
            : {},
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok || response.status === 404) return response;
      throw new Error(`${response.status} for ${url}`);
    } catch (error) {
      if (tried === 4) throw error;
      await sleep(1_000 * 2 ** tried);
    }
  }
}

async function text(url: string): Promise<string | null> {
  const response = await get(url);
  return response.ok ? response.text() : null;
}

export async function atMost<T>(
  count: number,
  items: readonly T[],
  run: (item: T) => Promise<void>,
): Promise<void> {
  const queue = items.values();
  await Promise.all(
    Array.from({ length: count }, async () => {
      for (const item of queue) await run(item);
    }),
  );
}

async function releasesOf(repository: string): Promise<Release[]> {
  const releases: Release[] = [];
  // A release may have a thousand files, and a page of many times out.
  for (let page = 1; ; page += 1) {
    const response = await get(
      `https://api.github.com/repos/${repository}/releases?per_page=10&page=${page}`,
      true,
    );
    if (!response.ok) throw new Error(`no releases of ${repository}`);
    const some = (await response.json()) as Release[];
    releases.push(...some);
    if (some.length < 10) return releases;
  }
}

/** A file's hash, once the signature GitHub holds of it was verified. */
async function attested(
  signed: Signed,
  repository: string,
  tagName: string,
  file: string,
): Promise<string | null> {
  const folder = await mkdtemp(join(tmpdir(), "tool-versions-"));
  try {
    const response = await get(
      `${TOOL_ORIGINS["tools-github"]}/${repository}/releases/download/${encodeURIComponent(tagName)}/${encodeURIComponent(file)}`,
    );
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const path = join(folder, "file");
    await Bun.write(path, bytes);
    const verify =
      signed === "built"
        ? ["attestation", "verify", path]
        : ["release", "verify-asset", tagName, path];
    for (let tried = 1; ; tried += 1) {
      const gh = Bun.spawn(["gh", ...verify, "--repo", repository], {
        stdout: "ignore",
        stderr: "pipe",
      });
      const said = await new Response(gh.stderr).text();
      if ((await gh.exited) === 0) {
        return createHash("sha256").update(bytes).digest("hex");
      }
      // Anything but a plain no is a question to ask again: the keys it is
      // verified with come over the network too.
      if (/no attestations found|HTTP 404/i.test(said)) return null;
      if (tried === 3) {
        throw new Error(`gh ${verify[0]}: ${said.trim().slice(0, 300)}`);
      }
      await sleep(5_000 * tried);
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export async function githubVersions(
  name: GitHubTool,
  known: Readonly<Record<string, ListedVersion>>,
  budget: { attested: number },
): Promise<Record<string, ListedVersion>> {
  const repository = TOOLS[name].from.slice("github:".length);
  const maker = MAKERS[name];
  const found = versionsIn(maker, await releasesOf(repository), Date.now());
  const versions: Record<string, ListedVersion> = {};
  const sums = new Map<string, Promise<string | null>>();
  const read = (tagName: string, asset: string) => {
    const url = `${TOOL_ORIGINS["tools-github"]}/${repository}/releases/download/${encodeURIComponent(tagName)}/${encodeURIComponent(asset)}`;
    const body = sums.get(url) ?? text(url);
    sums.set(url, body);
    return body;
  };
  found.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  await atMost(8, found, async ({ version, tag: of, at, files, assets }) => {
    const listed: ListedVersion["files"] = {};
    const settled = Date.now() - Date.parse(at) > COMPLETE_WITHIN_MS;
    for (const platform of TOOL_PLATFORMS) {
      const asset = files[platform];
      if (asset === undefined) continue;
      const own = asset.digest?.replace(/^sha256:/, "") ?? null;
      if (version in known) {
        // GitHub's hash is enough to tell a file that was replaced.
        const held = known[version]?.files[platform];
        if (held?.file === asset.name && own !== null) {
          listed[platform] = { file: asset.name, sha256: own };
        }
        continue;
      }
      let sha256: string | null = null;
      if (typeof maker.vouched === "string") {
        // Asked by GitHub's hash first, to download no file without one.
        const may =
          own === null ||
          (
            await get(
              `https://api.github.com/repos/${repository}/attestations/sha256:${own}`,
              true,
            )
          ).ok;
        if (may) {
          if (budget.attested <= 0) return;
          budget.attested -= 1;
          sha256 = await attested(maker.vouched, repository, of, asset.name);
        }
      } else {
        const from = maker
          .vouched(asset.name, of)
          .find((one) => assets.some((other) => other.name === one));
        const body = from === undefined ? null : await read(of, from);
        sha256 = body === null ? null : sha256In(body, asset.name);
      }
      if (sha256 === null) {
        // What vouches for a file may come after it. Listed without it, the
        // version would stay so.
        if (!settled) return;
        continue;
      }
      if (own !== null && own !== sha256) {
        throw new Error(
          `${name}@${version}: ${asset.name} is not what its maker's checksum says`,
        );
      }
      listed[platform] = { file: asset.name, sha256 };
    }
    versions[version] = {
      at: new Date(at).toISOString(),
      tag: of,
      files: listed,
    };
  });
  return versions;
}

/**
 * nodejs.org's own index; a day there is a date, taken to its end. A version
 * is as new as the last of its files was put there, which can be days after
 * that date. One whose files do not say waits until they do.
 */
export async function nodeVersions(
  known: Readonly<Record<string, ListedVersion>>,
): Promise<Record<string, ListedVersion>> {
  const origin = TOOL_ORIGINS["tools-node"];
  const index = (await (await get(`${origin}/index.json`)).json()) as {
    version: string;
    date: string;
    files: string[];
  }[];
  const versions: Record<string, ListedVersion> = {};
  await atMost(8, index, async ({ version: tagName, date, files: has }) => {
    const version = tagName.slice(1);
    if (!tag("v").test(tagName) || version in known) return;
    if (!has.includes("linux-x64")) return;
    const sums = await text(`${origin}/${tagName}/SHASUMS256.txt`);
    const listed: ListedVersion["files"] = {};
    let at = Date.parse(`${date}T23:59:59Z`);
    for (const platform of TOOL_PLATFORMS) {
      const file = `node-${tagName}-${platform}.tar.gz`;
      const sha256 = sums === null ? null : sha256In(sums, file);
      if (sha256 === null) continue;
      const { ok, headers } = await get(
        `${origin}/${tagName}/${file}`,
        false,
        "HEAD",
      );
      const put = Date.parse(headers.get("last-modified") ?? "");
      if (!ok || Number.isNaN(put)) return;
      at = Math.max(at, put);
      listed[platform] = { file, sha256 };
    }
    versions[version] = {
      at: new Date(at).toISOString(),
      tag: tagName,
      files: listed,
    };
  });
  return versions;
}

async function make(
  held: ToolVersionList,
  budget: { attested: number },
): Promise<{ list: ToolVersionList; failed: string[] }> {
  const failed: string[] = [];
  const tools: ToolVersionList["tools"] = {};
  const names = (Object.keys(TOOLS) as ToolName[]).filter(
    (name) => toolRegistryOf(name) !== null,
  );
  await atMost(4, names, async (name) => {
    const known = held.tools[name] ?? {};
    try {
      tools[name] =
        name === "node"
          ? await nodeVersions(known)
          : await githubVersions(name as GitHubTool, known, budget);
    } catch (error) {
      failed.push(name);
      console.error(`::error::${name}: ${error}`);
    }
  });
  const found = { generated_at: new Date().toISOString(), tools };
  return { list: merged(held, found), failed };
}

async function read(path: string): Promise<ToolVersionList> {
  const list = unpackToolVersions(
    new Uint8Array(await Bun.file(path).arrayBuffer()),
  );
  if (list === null) throw new Error(`${path} is not a tool version list`);
  return list;
}

function described(list: ToolVersionList): string {
  const rows = (Object.keys(TOOLS) as ToolName[]).flatMap((name) => {
    const versions = Object.values(list.tools[name] ?? {});
    const on = (platform: ToolPlatform) =>
      versions.filter(({ files }) => files[platform] !== undefined).length;
    return toolRegistryOf(name) === null
      ? []
      : [
          `| ${name} | ${versions.length} | ${on("linux-x64")} | ${on("linux-arm64")} |`,
        ];
  });
  return [
    `Tool versions as of ${list.generated_at}`,
    "",
    "| Tool | Versions | x64 | arm64 |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      previous: { type: "string" },
      attested: { type: "string", default: "200" },
      check: { type: "string" },
    },
  });
  if (values.check !== undefined) {
    console.log(described(await read(values.check)));
  } else if (values.out !== undefined) {
    const held =
      values.previous === undefined
        ? { generated_at: new Date(0).toISOString(), tools: {} }
        : await read(values.previous);
    const { list, failed } = await make(held, {
      attested: Number(values.attested),
    });
    // Nothing new: the file stays as it was, and so does its branch.
    const same = JSON.stringify(held.tools) === JSON.stringify(list.tools);
    await Bun.write(values.out, packToolVersions(same ? held : list));
    console.log(described(list));
    const output = process.env.GITHUB_OUTPUT;
    if (output !== undefined) {
      await appendFile(output, `failed=${failed.join(" ")}\n`);
    } else if (failed.length > 0) process.exitCode = 1;
  } else throw new Error("--out <file> or --check <file>");
}
